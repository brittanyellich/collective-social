import { listSource } from '../src/group-list.mjs';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { Lexicons } from '@atproto/lexicon';
import { clubSuggestionCollection } from '../src/space-club-suggestions.mjs';
import { agendaCollection } from '../src/space-club-agenda.mjs';
import { clubProgressCollection, clubResponseCollection } from '../src/space-club-discussion.mjs';
import { groupListCollection, groupListItemCollection } from '../src/group-list-records.mjs';
import { calendarEvent, eventLocation, placeType } from '../src/club-meeting.mjs';

const dir = new URL('../lexicons/collective/', import.meta.url);
const docs = readdirSync(dir).map(name => JSON.parse(readFileSync(new URL(name, dir))));
const strongRef = { lexicon: 1, id: 'com.atproto.repo.strongRef', defs: { main: { type: 'object', required: ['uri', 'cid'],
  properties: { uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' } } } } };

test('the Space declaration parses and lists every collection the app writes into club Spaces', () => {
  const schemas = new Lexicons([strongRef, ...docs]);
  const space = schemas.getDef('app.collectivesocial.group.space');
  assert.equal(space.type, 'space');
  const deployed = [agendaCollection, clubResponseCollection, clubProgressCollection, groupListCollection, groupListItemCollection,
    clubSuggestionCollection, calendarEvent, 'com.atproto.space.policy'];
  assert.deepEqual([...space.collections].sort(), [...deployed].sort());
  // The Space type is its own NSID, never one of its record collections.
  assert.ok(!space.collections.includes('app.collectivesocial.group.space'));
  for (const nsid of space.collections.filter(n => n.startsWith('app.collectivesocial.'))) assert.equal(schemas.getDef(nsid)?.type, 'record', nsid);
  assert.equal(schemas.getDef(placeType)?.type, 'object');
});

test('suggestion records the app writes validate against the candidate shape', () => {
  const schemas = new Lexicons([strongRef, ...docs]);
  for (const item of [{ kind: 'book', uri: 'at://did:plc:abcdefghijklmnopqrstuvwx/buzz.bookhive.book/x' },
    { kind: 'link', url: 'https://example.org/a', title: 'A' }]) {
    listSource.parse(item);
    schemas.assertValidRecord(clubSuggestionCollection, { $type: clubSuggestionCollection, item, note: 'Next?', createdAt: new Date().toISOString() });
  }
});

test('free-text meetup places validate as group.place objects', () => {
  const schemas = new Lexicons([strongRef, ...docs]);
  const [place] = eventLocation({ kind: 'in-person', place: 'Back room, Ada’s Books' }).locations;
  const wrapper = { lexicon: 1, id: 'test.place.holder', defs: { main: { type: 'record', key: 'any', record: { type: 'object', required: ['p'], properties: { p: { type: 'ref', ref: placeType } } } } } };
  new Lexicons([wrapper, ...docs]).assertValidRecord('test.place.holder', { $type: 'test.place.holder', p: place });
});

test('the app enforces source fields beyond the Lexicon shape', () => {
  for (const item of [{ kind: 'book' }, { kind: 'podcastEpisode' }, { kind: 'link', title: 'Missing URL' },
    { kind: 'link', url: 'http://example.org', title: 'Insecure' }, { kind: 'link', url: 'https://example.org' }]) {
    assert.equal(listSource.safeParse(item).success, false);
  }
});
