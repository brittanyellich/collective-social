import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { consentPage, registrationCapacity, registrationLimiter, registrationMetadata, screenRegistration } from '../src/issuer-registration.mjs';
import { createPilotIssuer, mcpScope } from '../src/pilot-issuer.mjs';

const muse = 'https://agent.meta.ai/api/hatch/oauth/callback';
const claude = 'https://claude.ai/api/mcp/auth_callback';
const chatgpt = 'https://chatgpt.com/connector_platform_oauth_redirect';
// GPT Actions callback (developers.openai.com/api/docs/actions/authentication).
// Used when the AS does not send RFC 9207 iss (developers.openai.com/plugins/build/auth).
const chatgptCallback = 'https://chatgpt.com/connector/oauth/cb_8f3kQ2xZr7LmN1vT4pYw';
const chatgptLegacy = 'https://chatgpt.com/aip/g-0123456789abcdef/oauth/callback';

test('registration accepts public PKCE clients with public HTTPS or loopback redirects', () => {
  assert.deepEqual(registrationMetadata({ redirect_uris: [claude], client_name: 'Claude\u0000' }), {
    redirect_uris: [claude], application_type: 'web', token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_name: 'Claude',
  });
  for (const uri of [muse, chatgpt, 'https://mcp.example.org/oauth/callback?x=1']) {
    assert.deepEqual(registrationMetadata({ redirect_uris: [uri] }).redirect_uris, [uri]);
  }
  assert.throws(() => registrationMetadata({ redirect_uris: [muse], grant_types: ['authorization_code'] }), /refresh_token/);
  const local = registrationMetadata({ redirect_uris: ['http://127.0.0.1:53682/callback'], grant_types: ['refresh_token', 'authorization_code'],
    scope: 'openid', jwks_uri: 'https://evil.test/jwks', logo_uri: 'https://evil.test/logo', sector_identifier_uri: 'https://evil.test/s',
    request_uris: ['https://evil.test/r'], client_uri: 'https://evil.test', policy_uri: 'https://evil.test/p' });
  assert.equal(local.application_type, 'native');
  assert.deepEqual(Object.keys(local).sort(), ['application_type', 'grant_types', 'redirect_uris', 'response_types', 'token_endpoint_auth_method']);
  assert.equal(registrationMetadata({ redirect_uris: ['http://[::1]:8080/cb'] }).application_type, 'native');
  assert.equal(registrationMetadata({ redirect_uris: ['http://localhost:3118/oauth/callback'] }).application_type, 'native');
});

test('registration rejects unsafe redirects, secrets and other flows', () => {
  for (const body of [
    { redirect_uris: ['http://example.org/callback'] },
    { redirect_uris: ['http://192.168.1.2/callback'] },
    { redirect_uris: ['https://user@example.org/callback'] },
    { redirect_uris: ['https://user:pw@example.org/callback'] },
    { redirect_uris: ['https://example.org/callback#x'] },
    { redirect_uris: ['https://example.org/callback#'] },
    { redirect_uris: ['https://*.example.org/callback'] },
    { redirect_uris: ['https://example.org/*'] },
    { redirect_uris: ['https://EXAMPLE.org/callback'] },
    { redirect_uris: ['https://example.org./callback'] },
    { redirect_uris: ['https://example.org'] },
    { redirect_uris: ['https://example.org:8443/callback'] },
    { redirect_uris: ['https://example.org:443/callback'] },
    { redirect_uris: ['https://exa%6dple.org/callback'] },
    { redirect_uris: ['https:\\\\example.org\\callback'] },
    { redirect_uris: ['https://example.org/a/../callback'] },
    { redirect_uris: [' https://example.org/callback'] },
    { redirect_uris: ['https://xn--80ak6aa92e.com/callback'] },
    { redirect_uris: ['https://аpple.com/callback'] },
    { redirect_uris: ['https://localhost/callback'] },
    { redirect_uris: ['https://1.2.3.4/callback'] },
    { redirect_uris: ['https://2130706433/callback'] },
    { redirect_uris: ['https://0x7f.0.0.1/callback'] },
    { redirect_uris: ['https://[::1]/callback'] },
    { redirect_uris: ['http://127.1/callback'] },
    { redirect_uris: ['http://2130706433/callback'] },
    { redirect_uris: ['https://issuer.test/callback'] },
    { redirect_uris: ['https://evil.issuer.test/callback'] },
    { redirect_uris: ['com.example.app:/callback'] },
    { redirect_uris: ['javascript:alert(1)'] },
    { redirect_uris: ['https://example.org/' + 'a'.repeat(512)] },
    { redirect_uris: [] },
    { redirect_uris: 'https://example.org/callback' },
    { redirect_uris: Array(6).fill('http://127.0.0.1/callback') },
    { redirect_uris: [claude], token_endpoint_auth_method: 'client_secret_basic' },
    { redirect_uris: [claude], grant_types: ['implicit'] },
    { redirect_uris: [claude], grant_types: ['refresh_token'] },
    { redirect_uris: [claude], response_types: ['code id_token'] },
    null, [],
  ]) assert.throws(() => registrationMetadata(body, { reservedHosts: ['issuer.test'] }), undefined, JSON.stringify(body));
});

