import { bookReference, bookType } from './bookhive.mjs';
import { scopeList } from './scope-list.mjs';
import { calendarEvent, meetingDetails, meetingPlan } from './club-meeting.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { agendaCollection, clubAgendaRecord, clubEventRecord } from './space-club-agenda.mjs';
import { RequestError } from './state.mjs';

export function firstMeetingScope(group, { schedule = false } = {}) {
  const { spaceType, skey } = clubSpaceTarget(group, { schedule });
  return [agendaCollection, calendarEvent].map(collection =>
    `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection, action: 'create' })}`);
}

function newMeetingKey() {
  const alphabet = '234567abcdefghijklmnopqrstuvwxyz';
  let value = (BigInt(Date.now()) * 1000n << 10n) | BigInt(crypto.getRandomValues(new Uint16Array(1))[0] & 1023);
  let key = '';
  for (let index = 0; index < 13; index += 1) {
    key = alphabet[Number(value & 31n)] + key;
    value >>= 5n;
  }
  return key;
}

// Prepare the exact records to retain in an organizer's consent attempt.
export async function firstMeetingProposal({ input, readBook, meetingKey = newMeetingKey(), now = new Date().toISOString() }) {
  const details = meetingDetails.parse(input);
  const uri = input.book;
  bookReference(uri);
  const record = await readBook(uri);
  if (record?.uri !== uri || record.value?.$type !== bookType) {
    throw new RequestError(502, 'The BookHive edition could not be verified');
  }
  const plan = await meetingPlan({ input: details, book: { id: uri, uri }, previous: {}, now });
  return {
    agenda: clubAgendaRecord.parse({ $type: agendaCollection, book: { uri, cid: record.cid },
      meetingKey, section: plan.sections[0] }),
    meeting: clubEventRecord.parse(plan.meeting),
  };
}

function matches(actual, expected) {
  const key = value => JSON.stringify(value, Object.keys(value).sort());
  return actual?.bookUri === expected.agenda.book.uri && actual.eventKey === expected.agenda.meetingKey
    && key(actual.sections?.find(row => row.id === actual.current) ?? {}) === key(expected.section)
    && key(actual.meeting ?? {}) === key(expected.meeting);
}

// Every meeting is create-only. Later meetings use their own agenda record.
export async function createFirstMeeting({ group, actor, approver, origin, session, membership, readAgenda, proposal, append = false, schedule = false }) {
  const { space } = clubSpaceTarget(group, { schedule });
  if (!groupDid.test(actor ?? '') || approver !== actor || session.did !== group
    || URL.parse(origin)?.origin !== origin || !origin.startsWith('https://')) {
    throw new RequestError(403, 'Meeting setup requires group steward approval');
  }
  const info = await session.getTokenInfo();
  const scopes = scopeList(info.scope) ?? [];
  const member = await membership({ actor, group });
  if (info.sub !== group || info.iss !== origin || URL.parse(info.aud)?.href !== origin + '/'
    || !firstMeetingScope(group, { schedule }).every(scope => scopes.includes(scope))
    || member?.did !== actor || !member.roles?.includes('admin')) {
    throw new RequestError(403, 'Meeting setup approval is missing');
  }
  const agenda = clubAgendaRecord.parse(proposal.agenda);
  const meeting = clubEventRecord.parse(proposal.meeting);
  bookReference(agenda.book.uri);
  const { startPage, endPage, name } = agenda.section;
  const expected = { agenda, meeting, section: { ...agenda.section,
    range: startPage === undefined ? name : `Pages ${startPage}–${endPage}` } };
  async function read() {
    const result = await readAgenda(group);
    if (!result.club) {
      if (append) throw new RequestError(409, 'Schedule the first club meeting first');
      return;
    }
    if (result.club.bookUri !== agenda.book.uri || result.list?.[0]?.cid !== agenda.book.cid) {
      throw new RequestError(409, 'Meeting must use the current club edition');
    }
    if (result.readingPlan && !result.readingPlan.sections.some(item =>
      JSON.stringify(item) === JSON.stringify(agenda.section))) {
      throw new RequestError(409, 'Choose a section from the reading plan');
    }
    if (!result.club.meeting && !append) return;
    const existing = result.club.meetings?.find(entry => entry.eventKey === agenda.meetingKey);
    if (!existing && append) return;
    const actual = existing ? { ...result.club, ...existing, current: existing.section.id } : result.club;
    if (!matches(actual, expected)) {
      throw new RequestError(409, 'A different club meeting is already scheduled');
    }
    return result;
  }
  const existing = await read();
  if (existing) return existing;
  const create = (collection, rkey, value) => ({ $type: 'com.atproto.space.applyWrites#create', collection, rkey, value });
  let response;
  try {
    response = await session.fetchHandler('/xrpc/com.atproto.space.applyWrites', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: group, space, writes: [
        create(calendarEvent, agenda.meetingKey, meeting), create(agendaCollection, append ? agenda.meetingKey : 'self', agenda),
      ] }),
    });
  } catch {
    // Match the authoritative readback even if the response was lost.
  }
  const confirmed = await read();
  if (confirmed) return confirmed;
  throw new RequestError([401, 403].includes(response?.status) ? 403 : 502, 'Could not verify the first club meeting');
}
