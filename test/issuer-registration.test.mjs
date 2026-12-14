import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { registrationMetadata, screenRegistration } from '../src/issuer-registration.mjs';
import { createPilotIssuer } from '../src/pilot-issuer.mjs';

test('registration accepts public PKCE clients with approved or loopback redirects', () => {
  assert.deepEqual(registrationMetadata({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude\u0000' }), {
    redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], application_type: 'web', token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], client_name: 'Claude',
  });
  const local = registrationMetadata({ redirect_uris: ['http://127.0.0.1:53682/callback'], grant_types: ['authorization_code'],
    scope: 'openid', jwks_uri: 'https://evil.test/jwks', logo_uri: 'https://evil.test/logo' });
  assert.equal(local.application_type, 'native');
  assert.deepEqual(Object.keys(local).sort(), ['application_type', 'grant_types', 'redirect_uris', 'response_types', 'token_endpoint_auth_method']);
  assert.equal(registrationMetadata({ redirect_uris: ['http://localhost:3118/oauth/callback'] }).application_type, 'native');
});

test('registration rejects unapproved hosts, secrets and other flows', () => {
  for (const body of [
    { redirect_uris: ['https://evil.test/callback'] },
    { redirect_uris: ['https://claude.ai.evil.test/callback'] },
    { redirect_uris: ['https://claude.ai:8443/callback'] },
    { redirect_uris: ['http://claude.ai/callback'] },
    { redirect_uris: ['http://192.168.1.2/callback'] },
    { redirect_uris: ['https://user@claude.ai/callback'] },
    { redirect_uris: ['https://claude.ai/callback#x'] },
    { redirect_uris: ['com.example.app:/callback'] },
    { redirect_uris: [] },
    { redirect_uris: Array(6).fill('http://127.0.0.1/callback') },
    { redirect_uris: ['https://claude.ai/callback'], token_endpoint_auth_method: 'client_secret_basic' },
    { redirect_uris: ['https://claude.ai/callback'], grant_types: ['implicit'] },
    { redirect_uris: ['https://claude.ai/callback'], grant_types: ['refresh_token'] },
    { redirect_uris: ['https://claude.ai/callback'], response_types: ['code id_token'] },
    null, [],
  ]) assert.throws(() => registrationMetadata(body), undefined, JSON.stringify(body));
  assert.throws(() => registrationMetadata({ redirect_uris: ['https://claude.ai/cb'] }, { httpsHosts: ['example.org'] }));
});

test('issuer registers screened clients and serves RFC 8414 metadata', async t => {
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

  const disabled = await createPilotIssuer(config);
  assert.equal(disabled.registration, false);
  await disabled.close();

  await assert.rejects(createPilotIssuer({ ...config, registration: { enabled: true, httpsHosts: ['https://claude.ai'] } }));
  const issuer = await createPilotIssuer({ ...config, registration: { enabled: true } });
  const oidc = issuer.provider.callback();
  const server = createServer(async (req, res) => {
    if (req.url === '/.well-known/oauth-authorization-server') req.url = '/.well-known/openid-configuration';
    if (req.url === '/reg' && req.method === 'POST') {
      const rejected = await screenRegistration(req, issuer.registration);
      if (rejected) {
        res.writeHead(400, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(rejected));
      }
    }
    return oidc(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.close();
    await issuer.close();
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'issuer.test' };
  issuer.provider.proxy = true;

  const metadata = await (await fetch(base + '/.well-known/oauth-authorization-server', { headers })).json();
  assert.equal(metadata.issuer, 'https://issuer.test');
  assert.equal(metadata.registration_endpoint, 'https://issuer.test/reg');
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256']);

  const register = body => fetch(base + '/reg', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(body) });
  const created = await register({ redirect_uris: ['http://127.0.0.1:43210/callback'], client_name: 'Codex',
    token_endpoint_auth_method: 'none' });
  assert.equal(created.status, 201);
  const client = await created.json();
  assert.equal(client.token_endpoint_auth_method, 'none');
  assert.equal(client.client_secret, undefined);
  assert.equal(client.registration_access_token, undefined);
  assert.equal((await issuer.provider.Client.find(client.client_id)).clientName, 'Codex');

  const web = await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' });
  assert.equal(web.status, 201);

  const denied = await register({ redirect_uris: ['https://evil.test/callback'] });
  assert.equal(denied.status, 400);
  assert.equal((await denied.json()).error, 'invalid_redirect_uri');
  const secret = await register({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'client_secret_post' });
  assert.equal((await secret.json()).error, 'invalid_client_metadata');
});
