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
import { issuerInteraction } from '../src/issuer-interaction.mjs';
import { consentPage as issuerConsentPage, issuerAsset } from '../src/issuer-pages.mjs';
import { issuerGrantSchema } from '../src/issuer-grants.mjs';
import { DatabaseSync } from 'node:sqlite';
import { applyConsent, refreshAbsolute, refreshConfiguration, refreshIdle } from '../src/issuer-refresh.mjs';
import { createPilotIssuer, joinScope, mcpScope } from '../src/pilot-issuer.mjs';
import { mcpIntrospection } from '../src/mcp-introspection.mjs';

const staticRedirect = 'http://127.0.0.1:55172/callback';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const day = 24 * 60 * 60 * 1000;

// Issuer over a durable SQLite store, driven through the production sign-in
// and consent handler (src/issuer-interaction.mjs) with the PDS bridge
// stubbed. `restart` builds a fresh provider over the same store.
async function startIssuer(t, { grantDatabase, bridgeResume = false, resolveAccountId = async () => 'did:plc:alice' } = {}) {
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
  const options = { grantDatabase: grantDatabase?.(directory) };
  const pages = [];
  const signedIn = new Set();
  const bridge = {
    // Stands in for the PDS round trip: begin returns straight to the interaction.
    begin: async ({ uid }) => {
      signedIn.add(uid);
      return new Response(null, { status: 303, headers: { location: '/interaction/' + uid } });
    },
    resumeLogin: async uid => signedIn.delete(uid) ? 'did:plc:alice' : undefined,
    resume: async () => bridgeResume,
  };
  let issuer, oidc, interaction, send;
  async function boot() {
    issuer = await createPilotIssuer(config, options);
    oidc = issuer.provider.callback();
    ({ interaction, send } = issuerInteraction({ issuer: issuer.issuer, resource: issuer.resource, formActions: "'self'", provider: issuer.provider,
      bridge, resolveAccountId, pdsOAuthClient: { hasPermissions: async () => true }, config,
      registration: issuer.registration }));
  }
  await boot();
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'https://issuer.test');
      if (url.pathname.startsWith('/interaction/')) return await interaction(req, res, url);
      const asset = issuerAsset(url.pathname);
      if (asset) return send(res, 200, asset.body, asset.type);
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
    await boot();
  }
  // Follows redirects and submits the sign-in and consent forms like a person.
  async function authorize(params, cookies = new Map(), decision = 'allow') {
    let location = 'https://issuer.test/auth?' + new URLSearchParams(params);
    let body;
    for (let hop = 0; hop < 16; hop += 1) {
      const url = new URL(location);
      if (url.origin !== 'https://issuer.test') return url;
      const response = await fetch(base + url.pathname + url.search, { redirect: 'manual', method: body === undefined ? 'GET' : 'POST', body,
        headers: { ...headers, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; '),
          ...(body !== undefined && { origin: 'https://issuer.test', 'content-type': 'application/x-www-form-urlencoded' }) } });
      body = undefined;
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const at = pair.indexOf('=');
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      if (response.status === 200 && url.pathname.startsWith('/interaction/')) {
        const page = await response.text();
        pages.push(page);
        body = page.includes('name="account"') ? 'account=alice.test' : 'decision=' + decision;
        continue;
      }
      if (response.status < 300 || response.status >= 400) return { status: response.status, body: await response.text() };
      location = new URL(response.headers.get('location'), 'https://issuer.test').href;
    }
    throw new Error('Too many redirects');
  }
  const post = (path, body) => fetch(base + path, { method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  const tokenResponse = async body => {
    const response = await post('/token', body);
    return { status: response.status, retryAfter: response.headers.get('retry-after'), body: await response.json() };
  };
  async function connect(clientId, redirect, extra = {}, cookies) {
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const location = await authorize({ client_id: clientId, response_type: 'code', redirect_uri: redirect, scope: mcpScope,
      code_challenge: challenge, code_challenge_method: 'S256', ...extra }, cookies);
    const code = location.searchParams?.get('code');
    assert.ok(code, JSON.stringify(location));
    return tokenResponse({ grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: clientId, code_verifier: verifier });
  }
  async function dcrClient(body = {}) {
    const response = await fetch(base + '/reg', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: [claude], client_name: 'Claude', ...body }) });
    if (response.status !== 201) return { status: response.status };
    return (await response.json()).client_id;
  }
  const introspect = async value => (await (await post('/token/introspection', { token: value,
    client_id: config.introspection.client_id, client_secret: config.introspection.client_secret })).json()).active;
  return { get issuer() { return issuer; }, config, restart, authorize, connect, dcrClient, token: tokenResponse, post, introspect, pages, base, headers };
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