test('allowlist policy keeps redirects to approved hosts for rollback', () => {
  for (const uri of [claude, chatgpt, muse]) assert.ok(registrationMetadata({ redirect_uris: [uri] }, { policy: 'allowlist' }));
  assert.ok(registrationMetadata({ redirect_uris: ['http://127.0.0.1/cb'] }, { policy: 'allowlist' }));
  assert.throws(() => registrationMetadata({ redirect_uris: ['https://evil.test/callback'] }, { policy: 'allowlist' }));
  assert.throws(() => registrationMetadata({ redirect_uris: ['https://claude.ai.evil.test/cb'] }, { policy: 'allowlist' }));
  assert.throws(() => registrationMetadata({ redirect_uris: [claude] }, { policy: 'allowlist', httpsHosts: ['example.org'] }));
});

test('registration limiter caps each address and the whole issuer per window', () => {
  let clock = 0;
  const allow = registrationLimiter({ perAddress: 2, total: 3, windowMs: 1000, now: () => clock });
  assert.deepEqual([allow('a'), allow('a'), allow('a'), allow('b'), allow('c')], [true, true, false, true, false]);
  clock = 1000;
  assert.equal(allow('a'), true);
});

test('registration capacity counts parallel reservations before storage catches up', async () => {
  let reads = 0;
  const reserve = registrationCapacity({ count: async () => { reads += 1; return 1; }, max: 4 });
  assert.deepEqual(await Promise.all(Array.from({ length: 6 }, reserve)), [true, true, true, false, false, false]);
  assert.equal(reads, 1);
  let fail = true;
  const flaky = registrationCapacity({ count: async () => { if (fail) throw new Error('down'); return 0; }, max: 1 });
  await assert.rejects(flaky());
  fail = false;
  assert.equal(await flaky(), true);
});

