import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget, provisionClubSpace } from '../src/club-space.mjs';

const group = 'did:plc:testclub';
const { space, scope } = clubSpaceTarget(group);

test('provisions a verified private Space once and recovers a lost create response', async () => {
  let stored;
  let writes = 0;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, scope: 'atproto ' + scope }),
    async fetchHandler(path, request) {
      if (request.method === 'GET') {
        assert.equal(new URL(path, 'https://host.test').searchParams.get('space'), space);
        return stored ? Response.json(stored) : Response.json({ error: 'SpaceNotFound' }, { status: 400 });
      }
      assert.equal(path, '/xrpc/com.atproto.space.createSpace');
      const { policy, skey } = JSON.parse(request.body);
      assert.equal(skey, 'book-club');
      assert.equal(policy.publicRead, false);
      assert.equal(policy.unlisted, true);
      stored = { space, policy };
      writes += 1;
      throw new Error('Connection dropped after persistence');
    } };
  assert.deepEqual(await provisionClubSpace({ group, session }), { space, status: 'ready' });
  assert.deepEqual(await provisionClubSpace({ group, session }), { space, status: 'ready' });
  assert.equal(writes, 1);
  await assert.rejects(provisionClubSpace({ group: 'did:plc:other', session }), { status: 403 });
  stored.policy.publicRead = true;
  await assert.rejects(provisionClubSpace({ group, session }), { status: 409 });
  assert.equal(writes, 1);
});