test('a duplicate use within the grace window gets a retryable 503 without revoking; reuse after it revokes the family', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const first = await env.connect(clientId, claude);
  const refresh = value => env.token({ grant_type: 'refresh_token', refresh_token: value, client_id: clientId });
  const winner = await refresh(first.body.refresh_token);
  assert.equal(winner.status, 200);
  const duplicate = await refresh(first.body.refresh_token);
  assert.equal(duplicate.status, 503);
  assert.equal(duplicate.body.error, 'temporarily_unavailable');
  assert.equal(duplicate.retryAfter, '1');
  assert.equal(duplicate.body.access_token, undefined);
  assert.equal(await env.introspect(winner.body.access_token), true);
  // Another client presenting it is refused (client binding) and revokes nothing.
  assert.equal((await env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' })).body.error, 'invalid_grant');
  assert.equal(await env.introspect(winner.body.access_token), true);

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 31_000 });
  const replay = await refresh(first.body.refresh_token);
  assert.equal(replay.body.error, 'invalid_grant');
  assert.equal(await env.introspect(winner.body.access_token), false);
  assert.equal((await refresh(winner.body.refresh_token)).body.error, 'invalid_grant');
  await env.restart();
  assert.equal((await refresh(winner.body.refresh_token)).body.error, 'invalid_grant');
});

// D1-like async store: every statement awaits, and finds of refresh tokens can
// be held until both requests have read the token as unconsumed.
function asyncStore(barrier) {
  return directory => {
    const db = new DatabaseSync(join(directory, 'grants-async.sqlite'));
    db.exec(issuerGrantSchema);
    const pause = () => new Promise(resolve => setImmediate(resolve));
    return {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {
          async get(...values) {
            await pause();
            const row = statement.get(...values);
            if (barrier.armed && values[0] === 'RefreshToken' && /WHERE model = \? AND key = \?/.test(sql)) await barrier.wait();
            return row;
          },
          async run(...values) {
            await pause();
            return statement.run(...values);
          },
        };
      },
      close: () => db.close(),
    };
  };
}

