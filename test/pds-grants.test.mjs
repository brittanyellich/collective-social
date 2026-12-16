import assert from 'node:assert/strict';
import test from 'node:test';
import { oauthStore } from '../src/oauth-store.mjs';
import { groupPdsScopes, pdsServiceAuth } from '../src/pds-service-auth.mjs';

const clientId = 'https://collective.test/oauth/mcp-client.json';
const actor = 'did:plc:reader';
const directoryActor = 'did:plc:directory';
const audience = 'did:web:host.test#atproto_group';
const method = 'org.atgrp.requestJoin';

test('encrypted OAuth sessions reopen, rotate, delete and reject cross-account rows', async () => {
  const rows = new Map();
  const storage = { put: (key, row) => rows.set(key, row), get: (key) => rows.get(key), delete: (key) => rows.delete(key) };
  const config = { storage, secret: crypto.getRandomValues(new Uint8Array(32)), clientId, kind: 'mcp-pds-session' };
  await oauthStore(config).set(actor, { refresh: 'first' });
  const [key] = rows.keys();
  const first = rows.get(key);
  const reopened = oauthStore(config);
  assert.deepEqual(await reopened.get(actor), { refresh: 'first' });
  await reopened.set(actor, { refresh: 'rotated' });
  assert.notDeepEqual(rows.get(key).iv, first.iv);
  assert.deepEqual(await oauthStore(config).get(actor), { refresh: 'rotated' });
  await reopened.set(directoryActor, { refresh: 'other' });
  const [, otherKey] = rows.keys();
  rows.set(otherKey, rows.get(key));
  assert.equal(await reopened.get(directoryActor), undefined);
  assert.equal(await oauthStore({ ...config, clientId: 'other-client' }).get(actor), undefined);
  await reopened.del(actor);
  assert.equal(await reopened.get(actor), undefined);
});

test('OAuth callback state expires independently of sessions', async () => {
  const rows = new Map();
  let now = 100;
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const storage = { put: (key, row) => rows.set(key, row), get: key => rows.get(key), delete: key => rows.delete(key) };
  const stores = ['mcp-pds-state', 'club-oauth-state', 'club-oauth-session', 'club-consent']
    .map(kind => oauthStore({ clientId, secret, kind, storage, now: () => now }));
  for (const [index, store] of stores.entries()) await store.set('state', { index });
  for (const [index, store] of stores.entries()) assert.deepEqual(await store.get('state'), { index });
  now += 600_000;
  for (const store of stores) assert.equal(await store.get('state'), undefined);
});

test('PDS credentials are limited to the signed-in person, exact host and method', async () => {
  let scope = groupPdsScopes([audience]);
  let subject = actor;
  let status = 200;
  let fetches = 0;
  assert.match(scope, /rpc:org\.atgrp\.requestJoin\?aud=did%3Aweb%3Ahost.test%23atproto_group/);
  assert.doesNotMatch(groupPdsScopes([audience], { directory: true }), /requestJoin/);
  assert.throws(() => groupPdsScopes(['did:web:host.test']));
  const oauthClient = { restore: async (did) => ({
    did,
    getTokenInfo: async () => ({ sub: subject, scope }),
    async fetchHandler(path, init) {
      fetches += 1;
      const url = new URL(path, 'https://pds.test');
      assert.equal(url.pathname, '/xrpc/com.atproto.server.getServiceAuth');
      assert.equal(url.searchParams.get('aud'), audience);
      assert.equal(url.searchParams.get('lxm'), method);
      assert.ok(Number(url.searchParams.get('exp')) <= Math.floor(Date.now() / 1000) + 60);
      assert.equal(init.redirect, 'error');
      return status === 200 ? Response.json({ token: 'header.payload.signature' }) : new Response(null, { status });
    },
  }) };
  const credential = pdsServiceAuth({ oauthClient, directoryActor, audiences: [audience] });
  const input = { actor, audience, method };
  assert.equal(await credential(input), 'header.payload.signature');
  await assert.rejects(credential({ ...input, actor: directoryActor }), { status: 403 });
  await assert.rejects(credential({ ...input, audience: 'did:web:other.test#atproto_group' }), { status: 403 });
  await assert.rejects(credential({ ...input, method: 'org.atgrp.leaveGroup' }), { status: 403 });
  subject = directoryActor;
  await assert.rejects(credential(input), { status: 403 });
  subject = actor;
  scope = groupPdsScopes([audience], { directory: true });
  await assert.rejects(credential(input), { status: 403 });
  assert.equal(fetches, 1);
  scope = groupPdsScopes([audience]);
  // A still-valid token is reused instead of asking the PDS again.
  assert.equal(await credential(input), 'header.payload.signature');
  assert.equal(fetches, 1);
  status = 401;
  await assert.rejects(pdsServiceAuth({ oauthClient, directoryActor, audiences: [audience] })(input), { status: 403 });
});

