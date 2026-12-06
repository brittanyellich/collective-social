import assert from 'node:assert/strict';
import test from 'node:test';
import { groupDirectory, membershipScope } from '../src/group-directory.mjs';

test('memberships use the signed-in DID across hosts and report partial lists', async () => {
  const actor = 'did:plc:person';
  const hosts = ['first', 'second', 'unavailable'].map(name => ({
    origin: `https://${name}.test`, audience: `did:web:${name}.test#atgrp`,
  }));
  const requests = [];
  const method = 'org.atgrp.internal.getActorGroups';
  const adapter = groupDirectory({
    hosts, listings: new Map(), directoryActor: 'did:plc:directory',
    credential: async (input) => {
      assert.equal(input.actor, actor);
      assert.equal(input.method, method);
      return input.audience;
    },
    fetch: async (url, init) => {
      requests.push(url.href);
      assert.equal(url.pathname, '/xrpc/' + method);
      assert.equal(url.searchParams.get('actor'), actor);
      const host = hosts.find(entry => entry.origin === url.origin);
      assert.equal(init.headers.get('authorization'), 'Bearer ' + host.audience);
      if (url.hostname === 'unavailable.test') return new Response(null, { status: 503 });
      if (url.hostname === 'first.test' && !url.searchParams.has('cursor')) {
        return Response.json({ groups: [{ did: 'did:plc:one', handle: 'one.test', displayName: 'Group one' }], cursor: 'next' });
      }
      return Response.json({ groups: [{ did: 'did:plc:two', handle: 'two.test' },
        { did: 'did:plc:closed', handle: 'closed.test', deactivated: true }] });
    },
  });
  const grant = { actor, subjectType: 'person', scopes: [] };
  await assert.rejects(adapter.memberships(grant), { status: 403 });
  assert.equal(requests.length, 0);
  grant.scopes.push(membershipScope);
  assert.deepEqual(await adapter.memberships(grant), { groups: [
    { id: 'did:plc:one', name: 'Group one', handle: 'one.test' },
    { id: 'did:plc:two', name: 'two.test', handle: 'two.test' },
  ], incomplete: true });
  assert.equal(requests.length, 4);
});
