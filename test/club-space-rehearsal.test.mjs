import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { rehearsalList, rehearsalScope, stewardRehearsal } from '../src/club-space-rehearsal.mjs';
import { groupListCollection, groupListItemCollection } from '../src/group-list-records.mjs';

test('the steward rehearsal can seed and add only inside the pinned group and Space', async () => {
  const group = 'did:plc:club';
  const steward = 'did:plc:admin';
  const origin = 'https://host.test';
  const { space } = clubSpaceTarget(group);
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
