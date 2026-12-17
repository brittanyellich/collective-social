import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceReader } from '../src/club-space-reader.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { groupListCollection } from '../src/group-list-records.mjs';
import { browserPdsScopes } from '../src/pds-service-auth.mjs';

test('private Space reader scopes credential and prevents cross-group requests', async () => {
  const group = 'did:plc:group';
  const actor = 'did:plc:reader';
  const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
  const { space } = clubSpaceTarget(group);
  const calls = [];
  const reader = clubSpaceReader({ group, host,
    credential: async ({ actor: requested, audience, method }) => {
      assert.equal(requested, actor);
      assert.equal(audience, host.audience);
      calls.push(method);
      return 'fixture';
    },
    async fetch(url, init) {
      assert.equal(url.origin, host.origin);
      assert.equal(init.redirect, 'error');
      assert.equal(url.searchParams.get('group'), group);
      if (url.pathname.endsWith('/org.atgrp.internal.listMembers')) {
        return Response.json({ members: [{ actor: { did: actor + '2' }, roles: [{ role: 'admin' }] },
          { actor: { did: actor }, roles: [{ role: 'member' }] }] });
      }
      assert.equal(url.searchParams.get('space'), space);
      return url.searchParams.has('cursor') ? Response.json({ records: ['second'] }) : Response.json({ records: ['first'], cursor: 'next' });
    },
  });
  assert.deepEqual(await reader.membership({ actor, group }), { did: actor, roles: ['member'] });
  assert.deepEqual(await reader.records({ actor, group, space, collection: groupListCollection }), ['first', 'second']);
  await assert.rejects(reader.records({ actor, group, space: clubSpaceTarget('did:plc:other').space, collection: groupListCollection }), { status: 404 });
  assert.equal(calls.length, 3);
  assert.doesNotMatch(browserPdsScopes([host.audience]), /listSpaceRecords/);
  assert.match(browserPdsScopes([host.audience], { readClubSpace: true }), /listSpaceRecords/);
});

test('member writes require the group-owned private policy and a currently writable role', async () => {
  const group = 'did:plc:group';
  const actor = 'did:plc:reader';
  const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
  const { space } = clubSpaceTarget(group);
  const uri = `${space}/${group}/com.atproto.space.policy/self`;
  let repo = group;
  let role = 'member';
  let publicRead = false;
  const reader = clubSpaceReader({ group, host, readDiscussion: true, credential: async () => 'fixture',
    async fetch(url) {
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor }, roles: [{ role }] }] });
      assert.equal(url.searchParams.get('uri'), uri);
      return Response.json({ records: [{ repo, uri, value: { $type: 'com.atproto.space.policy',
        policy: { $type: 'org.atgrp.policy', publicRead, grants: [{ role: 'member', read: true, write: true }] } } }] });
    },
  });
  const input = { actor, group, space, collection: 'app.collectivesocial.group.response' };
  assert.equal(await reader.canWriteSpace(input), true);
  role = 'visitor';
  assert.equal(await reader.canWriteSpace(input), false);
  role = 'member';
  repo = 'did:plc:other';
  assert.equal(await reader.canWriteSpace(input), false);
  repo = group;
  publicRead = true;
  assert.equal(await reader.canWriteSpace(input), false);
  assert.equal(await reader.canWriteSpace({ ...input, collection: 'app.collectivesocial.group.list' }), false);
});

test('the discussion reader lists current members and serves suggestions', async () => {
  const { clubSuggestionCollection } = await import('../src/space-club-suggestions.mjs');
  const group = 'did:plc:group';
  const actor = 'did:plc:reader';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const reader = clubSpaceReader({ group, discussion: true, host: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' },
    credential: async () => 'fixture',
    async fetch(url) {
      if (url.pathname.endsWith('listMembers')) {
        assert.equal(url.searchParams.get('q'), null);
        return url.searchParams.get('cursor') ? Response.json({ members: [{ actor: { did: 'did:plc:two' } }] })
          : Response.json({ members: [{ actor: { did: actor } }, { actor: { did: 'bad' } }], cursor: 'next' });
      }
      assert.equal(url.searchParams.get('collection'), clubSuggestionCollection);
      return Response.json({ records: ['row'] });
    } });
  assert.deepEqual(await reader.members({ actor, group }), [actor, 'did:plc:two']);
  await assert.rejects(reader.members({ actor, group: 'did:plc:other' }), { status: 404 });
  assert.deepEqual(await reader.records({ actor, group, space, collection: clubSuggestionCollection }), ['row']);
});

test('unfiltered discussion reads past 10 pages x 100 fail instead of truncating', async () => {
  const { clubResponseCollection } = await import('../src/space-club-discussion.mjs');
  const group = 'did:plc:club';
  const { space } = clubSpaceTarget(group, { discussion: true });
  let pages = 0;
  const reader = clubSpaceReader({ group, discussion: true, host: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' },
    credential: async () => 'fixture',
    async fetch() { pages += 1; return Response.json({ records: Array(100).fill({}), cursor: 'more' }); } });
  await assert.rejects(reader.records({ actor: 'did:plc:reader', group, space, collection: clubResponseCollection }),
    { status: 502, message: 'Group Host returned too many pages' });
  assert.equal(pages, 10);
});
