import assert from 'node:assert/strict';
import test from 'node:test';
import { mcpIntrospection } from '../src/mcp-introspection.mjs';

const issuer = 'https://issuer.test';
const resource = 'https://collective.test/mcp';
const endpoint = issuer + '/token/introspection';
const active = {
  active: true, iss: issuer, aud: resource, exp: 61, token_type: 'Bearer',
  subject_type: 'person', sub: 'did:plc:reader', scope: 'collective:mcp collective:groups:join',
};

test('introspects a pinned, revocable MCP access token and rejects mismatched grants', async () => {
  let result = active;
  let calls = 0;
  const authenticate = mcpIntrospection({
    issuer, resource, endpoint, clientId: 'collective:resource', clientSecret: 'secret+example',
    now: () => 60_000,
    fetch: async (url, init) => {
      calls += 1;
      assert.equal(url.href, endpoint);
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.authorization, 'Basic ' + btoa('collective%3Aresource:secret%2Bexample'));
      assert.equal(init.body.get('token'), 'opaque-token');
      assert.equal(init.body.get('token_type_hint'), 'access_token');
      return Response.json(result);
    },
  });
  assert.equal(await authenticate('DPoP opaque-token'), undefined);
  assert.equal(calls, 0);
  assert.deepEqual(await authenticate('Bearer opaque-token'), {
    actor: 'did:plc:reader', subjectType: 'person', scopes: ['collective:mcp', 'collective:groups:join'], expiresAt: 61,
  });
  for (const invalid of [
    { active: false }, { aud: issuer }, { aud: [resource, issuer] }, { exp: 60 },
    { nbf: 61 }, { iss: 'https://wrong.test' }, { iss: undefined }, { token_type: undefined },
    { cnf: {} }, { subject_type: 'group' }, { sub: 'login-name' },
  ]) {
    result = { ...active, ...invalid };
    assert.equal(await authenticate('Bearer opaque-token'), undefined, JSON.stringify(invalid));
  }
  assert.equal(calls, 12);
});

test('introspection transport failures fail closed', async () => {
  const authenticate = mcpIntrospection({
    issuer, resource, endpoint, clientId: 'resource', clientSecret: 'example',
    fetch: async () => new Response(null, { status: 503 }),
  });
  await assert.rejects(authenticate('Bearer opaque-token'), { status: 503 });
});

test('loopback introspection stays on 127.0.0.1 for the issuer itself and forwards its public host', async () => {
  const seen = [];
  const authenticate = mcpIntrospection({ issuer, resource, endpoint, clientId: 'c', clientSecret: 's', loopback: 'http://127.0.0.1:4400',
    now: () => 60_000, fetch: async (url, init) => { seen.push([url.href, init.headers]); return Response.json(active); } });
  assert.equal((await authenticate('Bearer opaque-token')).actor, 'did:plc:reader');
  assert.equal(seen[0][0], 'http://127.0.0.1:4400/token/introspection');
  assert.equal(seen[0][1]['x-forwarded-host'], 'issuer.test');
  assert.equal(seen[0][1]['x-forwarded-proto'], 'https');
  for (const loopback of ['http://localhost:4400', 'https://127.0.0.1:4400', 'http://10.0.0.1:4400']) {
    assert.throws(() => mcpIntrospection({ issuer, resource, endpoint, clientId: 'c', clientSecret: 's', loopback }), TypeError);
  }
  const query = [];
  await mcpIntrospection({ issuer, resource, endpoint: endpoint + '?tenant=pilot', clientId: 'c', clientSecret: 's',
    loopback: 'http://127.0.0.1:4400', now: () => 60_000, fetch: async url => { query.push(url.href); return Response.json(active); } })('Bearer t');
  assert.deepEqual(query, ['http://127.0.0.1:4400/token/introspection?tenant=pilot']);
  assert.throws(() => mcpIntrospection({ issuer, resource, endpoint: 'https://other.test/token/introspection',
    clientId: 'c', clientSecret: 's', loopback: 'http://127.0.0.1:4400' }), TypeError);
});