test('consent labels dynamically registered clients as unverified and shows the redirect host', () => {
  const statics = new Set(['static-client']);
  const page = consentPage({ client: { clientId: 'dyn', clientName: '<b>Claude</b>' }, redirectUri: 'https://evil.example/cb',
    staticClients: statics, permissions: [{ text: 'See the list of public groups' }] });
  assert.match(page, /Unverified app/);
  assert.match(page, /&#60;b&#62;Claude&#60;\/b&#62;/);
  assert.match(page, /<p class="issuer-host">evil\.example<\/p>/);
  assert.doesNotMatch(page, /<b>Claude/);
  assert.match(consentPage({ client: { clientId: 'dyn' }, redirectUri: 'http://127.0.0.1:5000/cb', staticClients: statics, permissions: [] }),
    /<p class="issuer-host">127\.0\.0\.1:5000<\/p><p class="issuer-note">An app on this device\.<\/p>/);
  assert.doesNotMatch(consentPage({ client: { clientId: 'static-client', clientName: 'Known' }, redirectUri: claude,
    staticClients: statics, permissions: [] }), /Unverified/);
});

async function startIssuer(t, registration, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'collective-registration-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', clientCallback: 'http://127.0.0.1:55172/callback',
    filename: join(directory, 'issuer.sqlite'),
    listings: { 'did:plc:group': { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  if (!registration) return config;
  const issuer = await createPilotIssuer({ ...config, ...overrides, registration });
  const oidc = issuer.provider.callback();
  // Stands in for the signed-in person: the real interaction pages are covered elsewhere.
  const server = createServer(async (req, res) => {
    if (req.url === '/.well-known/oauth-authorization-server') req.url = '/.well-known/openid-configuration';
    if (req.url.startsWith('/interaction/')) {
      const details = await issuer.provider.interactionDetails(req, res);
      if (details.prompt.name === 'login') {
        return issuer.provider.interactionFinished(req, res, { login: { accountId: 'did:plc:alice' } }, { mergeWithLastSubmission: false });
      }
      const grant = new issuer.provider.Grant({ accountId: 'did:plc:alice', clientId: details.params.client_id });
      grant.addResourceScope(issuer.resource.href, mcpScope);
      grant.addOIDCScope('offline_access');
      return issuer.provider.interactionFinished(req, res, { consent: { grantId: await grant.save() } }, { mergeWithLastSubmission: true });
    }
    if (req.url === '/reg' && req.method === 'POST') {
      const rejected = await screenRegistration(req, issuer.registration);
      if (rejected) {
        const { status, ...body } = rejected;
        res.writeHead(status, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(body));
      }
    }
    return oidc(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.close();
    await issuer.close();
  });
  issuer.provider.proxy = true;
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'issuer.test' };
  const register = body => fetch(base + '/reg', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body) });

  // Follows issuer redirects with cookies; stops at the client's redirect_uri.
  async function authorize(params) {
    const cookies = new Map();
    let location = 'https://issuer.test/auth?' + new URLSearchParams(params);
    for (let hop = 0; hop < 10; hop += 1) {
      const url = new URL(location);
      if (url.origin !== 'https://issuer.test') return { location: url };
      const response = await fetch(base + url.pathname + url.search, { redirect: 'manual',
        headers: { ...headers, cookie: [...cookies].map(([k, v]) => k + '=' + v).join('; ') } });
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const at = pair.indexOf('=');
        cookies.set(pair.slice(0, at), pair.slice(at + 1));
      }
      if (response.status < 300 || response.status >= 400) return { status: response.status, body: await response.text() };
      location = new URL(response.headers.get('location'), 'https://issuer.test').href;
    }
    throw new Error('Too many redirects');
  }
  const token = body => fetch(base + '/token', { method: 'POST',
    headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  return { issuer, base, headers, register, authorize, token };
}

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
};

test('issuer stays closed to registration unless enabled and rejects bad config', async t => {
  const config = await startIssuer(t);
  const disabled = await createPilotIssuer(config);
  assert.equal(disabled.registration, false);
  await disabled.close();
  for (const registration of [{ enabled: true, httpsHosts: ['https://claude.ai'] }, { enabled: true, policy: 'wide' },
    { enabled: true, maxClients: 0 }, { enabled: true, perAddress: 1.5 }]) {
    await assert.rejects(createPilotIssuer({ ...config, registration }), undefined, JSON.stringify(registration));
  }
});

test('open registration connects Muse, Claude, ChatGPT and loopback clients end to end', async t => {
  const { base, headers, register, authorize, token, issuer } = await startIssuer(t, { enabled: true });
  const metadata = await (await fetch(base + '/.well-known/oauth-authorization-server', { headers })).json();
  assert.equal(metadata.registration_endpoint, 'https://issuer.test/reg');
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);
  assert.equal(metadata.request_uri_parameter_supported, false);
  assert.equal(metadata.authorization_response_iss_parameter_supported, true);

  for (const [name, redirect, authRedirect = redirect] of [['Muse', muse], ['Claude', claude], ['ChatGPT', chatgpt], ['ChatGPT callback id', chatgptCallback], ['ChatGPT GPT action', chatgptLegacy],
    ['ChatGPT plugin', 'https://chat.openai.com/aip/plugin-0123/oauth/callback'],
    ['Codex', 'http://127.0.0.1:43210/callback', 'http://127.0.0.1:51234/callback'], ['IPv6 CLI', 'http://[::1]/cb', 'http://[::1]:6000/cb']]) {
    const created = await register({ redirect_uris: [redirect], client_name: name, logo_uri: 'https://evil.test/logo',
      jwks_uri: 'https://evil.test/jwks', sector_identifier_uri: 'https://evil.test/s' });
    assert.equal(created.status, 201, name);
    const client = await created.json();
    assert.equal(client.client_secret, undefined);
    assert.equal(client.registration_access_token, undefined);
    assert.equal(client.logo_uri, undefined);
    assert.equal(client.jwks_uri, undefined);
    assert.equal(client.sector_identifier_uri, undefined);
    assert.equal((await issuer.provider.Client.find(client.client_id)).clientName, name);

    const { verifier, challenge } = pkce();
    const result = await authorize({ client_id: client.client_id, response_type: 'code', redirect_uri: authRedirect, scope: mcpScope,
      state: 'xyz', code_challenge: challenge, code_challenge_method: 'S256' });
    assert.equal(result.location?.origin + result.location?.pathname, new URL(authRedirect).origin + new URL(authRedirect).pathname, name);
    assert.equal(result.location.searchParams.get('state'), 'xyz');
    assert.equal(result.location.searchParams.get('iss'), 'https://issuer.test');
    const code = result.location.searchParams.get('code');
    assert.ok(code, name);
    const exchanged = await token({ grant_type: 'authorization_code', code, redirect_uri: authRedirect, client_id: client.client_id,
      code_verifier: verifier });
    assert.equal(exchanged.status, 200, name);
    const tokens = await exchanged.json();
    assert.ok(tokens.access_token, name);
    assert.equal(tokens.scope, mcpScope);
  }
});

