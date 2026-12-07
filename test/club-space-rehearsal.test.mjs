import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { rehearsalList, rehearsalScope, stewardRehearsal } from '../src/club-space-rehearsal.mjs';
import { groupListCollection, groupListItemCollection } from '../src/group-list-records.mjs';

test('the steward rehearsal can seed and add only inside the pinned group and Space', async () => {
  const group = 'did:plc:club';
  const steward = 'did:plc:admin';
  const origin = 'https://host.test';
  const { space } = clubSpaceTarget(group, { rehearsal: true });
  let writes = 0;
  let active = true;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, iss: origin, aud: origin + '/', scope: rehearsalScope(group) }),
    async fetchHandler(path, init) {
      assert.equal(path, '/xrpc/com.atproto.space.createRecord');
      const body = JSON.parse(init.body);
      assert.equal(body.space, space);
      assert.equal(body.repo, group);
      writes += 1;
      return Response.json({ uri: `${space}/${group}/${body.collection}/${body.rkey}`, cid: 'fixture' });
    } };
  const writer = stewardRehearsal({ group, steward, origin, session, approver: steward,
    membership: async () => active ? { did: steward, roles: ['admin'] } : { did: steward, roles: ['member'] } });
  const list = await writer.seedList(steward);
  const entry = { actor: steward, group, space, collection: groupListItemCollection, rkey: 'a'.repeat(64),
    record: { $type: groupListItemCollection, list: rehearsalList, contributor: steward },
    expectedList: { uri: list.uri } };
  await writer.createEntry(entry);
  assert.match(list.uri, new RegExp(groupListCollection));
  assert.throws(() => writer.createEntry({ ...entry, group: 'did:plc:other' }), { status: 403 });
  await assert.rejects(writer.createEntry({ ...entry, actor: 'did:plc:outsider' }), { status: 403 });
  active = false;
  await assert.rejects(writer.createEntry(entry), { status: 403 });
  assert.equal(writes, 2);
});

test('rehearsal provisioning puts only steward creation permissions on a separate Space', async () => {
  const { provisionClubSpace, rehearsalWriteScopes } = await import('../src/club-space.mjs');
  const group = 'did:plc:club';
  const { space, scope } = clubSpaceTarget(group, { rehearsal: true });
  let policy;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, scope }),
    async fetchHandler(path, init) {
      if (init.method === 'GET') return policy ? Response.json({ space, policy })
        : Response.json({ error: 'SpaceNotFound' }, { status: 400 });
      assert.ok(path.endsWith('.createSpace'));
      const body = JSON.parse(init.body);
      assert.equal(body.skey, 'book-club-rehearsal');
      policy = body.policy;
      return Response.json({ space });
    } };
  assert.deepEqual(await provisionClubSpace({ group, session, rehearsal: true }), { space, status: 'ready' });
  assert.notEqual(space, clubSpaceTarget(group).space);
  assert.equal(policy.publicRead, false);
  assert.deepEqual(policy.grants.find(role => role.role === 'admin').permissions, rehearsalWriteScopes(group));
  assert.equal(policy.grants.find(role => role.role === 'member').permissions, undefined);
});

test('the temporary MCP writer lease only serves the approving steward and can be revoked', async () => {
  const { rehearsalItemLease } = await import('../src/club-space-rehearsal.mjs');
  const steward = 'did:plc:admin';
  let now = 0;
  let revocations = 0;
  const lease = rehearsalItemLease({ steward, now: () => now });
  const session = { signOut: async () => { revocations += 1; } };
  await assert.rejects(lease.install({ actor: steward, approver: 'did:plc:other', session }), { status: 403 });
  await lease.install({ actor: steward, approver: steward, session });
  assert.equal(lease.get('did:plc:other'), undefined);
  assert.equal(lease.get(steward).session, session);
  now += 10 * 60_000;
  assert.equal(lease.get(steward), undefined);
  await lease.revoke();
  assert.equal(revocations, 1);
});
