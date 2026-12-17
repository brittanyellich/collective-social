import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { consentPage, screenRegistration } from '../src/issuer-registration.mjs';
import { applyConsent, refreshAbsolute, refreshIdle } from '../src/issuer-refresh.mjs';
import { createPilotIssuer, joinScope, mcpScope } from '../src/pilot-issuer.mjs';

const staticRedirect = 'http://127.0.0.1:55172/callback';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const day = 24 * 60 * 60 * 1000;

// Issuer over a durable SQLite store. The consent step uses the same
// applyConsent the issuer's interaction handler uses; `restart` builds a fresh
// provider over the same store.
async function startIssuer(t) {
  const directory = mkdtempSync(join(tmpdir(), 'collective-refresh-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', clientCallback: staticRedirect,
    filename: join(directory, 'issuer.sqlite'),
    listings: { 'did:plc:group': { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = { ...JSON.parse(readFileSync(output, 'utf8')), registration: { enabled: true } };
  let issuer = await createPilotIssuer(config);
  let oidc = issuer.provider.callback();
  const consents = [];
  const server = createServer(async (req, res) => {
    try {
      if (req.url.startsWith('/interaction/')) {
        const details = await issuer.provider.interactionDetails(req, res);
        if (details.prompt.name === 'login') {
          return issuer.provider.interactionFinished(req, res, { login: { accountId: 'did:plc:alice' } }, { mergeWithLastSubmission: false });
        }
        consents.push(details.prompt.details);
        const requested = new Set(String(details.params.scope ?? '').split(' '));
        const grant = details.grantId ? await issuer.provider.Grant.find(details.grantId)
          : new issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: details.params.client_id });
        applyConsent(grant, { resource: issuer.resource.href, scopes: details.prompt.details.missingResourceScopes?.[issuer.resource.href] ?? [],
          client: await issuer.provider.Client.find(details.params.client_id), requested });
        return issuer.provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true });
      }
      if (req.url === '/reg' && req.method === 'POST') {
        const rejected = await screenRegistration(req, issuer.registration);
        if (rejected) return res.writeHead(rejected.status).end();
      }
      return oidc(req, res);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.close();
    await issuer.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'issuer.test' };
  async function restart() {
    await issuer.close();
    issuer = await createPilotIssuer(config);
    oidc = issuer.provider.callback();
  }
  async function authorize(params) {
    const cookies = new Map();
    let location = 'https://issuer.test/auth?' + new URLSearchParams(params);
    for (let hop = 0; hop < 12; hop += 1) {
      const url = new URL(location);
      if (url.origin !== 'https://issuer.test') return url;
      const response = await fetch(base + url.pathname + url.search, { redirect: 'manual',
        headers: { ...headers, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') } });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const at = pair.indexOf('=');
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      if (response.status < 300 || response.status >= 400) throw new Error('Authorization stopped with ' + response.status);
      location = new URL(response.headers.get('location'), 'https://issuer.test').href;
    }
    throw new Error('Too many redirects');
  }
  const post = (path, body) => fetch(base + path, { method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const token = async body => {
    const response = await post('/token', body);
    return { status: response.status, body: await response.json() };
  };
  async function connect(clientId, redirect, extra = {}) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const location = await authorize({ client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: mcpScope,
      code_challenge: challenge, code_challenge_method: 'S256', ...extra });
    const code = location.searchParams.get('code');
    assert.ok(code, location.href);
    return token({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier });
  }
  async function dcrClient() {
    const response = await fetch(base + '/reg', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [claude], client_name: 'Claude' }) });
    assert.equal(response.status, 201);
    return (await response.json()).client_id;
  }
  const introspect = async value => (await (await post('/token/introspection', { token: value,
    client_id: config.introspection.client_id, client_secret: config.introspection.client_secret })).json()).active;
  return { get issuer() { return issuer; }, restart, connect, dcrClient, token, post, introspect, consents };
}

const clients = [
  ['static pilot client', async () => ['collective-mcp-pilot', staticRedirect]],
  ['DCR client', async env => [await env.dcrClient(), claude]],
];

for (const [name, setup] of clients) {
  test(`${name}: refresh survives restart, rotates and binds client, resource and scope`, async t => {
    const env = await startIssuer(t);
    const [clientId, redirect] = await setup(env);
    const first = await env.connect(clientId, redirect);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.refresh_token);
    assert.ok(first.body.expires_in <= 3600);
    assert.equal(first.body.scope, mcpScope);

    await env.restart();
    const second = await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: clientId });
    assert.equal(second.status, 200, JSON.stringify(second.body) + clientId);
    assert.notEqual(second.body.refresh_token, first.body.refresh_token);
    assert.ok(second.body.expires_in <= 3600);
    assert.equal(await env.introspect(second.body.access_token), true);

    const other = clientId === 'collective-mcp-pilot' ? await env.dcrClient() : 'collective-mcp-pilot';
    const mismatched = await env.token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: other });
    assert.equal(mismatched.body.error, 'invalid_grant');
    const wider = await env.token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: clientId,
      scope: mcpScope + ' ' + joinScope });
    assert.equal(wider.body.error, 'invalid_scope');
    const elsewhere = await env.token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: clientId,
      resource: 'https://elsewhere.test/mcp' });
    assert.equal(elsewhere.body.error, 'invalid_target');
    // Rejected attempts neither consumed nor revoked the family.
    const third = await env.token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: clientId,
      resource: 'https://mcp.test/mcp', scope: mcpScope });
    assert.equal(third.status, 200, JSON.stringify(third.body));
    assert.equal(third.body.scope, mcpScope);
  });
}

