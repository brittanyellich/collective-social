import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceConsent } from '../src/club-space-consent.mjs';

test('an approval from another Grain account says so', async () => {
  const rows = new Map();
  const attempts = { set: async (k, v) => rows.set(k, v), get: async k => rows.get(k), take: async k => { const v = rows.get(k); rows.delete(k); return v; } };
  const hostOrigin = 'https://host.test';
  const group = 'did:plc:group';
  const actor = 'did:plc:admin';
  let signedOut = false;
  const session = { getTokenInfo: async () => ({ iss: hostOrigin, aud: hostOrigin + '/' }), signOut: async () => { signedOut = true; } };
  const flow = clubSpaceConsent({ origin: 'https://app.test', hostOrigin, group, attempts, canProvision: async () => true,
    clientFor: state => ({
      authorize: async () => ({ url: new URL(hostOrigin + '/authorize'), callbackState: 'c'.repeat(32) }),
      callback: async () => ({ session, state, approver: 'did:plc:community' }),
    }) });
  await flow.begin(actor, group);
  const params = new URLSearchParams({ state: 'c'.repeat(32), iss: hostOrigin });
  await assert.rejects(flow.complete(actor, params), { status: 403, reason: 'account' });
  assert.ok(signedOut);
});
