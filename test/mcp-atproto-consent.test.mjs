import assert from 'node:assert/strict';
import test from 'node:test';
import { mcpIssuerBridge } from '../src/mcp-issuer-bridge.mjs';
import { oauthStore, subjectSessionStore } from '../src/oauth-store.mjs';

test('the AT Protocol callback completes the original MCP consent once', async () => {
  const actor = 'did:plc:reader';
  const callbackUrl = 'https://issuer.test/atproto/callback';
  const rows = new Map();
  const storage = {
    get: (key) => rows.get(key), put: (key, value) => rows.set(key, value), delete: (key) => rows.delete(key),
    transaction: async (fn) => fn(storage),
  };
  const config = { storage, secret: crypto.getRandomValues(new Uint8Array(32)), clientId: 'https://issuer.test/client.json' };
  const pending = oauthStore({ ...config, kind: 'mcp-pds-consent' });
  const sessions = oauthStore({ ...config, kind: 'mcp-pds-session' });
  const signIns = oauthStore({ ...config, kind: 'mcp-pds-session', partition: 'identity-only' });
  await sessions.set(actor, { refresh: 'existing-join-grant' });
  const consent = mcpIssuerBridge({
    callbackUrl, audiences: ['did:web:host.test#atproto_group'], pending,
    completed: oauthStore({ ...config, kind: 'mcp-pds-completed' }),
    interactionPath: (uid) => '/resume/' + uid,
    clientFor: ({ actor: expected, attempt, scope }) => ({
      authorize: async (did, options) => {
        assert.equal(did, actor);
        assert.equal(options.redirect_uri, callbackUrl);
        assert.equal(options.scope, 'atproto');
        assert.equal(scope, 'atproto');
        return new URL('https://pds.test/authorize');
      },
      callback: async () => {
        const scoped = subjectSessionStore(signIns, expected);
        await assert.rejects(scoped.set('did:plc:other', { refresh: 'unrelated' }));
        await scoped.set(actor, { refresh: 'fixture' });
        return { state: attempt, session: { did: actor, getTokenInfo: async () => ({ sub: actor, scope }) } };
      },
    }),
  });
  const interaction = { uid: 'pending-mcp', accountId: actor };
  assert.equal(await consent.resume(interaction), false);
  const begun = await consent.begin({ ...interaction, join: false });
  assert.equal(begun.headers.get('location'), 'https://pds.test/authorize');
  const cookie = begun.headers.get('set-cookie').split(';')[0];
  const returned = callbackUrl + '?code=fixture&state=sdk-state';
  assert.equal((await consent.callback(new Request(returned))).status, 400);
  const request = () => new Request(returned, { headers: { cookie } });
  const result = await consent.callback(request());
  assert.equal(result.headers.get('location'), 'https://issuer.test/resume/pending-mcp');
  assert.match(result.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await consent.callback(request())).status, 400);
  assert.equal(await consent.resume({ ...interaction, uid: 'other-mcp' }), false);
  assert.equal(await consent.resume(interaction), true);
  assert.equal(await consent.resume(interaction), false);
  assert.deepEqual(await signIns.get(actor), { refresh: 'fixture' });
  assert.deepEqual(await sessions.get(actor), { refresh: 'existing-join-grant' });
});
