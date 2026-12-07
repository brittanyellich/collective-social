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
