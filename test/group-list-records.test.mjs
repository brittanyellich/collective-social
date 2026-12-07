import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lexicons } from '@atproto/lexicon';
import { groupListCollection, groupListItemCollection, groupListItemRecord, groupListRecord } from '../src/group-list-records.mjs';

const strongRef = { lexicon: 1, id: 'com.atproto.repo.strongRef', defs: { main: {
  type: 'object', required: ['uri', 'cid'], properties: {
    uri: { type: 'string', format: 'at-uri' }, cid: { type: 'string', format: 'cid' },
  },
} } };
const schemas = new Lexicons([strongRef, ...['defs', 'group.list', 'group.listitem'].map(name =>
  JSON.parse(readFileSync(new URL(`../lexicons/collective/${name}.json`, import.meta.url))))]);

test('Group Space list records preserve policy and typed source references', () => {
  const contributor = 'did:plc:abcdefghijklmnopqrstuvwx';
  for (const policy of [{ kind: 'anyMember' }, { kind: 'selectedRoles', roles: ['organizer'] },
    { kind: 'specificPeople', people: [contributor] }]) {
    const record = groupListRecord({ name: 'Suggestions', policy });
    schemas.assertValidRecord(groupListCollection, record);
    assert.equal(record.policy, policy.kind);
  }
  assert.throws(() => groupListRecord({ name: 'Suggestions', policy: { kind: 'selectedRoles', roles: [] } }));
  const base = { list: 'suggestions', contributor, title: 'Example', subjectCid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq' };
  for (const source of [
    { kind: 'book', uri: `at://${contributor}/buzz.bookhive.book/example` },
    { kind: 'podcastEpisode', uri: `at://${contributor}/live.voxport.podcast.episode/example` },
    { kind: 'link', url: 'https://example.org/resource', title: 'Example' },
  ]) {
    const entry = groupListItemRecord({ ...base, source });
    schemas.assertValidRecord(groupListItemCollection, entry);
    assert.equal(entry.contributor, contributor);
    assert.equal(entry.item.kind === 'link' ? entry.item.url : entry.item.subject.uri, source.url ?? source.uri);
    if (source.uri) assert.throws(() => groupListItemRecord({ ...base, source, subjectCid: undefined }));
  }
});
