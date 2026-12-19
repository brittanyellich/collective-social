import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import worker from '../src/worker.mjs';
import { instructionsFor, serverInstructions } from '../src/agent-docs.mjs';

const base = 'https://collective.test';
const issuer = 'https://auth.collective.test';
const allScopes = ['collective:mcp', 'collective:groups:join', 'collective:groups:read', 'collective:club:read',
  'collective:club:discussion:read', 'collective:club:discussion:write', 'collective:club:suggestions:read', 'collective:club:suggestions:write'];
const env = { MCP_ORIGIN: base, MCP_ISSUER: issuer, MCP_CLUB_READ: 'true', MCP_DISCUSSION: 'true', MCP_SUGGESTIONS: 'true',
  BROWSER_ORIGIN: base, GROUPS_ORIGIN: 'https://groups-issuer.test', GROUPS_SERVICE_KEY: 'fixture',
  GROUPS: { async fetch(_url, { headers }) {
    if (headers.get('authorization') !== 'Bearer fixture') return new Response(null, { status: 401 });
    return Response.json({ id: 'did:plc:fixture', mcpTools: ['collective_discover_groups'] });
  } } };
const fetch = (url, init) => worker.fetch(new Request(url, init), env);

test('llms.txt names the MCP URL, DCR endpoint, metadata and all 8 scopes as required or optional', async () => {
  const response = await fetch(base + '/llms.txt');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /^text\/plain/);
  const body = await response.text();
  assert.match(body, /MCP server \(Streamable HTTP\): https:\/\/collective\.test\/mcp\n/);
  assert.match(body, /POST https:\/\/auth\.collective\.test\/reg\./);
  assert.match(body, /https:\/\/collective\.test\/\.well-known\/oauth-protected-resource\/mcp and https:\/\/collective\.test\/\.well-known\/oauth-protected-resource\n/);
  const scopes = [...body.matchAll(/^- `([^`]+)` \((required|optional)\):/gm)].map(([, name, kind]) => [name, kind]);
  assert.deepEqual(scopes, allScopes.map(name => [name, name === 'collective:mcp' ? 'required' : 'optional']));
  assert.ok(body.includes(serverInstructions));
  assert.match(body, /1 hour.*30 days unused and 90 days/);
  assert.equal((await fetch('https://other.test/llms.txt')).status, 404);
  assert.equal((await worker.fetch(new Request(base + '/llms.txt'), { COLLECTIVE_DEMO: 'true' })).status, 404);
  const pathIssuer = await (await worker.fetch(new Request(base + '/llms.txt'), { ...env, MCP_ISSUER: 'https://auth.collective.test/oauth', MCP_REHEARSAL: 'true' })).text();
  assert.match(pathIssuer, /POST https:\/\/auth\.collective\.test\/oauth\/reg\./);
  assert.match(pathIssuer, /^- `collective:rehearsal:item` \(optional\):/m);
});

test('protected-resource metadata is served at the root alias and the /mcp path, identically', async () => {
  const path = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json();
  const root = await (await fetch(base + '/.well-known/oauth-protected-resource')).json();
  assert.deepEqual(root, path);
  assert.equal(path.resource, base + '/mcp');
  assert.deepEqual(path.scopes_supported, allScopes);
  assert.equal((await fetch(base + '/.well-known/oauth-protected-resource/other')).status, 404);
});

test('MCP 401 keeps the WWW-Authenticate challenge and adds a JSON body pointing at both metadata URLs', async () => {
  for (const url of [base + '/mcp', base + '/mcp?codemode=false&secret=echo']) {
    const response = await fetch(url, { method: 'POST', headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }) });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('www-authenticate'),
      `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp", scope="${allScopes.join(' ')}"`);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-type'), 'application/json');
    const text = await response.text();
    assert.doesNotMatch(text, /wrong-token|secret|echo|codemode/);
    const body = JSON.parse(text);
    assert.equal(body.resource_metadata, base + '/.well-known/oauth-protected-resource/mcp');
    assert.equal(body.resource_metadata_root, base + '/.well-known/oauth-protected-resource');
    assert.match(body.message, /^Authorization required\./);
  }
});

test('MCP initialize returns the agent instructions, with client-added query parameters ignored', async (t) => {
  assert.equal(serverInstructions, 'Call collective_groups first; read collective_discussion before posting; reuse requestId on retry, never re-post.');
  const client = new Client({ name: 'agent-docs-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp?codemode=false', base), {
    fetch, requestInit: { headers: { authorization: 'Bearer fixture' } } }));
  // The fixture grant exposes only collective_discover_groups.
  assert.equal(client.getInstructions(), instructionsFor(['collective_discover_groups']));
  assert.match(client.getInstructions(), /^Call collective_groups first; .* reconnect and approve collective:groups:read/);
  assert.equal(instructionsFor(['collective_groups', 'collective_discussion']), serverInstructions);
  assert.ok((await client.listTools()).tools.some(({ name }) => name === 'collective_discover_groups'));
});

test('the signed-out homepage shows the For agents block with escaped facts', async (t) => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => new Response(null, { status: 401 });
  const response = await fetch(base + '/');
  assert.equal(response.status, 200);
  const page = await response.text();
  assert.match(page, /Sign in to Collective/);
  const block = page.slice(page.indexOf('<section class="for-agents"'), page.indexOf('</section>', page.indexOf('<section class="for-agents"')));
  assert.match(block, /<h2 id="for-agents-title">For agents<\/h2>/);
  assert.match(block, /<code>https:\/\/collective\.test\/mcp<\/code>/);
  assert.match(block, /<code>https:\/\/auth\.collective\.test\/reg<\/code>/);
  assert.equal([...block.matchAll(/<li><code>collective:[^<]+<\/code> <em>(required|optional)<\/em>/g)].length, 8);
  assert.match(block, /<code>collective:mcp<\/code> <em>required<\/em>/);
  assert.match(block, /Access tokens last 1 hour/);
  assert.match(block, /<a href="\/llms.txt">/);
  assert.doesNotMatch(block, /<script/);
});
