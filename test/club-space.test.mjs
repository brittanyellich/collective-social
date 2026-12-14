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
        return { state, approver: 'did:plc:another-admin',
        session: { getTokenInfo: async () => ({ iss: host, aud: host }), signOut: async () => { signedOut = true; } } };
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
});

test('schedule setup grants admins only calendar and agenda creates in the new private Space', async () => {
  const target = clubSpaceTarget(group, { schedule: true });
  let stored;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, scope: target.scope }),
    async fetchHandler(path, request) {
      if (request.method === 'GET') {
        assert.equal(new URL(path, 'https://host.test').searchParams.get('space'), target.space);
        return stored ? Response.json(stored) : Response.json({ error: 'SpaceNotFound' }, { status: 400 });
      }
      assert.equal(path, '/xrpc/com.atproto.space.createSpace');
      const { policy, skey } = JSON.parse(request.body);
      assert.equal(skey, 'book-club-schedule');
      assert.deepEqual(policy, {
        $type: 'org.atgrp.policy', publicRead: false, unlisted: true,
        grants: [
          { role: 'admin', read: true, permissions: [
            'space:app.collectivesocial.group.space?authority=did%3Aplc%3Atestclub&skey=book-club-schedule&collection=app.collectivesocial.group.agenda&action=create',
            'space:app.collectivesocial.group.space?authority=did%3Aplc%3Atestclub&skey=book-club-schedule&collection=community.lexicon.calendar.event&action=create',
          ] },
          { role: 'member', read: true },
        ],
      });
      stored = { space: target.space, policy };
      return Response.json({ space: target.space });
    } };
  await assert.rejects(provisionClubSpace({ group, session, rehearsal: true }), { status: 403 });
  assert.deepEqual(await provisionClubSpace({ group, session, schedule: true }), { space: target.space, status: 'ready' });
  stored.policy.grants[0].permissions.pop();
  await assert.rejects(provisionClubSpace({ group, session, schedule: true }), { status: 409 });
});

test('the discussion Space puts admins and members in the writer set without group permissions', async () => {
  const target = clubSpaceTarget(group, { discussion: true, schedule: true });
  assert.equal(target.skey, 'book-club-discussion');
  assert.match(target.scope, /skey=book-club-discussion&action=read_self&manage=create$/);
  let stored;
  const session = { did: group, getTokenInfo: async () => ({ sub: group, scope: 'atproto ' + target.scope }),
    async fetchHandler(path, request) {
      if (request.method === 'GET') return stored ? Response.json(stored) : Response.json({ error: 'SpaceNotFound' }, { status: 400 });
      const { policy, skey } = JSON.parse(request.body);
      assert.equal(skey, 'book-club-discussion');
      assert.deepEqual(policy.grants, [{ role: 'admin', read: true, write: true }, { role: 'member', read: true, write: true }]);
      stored = { space: target.space, policy };
      return Response.json({ space: target.space });
    } };
  assert.deepEqual(await provisionClubSpace({ group, session, discussion: true }), { space: target.space, status: 'ready' });
  // A read-only Space, or one granting members group permissions, is not accepted as the discussion Space.
  stored.policy.grants[1].write = false;
  await assert.rejects(provisionClubSpace({ group, session, discussion: true }), { status: 409 });
  stored.policy.grants[1] = { role: 'member', read: true, write: true, permissions: ['space:x'] };
  await assert.rejects(provisionClubSpace({ group, session, discussion: true }), { status: 409 });
  // The original read-only scope cannot provision the discussion Space.
  const wrong = { ...session, getTokenInfo: async () => ({ sub: group, scope: 'atproto ' + scope }) };
  await assert.rejects(provisionClubSpace({ group, session: wrong, discussion: true }), { status: 403 });
});