test('a duplicate use within the grace window is refused without revoking; reuse after it revokes the family', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const first = await env.connect(clientId, claude);
  const refresh = value => env.token({ grant_type: 'refresh_token', refresh_token: value, client_id: clientId });
  const raced = await Promise.all([refresh(first.body.refresh_token), refresh(first.body.refresh_token)]);
  const winners = raced.filter(result => result.status === 200);
  assert.equal(winners.length, 1, JSON.stringify(raced.map(r => r.body.error)));
  assert.equal(raced.find(result => result.status !== 200).body.error, 'invalid_grant');
  assert.equal(await env.introspect(winners[0].body.access_token), true);
  // Another client presenting it is refused but does not revoke either.
  assert.equal((await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' })).body.error, 'invalid_grant');
  assert.equal(await env.introspect(winners[0].body.access_token), true);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31_000 });
  const replay = await refresh(first.body.refresh_token);
  assert.equal(replay.body.error, 'invalid_grant');
  assert.equal(await env.introspect(winners[0].body.access_token), false);
  assert.equal((await refresh(winners[0].body.refresh_token)).body.error, 'invalid_grant');
  await env.restart();
  assert.equal((await refresh(winners[0].body.refresh_token)).body.error, 'invalid_grant');
});

test('the revocation endpoint revokes the whole family durably', async t => {
  const env = await startIssuer(t);
  const first = await env.connect('collective-mcp-pilot', staticRedirect);
  const second = await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' });
  assert.equal((await env.post('/token/revocation', { token: second.body.refresh_token, client_id: 'collective-mcp-pilot' })).status, 200);
  assert.equal(await env.introspect(second.body.access_token), false);
  await env.restart();
  assert.equal((await env.token({ grant_type: 'refresh_token', refresh_token: second.body.refresh_token, client_id: 'collective-mcp-pilot' })).body.error, 'invalid_grant');
});

test('refresh tokens expire after 30 idle days, slide on use, and stop 90 days after consent', async t => {
  let now = Date.now();
  t.mock.timers.enable({ apis: ['Date'], now });
  const env = await startIssuer(t);
  const advance = ms => { now += ms; t.mock.timers.setTime(now); };
  const refresh = value => env.token({ grant_type: 'refresh_token', refresh_token: value, client_id: 'collective-mcp-pilot' });

  const idle = await env.connect('collective-mcp-pilot', staticRedirect);
  advance(refreshIdle * 1000 + 1000);
  assert.equal((await refresh(idle.body.refresh_token)).body.error, 'invalid_grant');

  let current = (await env.connect('collective-mcp-pilot', staticRedirect)).body.refresh_token;
  for (let used = 0; used < 3; used += 1) {
    advance(29 * day);
    await env.restart();
    const next = await refresh(current);
    assert.equal(next.status, 200, JSON.stringify(next.body));
    current = next.body.refresh_token;
  }
  // 87 days since consent: the access token is clamped to the absolute deadline.
  advance(3 * day - 600_000);
  const last = await refresh(current);
  assert.equal(last.status, 200);
  assert.ok(last.body.expires_in <= 600 && last.body.expires_in > 0, String(last.body.expires_in));
  advance(600_000 + 1000);
  assert.equal((await refresh(last.body.refresh_token)).body.error, 'invalid_grant');
  assert.equal(await env.introspect(last.body.access_token), false);
  assert.ok(refreshAbsolute > refreshIdle);
});

test('storage failures fail the request clearly and leave the family usable', async t => {
  const env = await startIssuer(t);
  const original = env.issuer.provider.RefreshToken.adapter.upsert;
  const adapter = env.issuer.provider.RefreshToken.adapter;
  adapter.upsert = async () => { throw new Error('storage down'); };
  const failed = await env.connect('collective-mcp-pilot', staticRedirect);
  assert.equal(failed.status, 500);
  assert.equal(failed.body.error, 'server_error');
  assert.equal(failed.body.access_token, undefined);
  delete adapter.upsert;
  assert.equal(adapter.upsert, original);

  const first = await env.connect('collective-mcp-pilot', staticRedirect);
  const access = env.issuer.provider.AccessToken.adapter;
  access.upsert = async () => { throw new Error('storage down'); };
  const rotation = await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' });
  assert.equal(rotation.status, 500);
  assert.equal(rotation.body.access_token, undefined);
  assert.equal(rotation.body.refresh_token, undefined);
  delete access.upsert;
  const retried = await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' });
  assert.equal(retried.status, 200, JSON.stringify(retried.body));
});

test('consent adds offline_access only for refresh-capable clients and grants openid without looping', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const result = await env.connect(clientId, claude, { scope: 'openid offline_access ' + mcpScope, prompt: 'consent', nonce: 'n' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.refresh_token);
  assert.ok(result.body.id_token);
  assert.equal(env.consents.length, 1);

  const grant = new env.issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: 'x' });
  applyConsent(grant, { resource: 'https://mcp.test/mcp', scopes: [mcpScope], requested: new Set(), client: { grantTypeAllowed: () => false } });
  assert.equal(grant.getOIDCScope(), '');
  const empty = new env.issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: 'x' });
  applyConsent(empty, { resource: 'https://mcp.test/mcp', scopes: [], requested: new Set(), client: { grantTypeAllowed: () => true } });
  assert.equal(empty.getOIDCScope(), '');

  assert.match(consentPage({ client: { clientId }, redirectUri: claude, action: 'x', durable: true }), /stays connected until you disconnect/);
  assert.doesNotMatch(consentPage({ client: { clientId }, redirectUri: claude, action: 'x' }), /stays connected/);
});