test('concurrent refreshes that both read the token unconsumed mint exactly one successor', async t => {
  let release;
  const both = new Promise(resolve => { release = resolve; });
  let arrived = 0;
  const barrier = { armed: false, wait: () => { arrived += 1; if (arrived === 2) release(); return both; } };
  const env = await startIssuer(t, { grantDatabase: asyncStore(barrier) });
  const first = await env.connect('collective-mcp-pilot', staticRedirect);
  barrier.armed = true;
  const refresh = () => env.token({ grant_type: 'refresh_token', refresh_token: first.body.refresh_token, client_id: 'collective-mcp-pilot' });
  const raced = await Promise.all([refresh(), refresh()]);
  barrier.armed = false;
  assert.equal(arrived, 2);
  const winners = raced.filter(result => result.status === 200);
  const losers = raced.filter(result => result.status !== 200);
  assert.equal(winners.length, 1, JSON.stringify(raced.map(result => result.body.error)));
  assert.equal(losers[0].status, 503);
  assert.equal(losers[0].retryAfter, '1');
  assert.equal(losers[0].body.access_token, undefined);
  assert.equal(await env.introspect(winners[0].body.access_token), true);
  const next = await env.token({ grant_type: 'refresh_token', refresh_token: winners[0].body.refresh_token, client_id: 'collective-mcp-pilot' });
  assert.equal(next.status, 200, JSON.stringify(next.body));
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

test('the issuer introspects its own MCP tokens over loopback with its public identity, and sees revocation', async t => {
  const env = await startIssuer(t);
  const first = await env.connect('collective-mcp-pilot', staticRedirect);
  const authenticate = mcpIntrospection({ issuer: 'https://issuer.test', resource: 'https://mcp.test/mcp',
    endpoint: 'https://issuer.test/token/introspection', loopback: env.base,
    clientId: env.config.introspection.client_id, clientSecret: env.config.introspection.client_secret });
  const grant = await authenticate('Bearer ' + first.body.access_token);
  assert.equal(grant.actor, 'did:plc:alice');
  assert.deepEqual(grant.scopes, mcpScope.split(' '));
  assert.equal(await authenticate('Bearer not-a-token'), undefined);
  assert.equal((await env.post('/token/revocation', { token: first.body.refresh_token, client_id: 'collective-mcp-pilot' })).status, 200);
  assert.equal(await authenticate('Bearer ' + first.body.access_token), undefined);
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

test('fresh consent through the production handler shows durable copy, adds offline_access and openid, and does not loop', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const result = await env.connect(clientId, claude, { scope: 'openid offline_access ' + mcpScope, prompt: 'consent', nonce: 'n' });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.refresh_token);
  assert.ok(result.body.id_token);
  assert.equal(env.pages.filter(page => page.includes('Expires after 30 days without renewal, or 90 days at most.')).length, 1);
  assert.equal(env.pages.length, 2);

  const grant = new env.issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: 'x' });
  applyConsent(grant, { resource: 'https://mcp.test/mcp', scopes: [mcpScope], requested: new Set(), client: { grantTypeAllowed: () => false } });
  assert.equal(grant.getOIDCScope(), '');
  const empty = new env.issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: 'x' });
  applyConsent(empty, { resource: 'https://mcp.test/mcp', scopes: [], requested: new Set(), client: { grantTypeAllowed: () => true } });
  assert.equal(empty.getOIDCScope(), '');
  assert.doesNotMatch(consentPage({ client: { clientId }, redirectUri: claude, permissions: [] }), /Expires after/);
});

test('consent resumed after the PDS bridge issues a durable connection without a second page', async t => {
  const env = await startIssuer(t, { bridgeResume: true });
  const result = await env.connect('collective-mcp-pilot', staticRedirect);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.ok(result.body.refresh_token);
  assert.equal(env.pages.filter(page => page.includes('value="allow"')).length, 0);
});

test('a pre-change grant without offline_access asks for consent again instead of issuing access only', async t => {
  const env = await startIssuer(t);
  const cookies = new Map();
  const first = await env.connect('collective-mcp-pilot', staticRedirect, {}, cookies);
  const { grantId } = await env.issuer.provider.AccessToken.find(first.body.access_token);
  const old = await env.issuer.provider.Grant.find(grantId);
  delete old.openid;
  await old.save();
  await env.restart();
  const pagesBefore = env.pages.length;
  const again = await env.connect('collective-mcp-pilot', staticRedirect, {}, cookies);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.ok(again.body.refresh_token);
  assert.equal(env.pages.slice(pagesBefore).filter(page => page.includes('value="allow"')).length, 1);

  // Defence in depth: a code exchange for a grant without offline_access fails.
  const { issueRefreshToken } = refreshConfiguration();
  const capable = { grantTypeAllowed: () => true };
  assert.throws(() => issueRefreshToken({ oidc: { entities: { Grant: old } } }, capable), { error_description: /lasting connection/ });
  assert.throws(() => issueRefreshToken({ oidc: { entities: { Grant: old } } }, { grantTypeAllowed: () => false }), { error_description: /refresh tokens/ });
});

