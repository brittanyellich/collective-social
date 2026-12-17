import { z } from 'zod';
import { bookReference, bookType } from './bookhive.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { calendarEvent, readLocation } from './club-meeting.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

export const agendaCollection = 'app.collectivesocial.group.agenda';
const page = z.number().int().min(1).max(100000);
const section = z.object({
  id: z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/),
  name: z.string().trim().min(1).max(100),
  startPage: page.optional(),
  endPage: page.optional(),
}).refine(({ startPage, endPage }) => startPage === undefined ? endPage === undefined
  : endPage !== undefined && endPage >= startPage);
const bookReferenceSchema = z.object({ uri: z.string().max(768), cid: z.string().regex(/^b[a-z2-7]+$/) });
export const readingPlanKey = 'reading-plan';
export const readingPlanRecord = z.object({
  $type: z.literal(agendaCollection),
  book: bookReferenceSchema,
  sections: z.array(section).min(1).max(30),
}).refine(plan => new Set(plan.sections.map(item => item.id)).size === plan.sections.length);

export const clubAgendaRecord = z.object({
  $type: z.literal(agendaCollection),
  book: bookReferenceSchema,
  meetingKey: z.string().regex(/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/),
  section,
});
export const clubEventRecord = z.object({
  $type: z.literal(calendarEvent),
  name: z.string().trim().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  startsAt: z.iso.datetime({ offset: true }),
  // Older meetups have no location.
  mode: z.string().max(100).optional(),
  locations: z.array(z.looseObject({ $type: z.string().max(100) })).max(5).optional(),
});

// cache (optional): a Map shared across members holding only the public BookHive edition
// lookup, for cacheTtl ms. Every call makes the caller's own live membership check and
// their own authorized Space-record reads of both the agenda and calendar collections.
export function spaceClubAgenda({ actor, membership, records, readBook, schedule = false, now = Date.now, cache, cacheTtl = 30_000 }) {
  return async group => {
    if (!groupDid.test(actor ?? '') || !groupDid.test(group ?? '')
      || (await membership({ actor, group }))?.did !== actor) throw new RequestError(404, 'Group unavailable');
    const { space } = clubSpaceTarget(group, { schedule });
    async function own(collection) {
      const prefix = `${space}/${group}/${collection}/`;
      const rows = await records({ actor, group, space, collection });
      return new Map(rows.filter(row => row.repo === group && row.uri?.startsWith(prefix))
        .map(row => [row.uri.slice(prefix.length), row.value]));
    }
    // After the live membership check, both collections are read together. A failed
    // calendar read only matters once a plan needs it, as when it was read second.
    const events = own(calendarEvent);
    events.catch(() => {});
    const plans = await own(agendaCollection);
    return readAgenda(plans, events);
  };

  function bookFor(reference) {
    if (!cache) return readBook(reference);
    const key = `${reference.uri} ${reference.cid}`;
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return cached.value;
    const value = Promise.resolve().then(() => readBook(reference));
    if (cache.size > 100) cache.clear();
    cache.set(key, { value, until: Date.now() + cacheTtl });
    value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
    return value;
  }

  async function readAgenda(plans, eventsRead) {
    const parsedPlan = plans.has(readingPlanKey) ? readingPlanRecord.safeParse(plans.get(readingPlanKey)) : undefined;
    if (parsedPlan && !parsedPlan.success) throw new RequestError(502, 'Club reading plan is invalid');
    const plan = parsedPlan?.data;
    const first = plans.has('self') ? clubAgendaRecord.safeParse(plans.get('self')) : undefined;
    if (first && !first.success) throw new RequestError(502, 'Club agenda is invalid');
    if (!plan && !first) return { list: [] };
    const reference = plan?.book ?? first.data.book;
    try { bookReference(reference.uri); } catch { throw new RequestError(502, 'Club book reference is invalid'); }
    const [book, events] = await Promise.all([bookFor(reference), eventsRead]);
    if (book?.uri !== reference.uri || book.cid !== reference.cid || book.value?.$type !== bookType
      || typeof book.value.title !== 'string' || typeof book.value.authors !== 'string') {
      throw new RequestError(502, 'Assigned BookHive edition is unavailable');
    }
    const meetings = [];
    for (const [key, value] of plans) {
      const parsed = clubAgendaRecord.safeParse(value);
      if (!parsed.success) continue;
      const plan = parsed.data;
      if ((key !== 'self' && key !== plan.meetingKey)
        || plan.book.uri !== reference.uri || plan.book.cid !== reference.cid) continue;
      const event = clubEventRecord.safeParse(events.get(plan.meetingKey));
      if (!event.success) {
        if (key === 'self') throw new RequestError(502, 'Club meeting is unavailable');
        continue;
      }
      const { startPage, endPage, name } = plan.section;
      meetings.push({ eventKey: plan.meetingKey, meeting: event.data, location: readLocation(event.data),
        section: { ...plan.section, range: startPage === undefined ? name : `Pages ${startPage}–${endPage}` } });
    }
    meetings.sort((a, b) => Date.parse(a.meeting.startsAt) - Date.parse(b.meeting.startsAt)
      || a.eventKey.localeCompare(b.eventKey));
    const active = meetings.find(entry => Date.parse(entry.meeting.startsAt) >= now()) ?? meetings.at(-1);
    const plannedSections = plan?.sections.map(item => ({ ...item,
      range: item.startPage === undefined ? '' : `Pages ${item.startPage}–${item.endPage}` }));
    return {
      ...(plan && { readingPlan: plan }),
      list: [{ ...book, id: reference.uri }],
      club: { book: reference.uri, bookUri: reference.uri, current: active?.section.id, eventKey: active?.eventKey,
        meeting: active?.meeting, meetings, sections: plannedSections ?? [...new Map(meetings.map(entry => [entry.section.id, entry.section])).values()] },
    };
  }
}
