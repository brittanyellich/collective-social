import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEvent } from '../src/club-meeting.mjs';
import { agendaCollection } from '../src/space-club-agenda.mjs';
import { createFirstMeeting, firstMeetingProposal, firstMeetingScope } from '../src/space-club-schedule.mjs';

test('first meeting creates event and agenda together and recovers without replacing the agenda', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:steward';
  const origin = 'https://host.test';
  const book = 'at://did:plc:catalog/buzz.bookhive.book/edition';
  const cid = 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq';
  const proposalInput = { input: { book, name: 'First meetup', startsAt: '2026-12-11T18:00:00-08:00',
    sectionName: 'Opening', startPage: 3, endPage: 21 },
    meetingKey: '3n3ungtvsp2s3', now: '2026-12-07T01:00:00Z',
    readBook: async uri => ({ uri, cid, value: { $type: 'buzz.bookhive.book' } }),
  };
  const { agenda, meeting } = await firstMeetingProposal(proposalInput);
  assert.deepEqual(agenda.book, { uri: book, cid });
  await assert.rejects(firstMeetingProposal({ ...proposalInput,
    readBook: async () => ({ uri: book + '-wrong', cid, value: { $type: 'buzz.bookhive.book' } }) }), { status: 502 });
  let writes = 0;
  let saved;
  let admin = true;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, iss: origin, aud: origin + '/',
    scope: 'atproto ' + firstMeetingScope(group).join(' ') }),
    async fetchHandler(path, init) {
      assert.equal(path, '/xrpc/com.atproto.space.applyWrites');
      const body = JSON.parse(init.body);
      assert.equal(body.repo, group);
      assert.deepEqual(body.writes.map(item => [item.$type, item.collection, item.rkey]), [
        ['com.atproto.space.applyWrites#create', calendarEvent, agenda.meetingKey],
        ['com.atproto.space.applyWrites#create', agendaCollection, 'self'],
      ]);
      writes += 1;
      saved = { list: [agenda.book], club: { bookUri: agenda.book.uri, meeting,
        eventKey: agenda.meetingKey, current: agenda.section.id, sections: [{ ...agenda.section, range: 'Pages 3–21' }] } };
      throw new Error('Dropped response after atomic write');
    } };
  const input = { group, actor, approver: actor, origin, session, proposal: { agenda, meeting },
    membership: async () => ({ did: actor, roles: admin ? ['admin'] : ['member'] }),
    readAgenda: async () => saved ?? { list: [] } };
  assert.equal((await createFirstMeeting(input)).club.meeting.name, 'First meetup');
  assert.deepEqual(await createFirstMeeting(input), saved);
  await assert.rejects(createFirstMeeting({ ...input, proposal: { agenda, meeting: { ...meeting, name: 'Changed' } } }), { status: 409 });
  admin = false;
  await assert.rejects(createFirstMeeting(input), { status: 403 });
  assert.equal(writes, 1);
});