test('separate MCP consents keep join and membership PDS grants usable', async () => {
  const { scopedPdsSessions, sessionPartition } = await import('../src/issuer-pds-sessions.mjs');
  const membershipsMethod = 'org.atgrp.internal.getActorGroups';
  const join = groupPdsScopes([audience]);
  const memberships = groupPdsScopes([audience], { joinAccess: false, memberships: true });
  const combined = groupPdsScopes([audience], { memberships: true });
  const session = (scope) => ({ did: actor, getTokenInfo: async () => ({ sub: actor, scope }) });
  const rows = new Map([[sessionPartition(join), session(join)], [sessionPartition(memberships), session(memberships)]]);
  assert.deepEqual([...rows.keys()], ['join', 'memberships']);
  const client = scopedPdsSessions({ clientFor: (partition) => ({ restore: async () => rows.get(partition) }) });
  assert.equal(await client.restoreFor(actor, { audience, method }), rows.get('join'));
  assert.equal(await client.restoreFor(actor, { audience, method: membershipsMethod }), rows.get('memberships'));
  assert.equal(await client.hasPermissions(actor, combined.split(' ')), true);
  rows.delete('join');
  assert.equal(await client.restoreFor(actor, { audience, method }), undefined);
  assert.equal(await client.restoreFor(actor, { audience, method: membershipsMethod }), rows.get('memberships'));
});

test('club reads use a separate PDS grant limited to the club Group Host', async () => {
  const { scopedPdsSessions, sessionPartition } = await import('../src/issuer-pds-sessions.mjs');
  const other = 'did:web:other.test#atgrp';
  const club = groupPdsScopes([audience, other], { joinAccess: false, memberships: true, club: [audience] });
  assert.match(club, new RegExp(`rpc:org.atgrp.internal.listSpaceRecords\\?aud=${encodeURIComponent(audience)}`));
  assert.match(club, /listMembers/);
  assert.doesNotMatch(club, new RegExp(`listSpaceRecords\\?aud=${encodeURIComponent(other)}`));
  assert.doesNotMatch(groupPdsScopes([audience], { memberships: true }), /listSpaceRecords|listMembers/);
  assert.equal(sessionPartition(club), 'club');
  const session = (scope) => ({ did: actor, getTokenInfo: async () => ({ sub: actor, scope }) });
  const memberships = groupPdsScopes([audience], { joinAccess: false, memberships: true });
  const rows = new Map([['memberships', session(memberships)], ['club', session(club)]]);
  const client = scopedPdsSessions({ clientFor: (partition) => ({ restore: async () => rows.get(partition) }) });
  for (const method of ['org.atgrp.internal.listSpaceRecords', 'org.atgrp.internal.listMembers']) {
    assert.equal(await client.restoreFor(actor, { audience, method }), rows.get('club'));
    assert.equal(await client.restoreFor(actor, { audience: other, method }), undefined);
  }
  assert.equal(await client.restoreFor(actor, { audience, method: 'org.atgrp.internal.getActorGroups' }), rows.get('memberships'));
  rows.delete('club');
  assert.equal(await client.restoreFor(actor, { audience, method: 'org.atgrp.internal.listSpaceRecords' }), undefined);
  assert.equal(await client.hasPermissions(actor, club.split(' ')), false);
});

test('discussion write scopes are only requested alongside a club read grant', () => {
  const write = 'space:app.collectivesocial.group.space?authority=did%3Aplc%3Agroup&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=create';
  assert.ok(groupPdsScopes([audience], { club: [audience], spaceWrites: [write] }).split(' ').includes(write));
  assert.doesNotMatch(groupPdsScopes([audience], { spaceWrites: [write] }), /space:/);
  assert.doesNotMatch(groupPdsScopes([audience], { club: [audience], spaceWrites: ['space:x?action=delete'] }), /space:/);
});

test('service tokens are reused only until shortly before their absolute expiry', async (t) => {
  const method = 'org.atgrp.internal.getActorGroups';
  const jwt = exp => `e30.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.sig`;
  let mints = 0;
  let issued = () => jwt(Math.floor(Date.now() / 1000) + 60);
  let delay = 0;
  const oauthClient = { restore: async () => ({ did: actor,
    getTokenInfo: async () => ({ sub: actor, scope: groupPdsScopes([audience], { memberships: true }) }),
    async fetchHandler() { mints += 1; t.mock.timers.tick(delay); return Response.json({ token: issued() }); } }) };
  t.mock.timers.enable({ apis: ['Date'], now: 1_800_000_000_000 });
  const credential = pdsServiceAuth({ oauthClient, audiences: [audience], readMembers: true });
  const input = { actor, audience, method };
  await credential(input);
  t.mock.timers.tick(44_000);
  await credential(input);
  assert.equal(mints, 1);
  t.mock.timers.tick(2_000);
  await credential(input);
  assert.equal(mints, 2);
  // A PDS that shortens the token's lifetime bounds reuse too.
  t.mock.timers.tick(60_000);
  issued = () => jwt(Math.floor(Date.now() / 1000) + 20);
  await credential(input);
  t.mock.timers.tick(6_000);
  await credential(input);
  assert.equal(mints, 4);
  // A response slower than the reuse window is used once and not kept.
  t.mock.timers.tick(60_000);
  issued = () => jwt(Math.floor(Date.now() / 1000) + 60);
  delay = 50_000;
  await credential(input);
  delay = 0;
  await credential(input);
  assert.equal(mints, 6);
});
