import { z } from 'zod';

export const calendarEvent = 'community.lexicon.calendar.event';
export const virtualMode = calendarEvent + '#virtual';
export const inPersonMode = calendarEvent + '#inperson';
// Free-text places use our own type in the event's open `locations` union,
// because community.lexicon.location.address requires a country.
export const placeType = 'app.collectivesocial.group.place';

const meetingLink = z.string().trim().max(500).refine(value => {
  const url = URL.parse(value);
  return url?.protocol === 'https:' && !url.username && !url.password;
}, { message: 'Enter an https meeting link' });
export const meetingLocation = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('online'), url: meetingLink }),
  z.object({ kind: z.literal('in-person'), place: z.string().trim().min(1, 'Enter an address or place name').max(300) }),
], { error: 'Choose Online or In person' });

// The location fields of a calendar event, and back again for display.
export function eventLocation(location) {
  return location.kind === 'online'
    ? { mode: virtualMode, locations: [{ $type: calendarEvent + '#uri', uri: location.url, name: 'Meeting link' }] }
    : { mode: inPersonMode, locations: [{ $type: placeType, name: location.place }] };
}

// Form fields: locationKind (online | in-person), meetingUrl, place.
export function formLocation({ locationKind, meetingUrl, place }) {
  return locationKind === 'online' ? { kind: 'online', url: meetingUrl ?? '' }
    : locationKind === 'in-person' ? { kind: 'in-person', place: place ?? '' } : undefined;
}

export function readLocation(meeting) {
  const [first] = Array.isArray(meeting?.locations) ? meeting.locations : [];
  if (meeting?.mode === virtualMode && first?.$type === calendarEvent + '#uri' && URL.parse(first.uri)?.protocol === 'https:') {
    return { kind: 'online', url: first.uri };
  }
  if (meeting?.mode === inPersonMode && typeof first?.name === 'string' && first.name) return { kind: 'in-person', place: first.name };
}
export const meetingDetails = z.object({
  name: z.string().trim().min(1).max(100),
  startsAt: z.iso.datetime({ offset: true }),
  sectionName: z.string().trim().min(1).max(100),
  startPage: z.number().int().min(1).max(100000).optional(),
  endPage: z.number().int().min(1).max(100000).optional(),
  location: meetingLocation,
}).refine(({ startPage, endPage }) => startPage === undefined ? endPage === undefined
  : endPage !== undefined && endPage >= startPage, { message: 'Enter both pages in reading order' });

export const meetingInput = meetingDetails.safeExtend({ book: z.string().regex(/^[a-z0-9-]{1,64}$/) });

export async function meetingPlan({ input, book, previous, now }) {
  const { name, startsAt, sectionName, startPage, endPage, location } = meetingDetails.parse(input);
  const key = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([book.uri, sectionName, startPage, endPage])));
  const id = 'reading-' + [...new Uint8Array(key)].slice(0, 16).map(value => value.toString(16).padStart(2, '0')).join('');
  const section = { id, name: sectionName, range: startPage === undefined ? sectionName : `Pages ${startPage}–${endPage}`,
    ...(startPage !== undefined && { startPage, endPage }) };
  const sections = previous.book === book.id ? previous.sections.filter(item => item.id !== id) : [];
  return { book: book.id, bookUri: book.uri, current: id, sections: [...sections, section],
    meeting: { $type: calendarEvent, name, startsAt, ...eventLocation(location), createdAt: now } };
}
