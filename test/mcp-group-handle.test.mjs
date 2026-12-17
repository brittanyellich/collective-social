import test from 'node:test';
import assert from 'node:assert/strict';
import { mcp, resolveGroupInput } from '../src/mcp.mjs';
import { mcpDirectoryBinding } from '../src/mcp-directory-binding.mjs';
import { groupDirectory } from '../src/group-directory.mjs';
import { RequestError } from '../src/state.mjs';

const did = 'did:plc:overcommittedgroup000000';
const handle = 'overcommitted.example';
const host = { origin: 'https://grain.test', audience: 'did:web:grain.test' };

// A real group directory and MCP binding; only the network edges are fakes.
function stack({ identity = async h => ({ did, handle: h }), meta = { handle, displayName: 'Overcommitted', joinPolicy: 'open' }, declared = true, delay = 0 } = {}) {
  const counts = { identity: 0, declaration: 0, meta: 0 };
  const fetch = async url => {
    counts.declaration += 1;
    await new Promise(r => setTimeout(r, delay));
    const repo = new URL(url).searchParams.get('repo');
    if (!declared || repo !== did) return new Response(null, { status: 404 });
    return Response.json({ uri: `at://${did}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });
  };
  const directory = groupDirectory({ listings: new Map([[did, host]]), fetch, enumerate: false, credential: async () => 'unused',
    readPublicMeta: async () => { counts.meta += 1; await new Promise(r => setTimeout(r, delay)); return meta; } });
  const binding = mcpDirectoryBinding({ directory, authenticate: async () => ({ subjectType: 'person', actor: 'did:plc:maya', scopes: ['collective:mcp'] }),
    resolveGroupHandle: async h => { counts.identity += 1; await new Promise(r => setTimeout(r, delay)); const info = await identity(h); if (info.handle !== h) throw new RequestError(409, 'mismatch'); return info.did; } });
  const seen = [];
  const writes = [];
  const service = {
    seen, writes, counts,
    viewer: () => ({ id: 'did:plc:maya' }),
    async resolveGroup(h) {
      const response = await binding.fetch(new Request('https://groups.internal/collective', { method: 'POST',
        headers: { 'x-collective-channel': 'mcp', authorization: 'Bearer t' }, body: JSON.stringify({ operation: 'resolveGroup', args: [h] }) }));
      if (!response.ok) throw new RequestError(response.status, 'Group service request unavailable');
      return response.json();
    },
    async group(id) { seen.push(id); if (id !== did) throw new RequestError(403, 'Not a member'); return { id, name: 'Overcommitted' }; },
    async add(id, book) { writes.push([id, book]); if (id !== did) throw new RequestError(403, 'Not a member'); return { ok: true }; },
  };
  return service;
}

async function call(svc, name, args) {
  const response = await mcp(new Request('https://collective.test/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }), svc);
  return (await response.json()).result;
}
const read = (svc, group) => call(svc, 'collective_group', { group });
const text = result => result.content[0].text;

test('handle, @handle and DID give identical results; services see only the DID', async () => {
  const svc = stack();
  const byDid = await read(svc, did);
  assert.equal(byDid.isError, undefined);
  assert.deepEqual(await read(svc, handle), byDid);
  assert.deepEqual(await read(svc, '@Overcommitted.Example'), byDid);
  assert.deepEqual(svc.seen, [did, did, did]);
});

test('write tools receive the canonical DID', async () => {
  const svc = stack();
  assert.equal((await call(svc, 'collective_add_book', { group: handle, book: 'b1' })).isError, undefined);
  assert.deepEqual(svc.writes, [[did, 'b1']]);
});

test('a write is refused, not guessed, when the binding cannot be confirmed', async () => {
  for (const [options, message] of [
    [{ identity: async () => { throw new Error('dns down'); } }, 'Group handle resolver unavailable; try again'],
    [{ identity: async () => ({ did, handle: 'handle.invalid' }) }, 'Group handle does not match the verified group'],
    [{ meta: { handle: 'someone-else.example', joinPolicy: 'open' } }, 'Group handle does not match the verified group'],
    [{ declared: false }, 'Group handle not found'],
  ]) {
    const svc = stack(options);
    const result = await call(svc, 'collective_add_book', { group: handle, book: 'b1' });
    assert.equal(result.isError, true);
    assert.equal(text(result), message);
    assert.deepEqual(svc.writes, []);
  }
});

test('membership is still checked against the resolved DID', async () => {
  const other = 'did:plc:notmember0000000000000000';
  const svc = stack({ identity: async h => ({ did: other, handle: h }) });
  // The resolved DID is not a declared listed group, so nothing reaches the service.
  assert.equal(text(await read(svc, handle)), 'Group handle not found');
  assert.deepEqual(svc.seen, []);
  const member = stack();
  member.group = async id => { member.seen.push(id); throw new RequestError(403, 'Not a member'); };
  assert.equal(text(await read(member, handle)), 'Not a member');
  assert.deepEqual(member.seen, [did]);
});

test('invalid handles are rejected before resolution', async () => {
  const svc = stack();
  for (const bad of ['bad_handle.example', '-x.example', 'x.1example', '@', 'a..b']) {
    await assert.rejects(resolveGroupInput(svc, bad), /Invalid group handle/);
  }
  assert.equal(text(await read(svc, 'bad_handle.example')), 'Invalid group handle');
  assert.equal(svc.counts.identity, 0);
});

test('bare and @-prefixed 253-character handles pass the schema and resolve', async () => {
  const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(53)}.example`;
  assert.equal(long.length, 253);
  const svc = stack({ meta: { handle: long, joinPolicy: 'open' } });
  assert.equal((await read(svc, long)).isError, undefined);
  assert.equal((await read(svc, '@' + long)).isError, undefined);
  assert.equal((await read(svc, long + 'x')).isError, true);
  assert.deepEqual(svc.seen, [did, did]);
});

test('a missing resolver is a clear error', async () => {
  const svc = stack();
  delete svc.resolveGroup;
  assert.equal(text(await read(svc, handle)), 'Group handle resolver unavailable');
  const unwired = mcpDirectoryBinding({ directory: groupDirectory({ listings: new Map(), credential: async () => '' }),
    authenticate: async () => ({ subjectType: 'person', actor: 'did:plc:maya', scopes: ['collective:mcp'] }) });
  const response = await unwired.fetch(new Request('https://g/collective', { method: 'POST', headers: { 'x-collective-channel': 'mcp' },
    body: JSON.stringify({ operation: 'resolveGroup', args: [handle] }) }));
  assert.equal(response.status, 503);
});

test('demo keys and DIDs pass through without resolution', async () => {
  const svc = stack();
  assert.equal(await resolveGroupInput(svc, 'overcommitted'), 'overcommitted');
  assert.equal(await resolveGroupInput(svc, did), did);
  assert.equal(svc.counts.identity, 0);
});

test('added latency: one identity resolve plus one targeted declaration and meta read, cached after', async () => {
  const svc = stack({ delay: 20 });
  const start = performance.now();
  await read(svc, handle);
  const first = performance.now() - start;
  const again = performance.now();
  await read(svc, handle);
  const second = performance.now() - again;
  assert.deepEqual(svc.counts, { identity: 2, declaration: 1, meta: 1 });
  console.log(`simulated 20ms per hop: first ${first.toFixed(0)}ms, cached directory ${second.toFixed(0)}ms`);
  assert.ok(first < 200);
});
