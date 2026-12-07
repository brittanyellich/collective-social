import { z } from 'zod';
import { bookReference, bookType } from './bookhive.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { calendarEvent } from './club-meeting.mjs';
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
export const clubAgendaRecord = z.object({
  $type: z.literal(agendaCollection),
  book: z.object({ uri: z.string().max(768), cid: z.string().regex(/^b[a-z2-7]+$/) }),
  meetingKey: z.string().regex(/^[234567abcdefghijklmnopqrstuvwxyz]{13}$/),
  section,
});
export const clubEventRecord = z.object({
  $type: z.literal(calendarEvent),
  name: z.string().trim().min(1),
  createdAt: z.iso.datetime({ offset: true }),
  startsAt: z.iso.datetime({ offset: true }),
});

export function spaceClubAgenda({ actor, membership, records, readBook }) {
  return async group => {
    if (!groupDid.test(actor ?? '') || !groupDid.test(group ?? '')
      || (await membership({ actor, group }))?.did !== actor) throw new RequestError(404, 'Group unavailable');
    const { space } = clubSpaceTarget(group);
    async function own(collection, key) {
      const uri = `${space}/${group}/${collection}/${key}`;
      return (await records({ actor, group, space, collection, uri }))
        .find(row => row.repo === group && row.uri === uri)?.value;
    }
    const value = await own(agendaCollection, 'self');
    if (!value) return { list: [] };
    const plan = clubAgendaRecord.safeParse(value);
    if (!plan.success) throw new RequestError(502, 'Club agenda is invalid');
    const { book: reference, meetingKey, section: chosen } = plan.data;
    try { bookReference(reference.uri); } catch { throw new RequestError(502, 'Club book reference is invalid'); }
    const [book, calendar] = await Promise.all([readBook(reference), own(calendarEvent, meetingKey)]);
    if (book?.uri !== reference.uri || book.cid !== reference.cid || book.value?.$type !== bookType
      || typeof book.value.title !== 'string' || typeof book.value.authors !== 'string') {
      throw new RequestError(502, 'Assigned BookHive edition is unavailable');
    }
    const meeting = clubEventRecord.safeParse(calendar);
    if (!meeting.success) throw new RequestError(502, 'Club meeting is unavailable');
    return {
      list: [{ ...book, id: reference.uri }],
      club: { book: reference.uri, bookUri: reference.uri, current: chosen.id, eventKey: meetingKey, meeting: meeting.data,
        sections: [{ ...chosen, range: chosen.startPage === undefined ? chosen.name : `Pages ${chosen.startPage}–${chosen.endPage}` }] },
    };
  };
}
