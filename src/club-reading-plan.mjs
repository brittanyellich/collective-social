import { bookReference, bookType } from './bookhive.mjs';
import { scopeList } from './scope-list.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { agendaCollection, readingPlanKey, readingPlanRecord } from './space-club-agenda.mjs';
import { firstMeetingScope } from './space-club-schedule.mjs';
import { RequestError } from './state.mjs';

export async function proposeReadingPlan({ book, sections, sectionRows }, readBook) {
  bookReference(book);
  const edition = await readBook(book);
  if (edition?.uri !== book || edition.value?.$type !== bookType) {
    throw new RequestError(502, 'The BookHive edition could not be verified');
  }
  return readingPlanRecord.parse({
    $type: agendaCollection,
    book: { uri: book, cid: edition.cid },
    sections: sectionRows ? sectionRows.filter(row => row.name.trim() || row.startPage || row.endPage)
      .map(({ name, startPage, endPage }, index) => ({
        id: `section-${index + 1}`, name,
        startPage: startPage ? Number(startPage) : undefined,
        endPage: endPage ? Number(endPage) : undefined,
      })) : sections.trim().split(/\r?\n/).filter(line => line.trim()).map((line, index) => {
      const [name, pages, extra] = line.split('|');
      const range = pages?.trim().match(/^(\d+)\s*-\s*(\d+)$/);
      if (extra !== undefined || (pages !== undefined && !range)) {
        throw new RequestError(400, 'Use a section name followed by an optional page range');
      }
      return { id: `section-${index + 1}`, name,
        ...(range && { startPage: Number(range[1]), endPage: Number(range[2]) }) };
    }),
  });
}

export async function createReadingPlan({ group, actor, session, plan, membership, readAgenda }) {
  const [scope] = firstMeetingScope(group, { schedule: true });
  const token = await session.getTokenInfo();
  const member = await membership({ actor, group });
  if (session.did !== group || token.sub !== group || !scopeList(token.scope).includes(scope)
    || member?.did !== actor || !member.roles.includes('admin')) {
    throw new RequestError(403, 'Reading plan requires steward approval');
  }
  const { space } = clubSpaceTarget(group, { schedule: true });
  async function read() {
    const current = await readAgenda(group);
    if (!current.club) return false;
    if (JSON.stringify(current.readingPlan) === JSON.stringify(plan)) return true;
    throw new RequestError(409, 'The club already has a book');
  }
  if (await read()) return { readingPlanSaved: true };
  try {
    await session.fetchHandler('/xrpc/com.atproto.space.createRecord', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repo: group, space, collection: agendaCollection, rkey: readingPlanKey, record: plan }),
    });
  } catch {
    // Verify the record even if the response was lost.
  }
  if (!await read()) throw new RequestError(502, 'Could not verify the reading plan');
  return { readingPlanSaved: true };
}