test('open registration rejects unsafe redirects and mismatched or downgraded flows', async t => {
  const { register, authorize, token } = await startIssuer(t, { enabled: true });
  for (const uri of ['http://example.org/callback', 'https://example.org/callback#frag', 'https://user@example.org/callback',
    'https://*.example.org/callback', 'https://1.2.3.4/callback', 'https://issuer.test/callback']) {
    const denied = await register({ redirect_uris: [uri] });
    assert.equal(denied.status, 400, uri);
    assert.equal((await denied.json()).error, 'invalid_redirect_uri', uri);
  }
  const secret = await register({ redirect_uris: [claude], token_endpoint_auth_method: 'client_secret_post' });
  assert.equal((await secret.json()).error, 'invalid_client_metadata');

  const client = await (await register({ redirect_uris: [claude] })).json();
  const { verifier, challenge } = pkce();
  const params = { client_id: client.client_id, response_type: 'code', redirect_uri: claude, scope: mcpScope, state: 's',
    code_challenge: challenge, code_challenge_method: 'S256' };

  for (const redirect_uri of [claude + '/', claude + '?x=1', 'https://claude.ai/api/mcp/other', 'https://evil.test/api/mcp/auth_callback',
    'https://claude.ai:8443/api/mcp/auth_callback']) {
    const mismatch = await authorize({ ...params, redirect_uri });
    assert.equal(mismatch.location, undefined, redirect_uri);
    assert.equal(mismatch.status, 400, redirect_uri);
  }
  const web = await authorize({ ...params });
  assert.ok(web.location.searchParams.get('code'));

  const { code_challenge: _c, code_challenge_method: _m, ...noPkce } = params;
  const missing = await authorize(noPkce);
  assert.equal(missing.location.searchParams.get('error'), 'invalid_request');
  assert.equal(missing.location.searchParams.get('code'), null);
  const plain = await authorize({ ...params, code_challenge: verifier, code_challenge_method: 'plain' });
  assert.equal(plain.location.searchParams.get('error'), 'invalid_request');
  assert.equal(plain.location.searchParams.get('code'), null);

  const fresh = async () => (await authorize(params)).location.searchParams.get('code');
  for (const body of [
    { redirect_uri: 'https://claude.ai/api/mcp/other', code_verifier: verifier },
    { redirect_uri: claude, code_verifier: pkce().verifier },
    { redirect_uri: claude },
  ]) {
    const failed = await token({ grant_type: 'authorization_code', code: await fresh(), client_id: client.client_id, ...body });
    assert.equal(failed.status, 400, JSON.stringify(body));
    assert.equal((await failed.json()).error, 'invalid_grant', JSON.stringify(body));
  }
  const other = await (await register({ redirect_uris: [claude] })).json();
  const stolen = await token({ grant_type: 'authorization_code', code: await fresh(), client_id: other.client_id, redirect_uri: claude,
    code_verifier: verifier });
  assert.equal(stolen.status, 400);

  const web2 = await (await register({ redirect_uris: [chatgpt] })).json();
  const port = await authorize({ ...params, client_id: web2.client_id, redirect_uri: 'https://chatgpt.com:444/connector_platform_oauth_redirect' });
  assert.equal(port.location, undefined);
});

