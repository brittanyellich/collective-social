import assert from 'node:assert/strict';
import test from 'node:test';
import { eventLocation, formLocation, meetingDetails, readLocation } from '../src/club-meeting.mjs';
import { meetupWhere } from '../src/view.mjs';

const base = { name: 'First meetup', startsAt: '2026-12-18T18:00:00-08:00', sectionName: 'Opening' };

test('a meetup needs Online with an https link or In person with a place', () => {
  assert.equal(meetingDetails.safeParse(base).success, false);
  assert.equal(meetingDetails.safeParse({ ...base, location: { kind: 'online', url: 'http://meet.test' } }).success, false);
  assert.equal(meetingDetails.safeParse({ ...base, location: { kind: 'online', url: 'https://u:p@meet.test' } }).success, false);
  assert.equal(meetingDetails.safeParse({ ...base, location: { kind: 'in-person', place: '  ' } }).success, false);
  assert.ok(meetingDetails.safeParse({ ...base, location: formLocation({ locationKind: 'online', meetingUrl: 'https://meet.test/x' }) }).success);
  assert.equal(formLocation({}), undefined);
});

test('the location is stored on the calendar event and shown to members', () => {
  const online = { kind: 'online', url: 'https://meet.test/x' };
  const event = eventLocation(online);
  assert.equal(event.mode, 'community.lexicon.calendar.event#virtual');
  assert.deepEqual(readLocation(event), online);
  assert.match(meetupWhere(event), /Online · <a href="https:\/\/meet.test\/x"/);
  const place = { kind: 'in-person', place: 'Central <Library>' };
  assert.deepEqual(readLocation(eventLocation(place)), place);
  assert.match(meetupWhere(eventLocation(place)), /In person · Central &lt;Library&gt;/);
  assert.equal(meetupWhere({ name: 'old meetup' }), '');
  assert.equal(readLocation({ mode: 'community.lexicon.calendar.event#virtual', locations: [{ $type: 'community.lexicon.calendar.event#uri', uri: 'javascript:x' }] }), undefined);
});