test('clients without refresh_token are refused at registration, startup and authorization', async t => {
  const env = await startIssuer(t);
  assert.deepEqual(await env.dcrClient({ grant_types: ['authorization_code'] }), { status: 400 });
  await assert.rejects(createPilotIssuer({ ...env.config, clients: [{ ...env.config.clients[0], grant_types: ['authorization_code'] }] }),
    /collective-mcp-pilot/);
  // A client stored before this change that only allows authorization_code.
  await env.issuer.provider.Client.adapter.upsert('legacy-client', { client_id: 'legacy-client', redirect_uris: [claude],
    grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none' });
  const response = await fetch(env.base + '/auth?' + new URLSearchParams({ client_id: 'legacy-client', response_type: 'code',
    redirect_uri: claude, scope: mcpScope, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' }), { headers: env.headers, redirect: 'manual' });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'unauthorized_client');
});

// Steps the browser flow until the issuer shows a page, returning it with its URL and cookies.
async function openPage(env, params, cookies = new Map(), start) {
  let location = start ?? 'https://issuer.test/auth?' + new URLSearchParams({ response_type: 'code', code_challenge: 'x'.repeat(43),
    code_challenge_method: 'S256', scope: mcpScope, ...params });
  for (let hop = 0; hop < 16; hop += 1) {
    const url = new URL(location);
    const response = await fetch(env.base + url.pathname + url.search, { redirect: 'manual',
      headers: { ...env.headers, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') } });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    if (response.status !== 303 && response.status !== 302) return { url, cookies, response, page: await response.text() };
    location = new URL(response.headers.get('location'), 'https://issuer.test').href;
  }
  throw new Error('Too many redirects');
}
const submit = (env, path, cookies, body, extra = {}) => fetch(env.base + path, { method: 'POST', redirect: 'manual', body,
  headers: { ...env.headers, origin: 'https://issuer.test', 'content-type': 'application/x-www-form-urlencoded',
    cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; '), ...extra } });
async function consentFor(env, params, cookies = new Map()) {
  const login = await openPage(env, params, cookies);
  if (login.page.includes('name="decision"')) return login;
  const signedIn = await submit(env, login.url.pathname, cookies, 'account=alice.test');
  assert.equal(signedIn.status, 303);
  const consent = await openPage(env, params, cookies, new URL(signedIn.headers.get('location'), 'https://issuer.test').href);
  assert.match(consent.page, /name="decision"/);
  return consent;
}
function rows(env) {
  const db = new DatabaseSync(env.config.filename, { readOnly: true });
  try {
    return db.prepare("SELECT count(*) AS n FROM issuer_grants WHERE model IN ('Grant', 'AuthorizationCode', 'AccessToken', 'RefreshToken')").get().n;
  } finally { db.close(); }
}
const plainCsp = "default-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const noInline = (page, response) => {
  assert.doesNotMatch(page, /<script|<style|<[^>]*\s(?:style|on[a-z]+)=/i);
  const csp = response.headers.get('content-security-policy');
  assert.equal(csp, "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
  assert.doesNotMatch(csp, /unsafe-inline|https?:\/\/(?!127)/);
};

test('the consent page names an unverified DCR client, escapes it, and lists exactly the requested permissions', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient({ client_name: '<script>alert(1)</script><img src=x onerror=alert(2)>' });
  const { page, response } = await consentFor(env, { client_id: clientId, redirect_uri: claude, scope: mcpScope + ' ' + joinScope });
  noInline(page, response);
  assert.match(page, /<p class="issuer-badge">Unverified app<\/p>/);
  assert.match(page, /judge it by the address below/);
  assert.match(page, /<p class="issuer-app-name">&#60;script&#62;alert\(1\)&#60;\/script&#62;&#60;img src=x onerror=alert\(2\)&#62;<\/p>/);
  assert.match(page, /<p class="issuer-host">claude\.ai<\/p>/);
  assert.deepEqual([...page.matchAll(/<li(?: [^>]*)?>(.*?)<\/li>/g)].map(match => match[1]),
    ['See the list of public groups', 'Join open groups or ask to be admitted, as you']);
  assert.match(page, /Expires after 30 days without renewal, or 90 days at most\. It gets no more access than listed here\. The app can end this connection at any time if it supports revoking access\./);
  assert.doesNotMatch(page, /stays connected|disconnect|unused/);
  assert.match(page, /<button class="issuer-primary" name="decision" value="allow">Allow<\/button><button class="issuer-secondary" name="decision" value="deny">Cancel<\/button>/);

  const only = await consentFor(env, { client_id: clientId, redirect_uri: claude, scope: mcpScope });
  assert.deepEqual([...only.page.matchAll(/<li(?: [^>]*)?>(.*?)<\/li>/g)].map(match => match[1]), ['See the list of public groups']);
});

test('the consent page escapes a hostile host and marks already allowed permissions', () => {
  const page = issuerConsentPage({ host: '"><script>x</script>', verified: false, name: 'a&b',
    permissions: [{ text: 'See the list of public groups', granted: true }, { text: '<b>x</b>' }] });
  assert.match(page, /<p class="issuer-host">&#34;&#62;&#60;script&#62;x&#60;\/script&#62;<\/p>/);
  assert.match(page, /<li class="issuer-granted">See the list of public groups <span class="issuer-tag">Already allowed<\/span><\/li><li>&#60;b&#62;x&#60;\/b&#62;<\/li>/);
  assert.doesNotMatch(page, /<script>/);
});

test('Allow on the redesigned consent page issues a working code and token', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const result = await env.connect(clientId, claude);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(await env.introspect(result.body.access_token), true);
  assert.ok(result.body.refresh_token);
});

test('Cancel finishes the interaction with access_denied, saves no grant and issues no token', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const consent = await consentFor(env, { client_id: clientId, redirect_uri: claude, state: 'st' });
  const before = rows(env);
  const cancelled = await submit(env, consent.url.pathname, consent.cookies, 'decision=deny');
  assert.equal(cancelled.status, 303);
  let location = new URL(cancelled.headers.get('location'), 'https://issuer.test');
  for (let hop = 0; location.origin === 'https://issuer.test' && hop < 8; hop += 1) {
    const next = await fetch(env.base + location.pathname + location.search, { redirect: 'manual',
      headers: { ...env.headers, cookie: [...consent.cookies].map(([k, v]) => k + '=' + v).join('; ') } });
    location = new URL(next.headers.get('location'), 'https://issuer.test');
  }
  assert.equal(location.origin + location.pathname, claude);
  assert.equal(location.searchParams.get('error'), 'access_denied');
  assert.equal(location.searchParams.get('state'), 'st');
  assert.equal(location.searchParams.get('code'), null);
  assert.equal(rows(env), before);
  assert.equal(before, 0);
  // The interaction is over: replaying Cancel or Allow on it does nothing.
  assert.notEqual((await submit(env, consent.url.pathname, consent.cookies, 'decision=allow')).status, 303);
  assert.equal(rows(env), 0);
});

test('Cancel is rejected without the issuer Origin, the form content type, or the interaction cookie, and on another interaction', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const consent = await consentFor(env, { client_id: clientId, redirect_uri: claude });
  const other = await consentFor(env, { client_id: clientId, redirect_uri: claude });
  for (const response of [
    await submit(env, consent.url.pathname, consent.cookies, 'decision=deny', { origin: 'https://evil.test' }),
    await submit(env, consent.url.pathname, consent.cookies, 'decision=deny', { origin: '' }),
    await submit(env, consent.url.pathname, consent.cookies, 'decision=deny', { 'content-type': 'text/plain' }),
    await submit(env, consent.url.pathname, new Map(), 'decision=deny'),
    await submit(env, other.url.pathname, consent.cookies, 'decision=deny'),
  ]) {
    assert.ok(response.status >= 400, String(response.status));
    assert.equal(response.headers.get('location'), null);
    const csp = response.headers.get('content-security-policy');
    if (csp) assert.equal(csp, plainCsp);
  }
  assert.equal(rows(env), 0);
  // The genuine interaction still completes afterwards.
  const allowed = await submit(env, consent.url.pathname, consent.cookies, 'decision=allow');
  assert.equal(allowed.status, 303);
  assert.equal(rows(env), 1);
});

test('the sign-in page labels the field, explains it, and shows escaped errors tied to the input', async t => {
  const env = await startIssuer(t, { resolveAccountId: async account => { if (account === 'alice.test') return 'did:plc:alice'; throw new Error('nope'); } });
  const clientId = await env.dcrClient();
  const { page, url, cookies, response } = await openPage(env, { client_id: clientId, redirect_uri: claude });
  noInline(page, response);
  assert.match(page, /<label for="account">Handle or DID<\/label><input id="account" name="account" required/);
  assert.match(page, /placeholder="alice\.bsky\.social"/);
  assert.match(page, /aria-describedby="account-hint"/);
  assert.match(page, /<p class="issuer-hint" id="account-hint">/);
  assert.doesNotMatch(page, /aria-invalid/);
  assert.ok(page.indexOf('id="account"') < page.indexOf('<button'));

  const empty = await submit(env, url.pathname, cookies, 'account=+');
  assert.equal(empty.status, 400);
  const emptyPage = await empty.text();
  assert.match(emptyPage, /aria-describedby="account-error account-hint" aria-invalid="true" autofocus/);
  assert.match(emptyPage, /<p class="issuer-error" id="account-error" role="alert" aria-live="assertive">Enter your handle or DID to continue\.<\/p>/);

  const bad = await submit(env, url.pathname, cookies, new URLSearchParams({ account: '"><script>alert(1)</script>' }).toString());
  assert.equal(bad.status, 400);
  const badPage = await bad.text();
  noInline(badPage, bad);
  assert.match(badPage, /value="&#34;&#62;&#60;script&#62;alert\(1\)&#60;\/script&#62;"/);
  assert.match(badPage, /We couldn’t find that account/);

  assert.equal((await submit(env, url.pathname, cookies, 'account=alice.test')).status, 303);
});

test('the issuer serves its own stylesheet and logo', async t => {
  const env = await startIssuer(t);
  const css = await fetch(env.base + '/issuer-assets/issuer.css');
  assert.equal(css.headers.get('content-type'), 'text/css; charset=utf-8');
  assert.doesNotMatch(await css.text(), /@import|url\(/);
  const logo = await fetch(env.base + '/issuer-assets/logo.png');
  assert.equal(logo.headers.get('content-type'), 'image/png');
  for (const response of [css, logo]) assert.equal(response.headers.get('content-security-policy'), plainCsp);
  assert.equal(issuerAsset('/issuer-assets/other.css'), undefined);
  assert.equal(issuerAsset('/issuer-assets/issuer.css/x'), undefined);
});

test('only the styled sign-in and consent pages get the style and image CSP; plain issuer errors keep the prior policy', async t => {
  const env = await startIssuer(t);
  const clientId = await env.dcrClient();
  const consent = await consentFor(env, { client_id: clientId, redirect_uri: claude });
  noInline(consent.page, consent.response);
  const unknown = await fetch(env.base + '/interaction/nope' + consent.url.pathname.slice('/interaction/'.length), {
    headers: { ...env.headers, cookie: [...consent.cookies].map(([k, v]) => k + '=' + v).join('; ') } });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.headers.get('content-security-policy'), plainCsp);
});
