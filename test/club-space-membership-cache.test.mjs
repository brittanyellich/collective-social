import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceReader } from '../src/club-space-reader.mjs';

test('opted-in readers reuse a confirmed membership, and never cache a refusal', async () => {
  const group = 'did:plc:cachegroup';
  let calls = 0;
  let member = false;
  const options = { host: { origin: 'https://groups.test', audience: 'did:web:groups.test' }, group, credential: async () => 'token',
    async fetch() { calls += 1; return Response.json({ members: member ? [{ actor: { did: 'did:plc:reader' }, roles: [{ role: 'admin' }] }] : [] }); } };
  const cached = clubSpaceReader({ ...options, membershipTtl: 30_000 });
  assert.equal(await cached.membership({ actor: 'did:plc:reader', group }), undefined);
  member = true;
  assert.deepEqual(await cached.membership({ actor: 'did:plc:reader', group }), { did: 'did:plc:reader', roles: ['admin'] });
  await clubSpaceReader({ ...options, membershipTtl: 30_000 }).membership({ actor: 'did:plc:reader', group });
  assert.equal(calls, 2);
  await clubSpaceReader(options).membership({ actor: 'did:plc:reader', group });
  assert.equal(calls, 3);
});
