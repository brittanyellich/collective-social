import { z } from 'zod';

export const calendarEvent = 'community.lexicon.calendar.event';
export const meetingDetails = z.object({
  name: z.string().trim().min(1).max(100),
  startsAt: z.iso.datetime({ offset: true }),
  sectionName: z.string().trim().min(1).max(100),
  startPage: z.number().int().min(1).max(100000).optional(),
  endPage: z.number().int().min(1).max(100000).optional(),
}).refine(({ startPage, endPage }) => startPage === undefined ? endPage === undefined
  : endPage !== undefined && endPage >= startPage, { message: 'Enter both pages in reading order' });

export const meetingInput = meetingDetails.safeExtend({ book: z.string().regex(/^[a-z0-9-]{1,64}$/) });

export async function meetingPlan({ input, book, previous, now }) {
  const { name, startsAt, sectionName, startPage, endPage } = meetingDetails.parse(input);
  const key = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([book.uri, sectionName, startPage, endPage])));
  const id = 'reading-' + [...new Uint8Array(key)].slice(0, 16).map(value => value.toString(16).padStart(2, '0')).join('');
  const section = { id, name: sectionName, range: startPage === undefined ? sectionName : `Pages ${startPage}–${endPage}`,
    ...(startPage !== undefined && { startPage, endPage }) };
  const sections = previous.book === book.id ? previous.sections.filter(item => item.id !== id) : [];
  return { book: book.id, bookUri: book.uri, current: id, sections: [...sections, section],
    meeting: { $type: calendarEvent, name, startsAt, createdAt: now } };
}
