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
  stored.policy.grants[1].write = true;
  await assert.rejects(provisionClubSpace({ group, session }), { status: 409 });
  delete stored.policy.grants[1].write;
  stored.policy.publicRead = true;
  await assert.rejects(provisionClubSpace({ group, session }), { status: 409 });
  assert.equal(writes, 1);
});

test('only the initiating browser can consume the steward approval', async () => {
  const { clubSpaceConsent } = await import('../src/club-space-consent.mjs');
  const host = 'https://host.test';
  const actor = 'did:plc:steward';
  const attempts = new Map();
  let signedOut = false;
  let approvingMember = 'did:plc:another-admin';
  let audience = host + '/';
  const consent = clubSpaceConsent({ origin: 'https://app.test', hostOrigin: host, group,
    attempts: { get: key => attempts.get(key), set: (key, value) => attempts.set(key, value),
      take(key) { const value = attempts.get(key); attempts.delete(key); return value; } },
    canProvision: did => did === actor,
    clientFor: state => ({
      authorize: async () => {
        const callbackState = 'sdk-generated-state-that-differs-from-app-state';
        return { callbackState, url: new URL('/authorize?' + new URLSearchParams({ state: callbackState }), host) };
      },
      callback: async params => {
        assert.notEqual(params.get('state'), state);
        return { state, approver: approvingMember,
        session: { did: group, getTokenInfo: async () => ({ iss: host, aud: audience, sub: group, scope }),
          fetchHandler: async () => Response.json({ space, policy: { $type: 'org.atgrp.policy',
            publicRead: false, unlisted: true, grants: ['admin', 'member'].map(role => ({ role, read: true })) } }),
          signOut: async () => { signedOut = true; } } };
      },
    }),
  });
  const url = await consent.begin(actor, group);
  const params = url.searchParams;
  params.set('iss', host);
  await assert.rejects(consent.complete('did:plc:outsider', params), { status: 403 });
  assert.equal(attempts.size, 1);
  await assert.rejects(consent.complete(actor, params), { status: 403 });
  assert.equal(attempts.size, 0);
  assert.equal(signedOut, true);
  approvingMember = actor;
  const fresh = async () => {
    const callback = (await consent.begin(actor, group)).searchParams;
    callback.set('iss', host);
    return callback;
  };
  assert.deepEqual(await consent.complete(actor, await fresh()), { space, status: 'ready' });
  audience = host + '/other';
  await assert.rejects(consent.complete(actor, await fresh()), { status: 403 });
});
