import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { rehearsalItemScope } from '../src/mcp-directory-binding.mjs';

const config = JSON.parse(await readFile(process.env.COLLECTIVE_ISSUER_CONFIG, 'utf8'));
const issuer = new URL(config.issuer);
const resource = new URL(config.resource);
const clientConfig = config.clients.find(client => client.token_endpoint_auth_method === 'none'
  && client.redirect_uris?.some(uri => /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(uri)));
const redirect = clientConfig?.redirect_uris.find(uri => /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(uri));
if (!redirect || issuer.protocol !== 'https:' || resource.protocol !== 'https:' || !config.clubSpace?.group) {
  throw new Error('Expected a configured HTTPS rehearsal and a loopback public OAuth client');
}
const local = new URL(redirect);
const clientId = clientConfig.client_id;
const pending = new Map();
const scope = 'collective:mcp ' + rehearsalItemScope;
const args = { group: config.clubSpace.group, list: 'space-rehearsal', retryId: 'collective-rehearsal-1',
  source: { kind: 'link', url: 'https://example.org/', title: 'Collective rehearsal item' } };

function issuerPost(path, fields) {
  return fetch(new URL(path, issuer), { method: 'POST',
    body: new URLSearchParams({ client_id: clientId, ...fields }), redirect: 'error', signal: AbortSignal.timeout(12_000) });
}

async function exercise(code, verifier) {
  const response = await issuerPost('/token', { grant_type: 'authorization_code', code,
    redirect_uri: redirect, resource: resource.href, code_verifier: verifier });
  if (!response.ok) throw new Error('Collective OAuth token exchange failed');
  const { access_token: token } = await response.json();
  if (!token) throw new Error('Collective OAuth token is unavailable');
  const authorization = 'Bearer ' + token;
  const client = new Client({ name: 'collective-rehearsal', version: '1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(resource, { requestInit: { headers: { authorization } } }));
    const names = new Set((await client.listTools()).tools.map(tool => tool.name));
    if (!names.has('collective_add_list_item')) throw new Error('MCP write tool unavailable. Approve the temporary Grain item grant first.');
    const call = (name, arguments_) => client.callTool({ name, arguments: arguments_ });
    const before = await call('collective_group_list', { group: args.group, list: args.list });
    if (before.isError || !Array.isArray(before.structuredContent?.entries)) {
      throw new Error('MCP could not read the private rehearsal list before writing.');
    }
    const first = await call('collective_add_list_item', args);
    if (first.isError || !first.structuredContent?.uri) {
      const detail = first.content?.find(part => part.type === 'text')?.text;
      const safe = ['Group unavailable', 'List unavailable', 'Access denied', 'Request unavailable',
        'Group service request unavailable', 'Private club Space unavailable', 'List contribution is not allowed',
        'Group Host rejected rehearsal write'].includes(detail) ? ' (' + detail + ')' : '';
      throw new Error('The host did not confirm the item write' + safe);
    }
    const repeat = await call('collective_add_list_item', args);
    if (repeat.isError || repeat.structuredContent?.uri !== first.structuredContent.uri) throw new Error('The retry did not return the same record');
    const list = await call('collective_group_list', { group: args.group, list: args.list });
    if (list.isError || list.structuredContent?.entries.filter(entry => entry.uri === first.structuredContent.uri).length !== 1) {
      throw new Error('The test item was not found exactly once in MCP readback');
    }
    const denied = await call('collective_add_list_item', { ...args, list: 'outside-rehearsal' });
    if (!denied.isError) throw new Error('The out-of-scope request was not denied');
  } finally {
    try {
      const revoked = await issuerPost('/token/revocation', { token, token_type_hint: 'access_token' });
      if (!revoked.ok) throw new Error('Test MCP token revocation failed');
      const denied = await fetch(resource, { headers: { authorization }, signal: AbortSignal.timeout(5000) });
      if (denied.status !== 401) throw new Error('The test MCP token was still usable after revocation');
    } finally {
      await client.close();
    }
  }
}

createServer(async (request, response) => {
  const send = (status, body, type = 'text/plain') => response.writeHead(status, {
    'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': type === 'text/html' ? 'same-origin' : 'no-referrer',
    'content-security-policy': "default-src 'none'; form-action 'self' https:; frame-ancestors none",
  }).end(body);
  if (request.headers.host !== local.host) return send(404, 'Not found');
  const url = new URL(request.url, local);
  if (request.method === 'GET' && url.pathname === '/start') {
    return send(200, '<!doctype html><title>Collective rehearsal</title><h1>Collective MCP rehearsal</h1><p>Write the single example.org item, retry it, verify readback and revoke this test MCP token.</p><form method="post"><button>Authorize the test</button></form>', 'text/html');
  }
  if (request.method === 'POST' && url.pathname === '/start' && request.headers.origin === local.origin) {
    for (const [key, value] of pending) if (value.until <= Date.now()) pending.delete(key);
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');
    pending.set(state, { verifier, until: Date.now() + 600_000 });
    const authorize = new URL('/auth', issuer);
    authorize.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: 'code',
      state, resource: resource.href, scope, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url') });
    return response.writeHead(303, { location: authorize.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' }).end();
  }
  if (request.method !== 'GET' || url.pathname !== local.pathname) return send(404, 'Not found');
  const state = url.searchParams.get('state');
  const attempt = pending.get(state);
  pending.delete(state);
  const code = url.searchParams.get('code');
  if (!attempt || attempt.until <= Date.now() || url.searchParams.get('iss') !== issuer.origin || !code) {
    return send(400, 'Consent did not complete. Start a fresh rehearsal.');
  }
  try {
    await exercise(code, attempt.verifier);
    return send(200, 'MCP added one item. The retry returned the same record, readback found one copy, the out-of-scope call was denied, and the test token was revoked.');
  } catch (error) {
    const message = /^(Collective OAuth|MCP write tool unavailable|MCP could not read|The host did not|The retry did not|The test item|The out-of-scope|Test MCP token|The test MCP token)/.test(error.message)
      ? error.message : 'The MCP rehearsal did not finish.';
    return send(502, message);
  }
}).listen(Number(local.port), local.hostname, () => console.info('Rehearsal ready at ' + local.origin + '/start'));