test('registration rate and storage caps return retryable errors', async t => {
  const limited = await startIssuer(t, { enabled: true, perAddress: 2 });
  assert.equal((await limited.register({ redirect_uris: [claude] })).status, 201);
  assert.equal((await limited.register({ redirect_uris: [claude] })).status, 201);
  const throttled = await limited.register({ redirect_uris: [claude] });
  assert.equal(throttled.status, 429);
  assert.equal((await throttled.json()).error, 'temporarily_unavailable');

  const full = await startIssuer(t, { enabled: true, maxClients: 1 });
  assert.equal((await full.register({ redirect_uris: [claude] })).status, 201);
  const capped = await full.register({ redirect_uris: [claude] });
  assert.equal(capped.status, 503);
  assert.equal((await capped.json()).error, 'temporarily_unavailable');
});

test('parallel registrations create exactly the capped number of clients', async t => {
  const capped = await startIssuer(t, { enabled: true, maxClients: 3, perAddress: 100 });
  const statuses = (await Promise.all(Array.from({ length: 10 }, (_, i) =>
    capped.register({ redirect_uris: [claude], client_name: 'c' + i })))).map(response => response.status);
  assert.equal(statuses.filter(status => status === 201).length, 3);
  assert.equal(statuses.filter(status => status === 201 || status === 503 || status === 429).length, 10);
  assert.equal((await capped.register({ redirect_uris: [claude] })).status, 503);

  const limited = await startIssuer(t, { enabled: true, perAddress: 2 });
  const limitedStatuses = (await Promise.all(Array.from({ length: 10 }, () => limited.register({ redirect_uris: [claude] }))))
    .map(response => response.status);
  assert.equal(limitedStatuses.filter(status => status === 201).length, 2);
  assert.equal(limitedStatuses.filter(status => status === 429).length, 8);
});

test('behind the trusted proxy only the ingress client address header keys the per-address limit', async t => {
  const proxied = await startIssuer(t, { enabled: true, perAddress: 1 }, { trustProxy: true });
  const as = (headers) => fetch(proxied.base + '/reg', { method: 'POST',
    headers: { ...proxied.headers, 'content-type': 'application/json', ...headers }, body: JSON.stringify({ redirect_uris: [claude] }) });
  assert.equal((await as({ 'x-collective-client-ip': '203.0.113.1' })).status, 201);
  assert.equal((await as({ 'x-collective-client-ip': '203.0.113.1', 'cf-connecting-ip': '1.1.1.1', 'x-forwarded-for': '2.2.2.2' })).status, 429);
  assert.equal((await as({ 'x-collective-client-ip': '203.0.113.2' })).status, 201);
  assert.equal((await as({ 'cf-connecting-ip': '1.1.1.1' })).status, 201);
  assert.equal((await as({ 'cf-connecting-ip': '3.3.3.3' })).status, 429);
});

test('allowlist policy rollback stops new arbitrary HTTPS registrations', async t => {
  const { register } = await startIssuer(t, { enabled: true, policy: 'allowlist' });
  assert.equal((await register({ redirect_uris: [muse] })).status, 201);
  assert.equal((await register({ redirect_uris: ['https://example.org/callback'] })).status, 400);
});
