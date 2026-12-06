import assert from 'node:assert/strict';
import test from 'node:test';
import { groupDirectory } from '../src/group-directory.mjs';

test('public declarations use the meta policy and approval stays pending', async () => {
  const directoryActor = 'did:plc:directory';
  const actor = 'did:plc:person';
  const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
  const known = {
    'did:plc:open': 'open', 'did:plc:approval': 'approval', 'did:plc:invite': 'invite',
    'did:plc:unlisted': 'open', 'did:plc:private': undefined,
  };
  let joins = 0;
  const directory = groupDirectory({
    listings: new Map(Object.keys(known).map(did => [did, host])), directoryActor,
    credential: async ({ actor: caller, method }) => {
      assert.equal(caller, method === 'org.atgrp.requestJoin' ? actor : directoryActor);
      return 'credential';
    },
    fetch: async (url, init) => {
      const did = url.searchParams.get('repo') ?? url.searchParams.get('group');
      if (url.pathname.endsWith('getRecord')) {
        if (did === 'did:plc:unlisted') return Response.json({ error: 'RecordNotFound' }, { status: 400 });
        return Response.json({ uri: `at://${did}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });
      }
      if (url.pathname.endsWith('getGroup')) {
        return Response.json({ group: { did, handle: 'group.test', joinPolicy: known[did],
          viewer: { member: false, roles: [] } } });
      }
      assert.deepEqual(JSON.parse(init.body), { group: 'did:plc:approval' });
      joins += 1;
      return Response.json({ status: 'pending', request: { actor } });
    },
  });
  const { groups } = await directory.discoverGroups();
  assert.deepEqual(groups.map(({ id, joinPolicy }) => [id, joinPolicy]),
    [['did:plc:open', 'open'], ['did:plc:approval', 'approval']]);
  const grant = { actor, subjectType: 'person', scopes: ['collective:groups:join'] };
  assert.deepEqual(await directory.joinGroup(grant, 'did:plc:approval', true), {
    status: 'pending', group: 'did:plc:approval',
  });
  await assert.rejects(directory.joinGroup(grant, 'did:plc:invite', true), { status: 404 });
  assert.equal(joins, 1);
});
