import assert from 'node:assert/strict';
import test from 'node:test';
import { groupHubView, groupListsView, groupView, suggestionsView } from '../src/view.mjs';

const id = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
const hub = '/groups/' + encodeURIComponent(id);
const day = 86_400_000;
const at = offset => new Date(Date.now() + offset).toISOString();
const section = { id: 'section-1', name: 'Chapter One', range: 'Pages 1–30' };
const meeting = (name, offset) => ({ meeting: { name, startsAt: at(offset), meetingUrl: 'https://meet.test/x' }, section });
const group = (meetings, extra = {}) => ({ id, name: 'Overcommitted', initials: 'O', reading: [], hasDiscussion: true,
  list: [{ id: 'book', value: { title: 'Quantum', authors: 'A' } }],
  club: { book: 'book', current: 'section-1', sections: [section], meetings, meeting: meetings[0]?.meeting }, ...extra });
const hubHtml = (meetings, options) => groupHubView(group(meetings), { origin: 'https://collective.test', ...options });

test('hub shows only the earliest future meetup', () => {
  const html = hubHtml([meeting('Past', -day), meeting('Later', 9 * day), meeting('Sooner', 2 * day)]);
  assert.match(html, /Next meetup<\/p>\s*<strong>Sooner<\/strong>/);
  assert.doesNotMatch(html, /Later|Past/);
});

test('hub with only past meetups, or none, shows calm empty text', () => {
  for (const meetings of [[meeting('Past', -day)], []]) {
    const html = hubHtml(meetings);
    assert.match(html, /No upcoming meetup yet\./);
    assert.doesNotMatch(html, /<strong>Past<\/strong>/);
  }
});

test('hub CTAs are distinct and point at existing routes and anchors', () => {
  const html = hubHtml([meeting('Sooner', day)], { actions: { schedule: true } });
  const hrefs = Object.fromEntries([...html.matchAll(/href="([^"]+)">(Open discussion|Schedule a reading|Full schedule)</g)].map(m => [m[2], m[1]]));
  assert.deepEqual(hrefs, { 'Open discussion': `${hub}/sections/section-1`,
    'Schedule a reading': `${hub}/club?schedule=1#schedule-reading`, 'Full schedule': `${hub}/club#reading-schedule` });
  assert.equal(new Set(Object.values(hrefs)).size, 3);
  assert.doesNotMatch(html, /Club details/);
  assert.doesNotMatch(hubHtml([meeting('Sooner', day)]), /Schedule a reading/);
  // The club page carries the Full schedule anchor (the schedule form anchor is tested in worker.test).
  assert.match(groupView(group([meeting('Sooner', day)]), undefined, { readOnly: true }), /id="reading-schedule"/);
});

test('Open list and Suggest a book anchors exist on their target pages', () => {
  const lists = [{ id: 'abc-1', name: 'Next reads', count: 0, policy: { kind: 'anyMember' }, canAddLink: true }];
  const html = hubHtml([], { lists, hasSuggestions: true, actions: { suggest: true } });
  assert.match(html, new RegExp(`href="${hub}/lists#list-abc-1">Open list<`));
  assert.match(groupListsView(group([]), { lists: [{ id: 'abc-1', name: 'Next reads', entries: [], policy: { kind: 'anyMember' } }] }, { readOnly: true }),
    /id="list-abc-1"/);
  assert.match(html, new RegExp(`href="${hub}/suggestions#suggest-query"`));
  assert.match(suggestionsView(group([]), { suggestions: [], spaceWrites: { suggest: { canAsk: true } } }), /id="suggest-query"/);
});
