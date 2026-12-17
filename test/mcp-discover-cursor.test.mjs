import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import worker from '../src/worker.mjs';
import { groupDirectory, maxDiscoveryCursor } from '../src/group-directory.mjs';
import { mcpDirectoryBinding } from '../src/mcp-directory-binding.mjs';

const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
const did = n => 'did:plc:g' + String(n).padStart(3, '0');
const tick = async (times = 20) => { for (let i = 0; i < times; i += 1) await new Promise(setImmediate); };

// Group Host fixture: listRepos pages by DID, readPublicMeta can be gated.
function fixture({ count = 0, gated = [], listFails = false, repoCursor, ...options } = {}) {
  const control = { listFails, failMeta: new Set() };
  const repos = Array.from({ length: count }, (_, i) => ({ did: did(i) }));
  const gates = new Map(gated.map(id => [id, Promise.withResolvers()]));
  let fire = () => {};
  const directory = groupDirectory({
    listings: new Map(), hosts: [host], ...options,
    wait: () => {
      const { promise, resolve } = Promise.withResolvers();
      fire = resolve;
      return { promise, cancel: () => {} };
    },
    readPublicMeta: async (_host, id) => {
      await gates.get(id)?.promise;
      if (control.failMeta.has(id)) throw new Error('transient');
      return { handle: id.slice(8) + '.test', displayName: id.slice(8), joinPolicy: 'open' };
    },
    fetch: async url => {
      if (url.pathname.endsWith('listRepos')) {
        if (control.listFails) return new Response('', { status: 503 });
        const after = url.searchParams.get('cursor');
        const limit = Number(url.searchParams.get('limit'));
        const start = after ? repos.findIndex(repo => repo.did === after) + 1 : 0;
        const page = repos.slice(start, start + limit);
        if (repoCursor && !after) return Response.json({ repos: page, cursor: repoCursor });
        if (repoCursor) return Response.json({ repos: [] });
        return Response.json({ repos: page, ...(start + limit < repos.length && { cursor: page.at(-1).did }) });
      }
      const repo = url.searchParams.get('repo');
      return Response.json({ uri: `at://${repo}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });
    },
  });
  return { directory, gates, control, deadline: () => fire() };
}

async function connect(t, directory) {
  const base = 'https://collective.test';
  const grant = { actor: 'did:plc:reader', subjectType: 'person', scopes: ['collective:mcp'] };
  const binding = mcpDirectoryBinding({ authenticate: header => header === 'Bearer fixture' ? grant : undefined, directory });
  const env = { MCP_ORIGIN: base, MCP_ISSUER: 'https://issuer.test',
    GROUPS: { fetch: (url, init) => binding.fetch(new Request(url, init)) } };
  const client = new Client({ name: 'discover-cursor-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
    requestInit: { headers: { authorization: 'Bearer fixture' } },
  }));
  return args => client.callTool({ name: 'collective_discover_groups', arguments: args });
}

test('replaying each returned MCP cursor walks every page once with no duplicates or gaps', async (t) => {
  const { directory } = fixture({ count: 23, pageSize: 5, maxPages: 1 });
  const discover = await connect(t, directory);
  const seen = [];
  let cursor;
  let pages = 0;
  do {
    const result = await discover(cursor ? { cursor } : {});
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const page = result.structuredContent;
    seen.push(...page.groups.map(group => group.id));
    cursor = page.cursor;
    if (cursor) assert.deepEqual([page.status, page.reasons], ['partial', ['page_limit']]);
    else assert.deepEqual([page.status, page.reasons], ['complete', undefined]);
    pages += 1;
  } while (cursor && pages < 20);
  assert.equal(pages, 5);
  assert.deepEqual(seen, Array.from({ length: 23 }, (_, i) => did(i)));
});

test('a cursor issued at the deadline is honest about it and resumes at the slow candidate', async (t) => {
  const { directory, gates, deadline } = fixture({ count: 4, gated: [did(2)], concurrency: 2 });
  const discover = await connect(t, directory);
  const pending = discover({});
  await tick(60);
  deadline();
  const first = (await pending).structuredContent;
  assert.equal(first.status, 'partial');
  assert.ok(first.reasons.includes('deadline'));
  assert.deepEqual(first.groups.map(group => group.id), [did(0), did(1)]);
  assert.ok(first.cursor);
  gates.get(did(2)).resolve();
  const second = (await discover({ cursor: first.cursor })).structuredContent;
  assert.deepEqual(second.groups.map(group => group.id), [did(2), did(3)]);
  assert.equal(second.status, 'complete');
  assert.equal(second.cursor, undefined);
});

test('the per-request verification cap is reported and resumes without loss', async (t) => {
  const { directory } = fixture({ count: 10, pageSize: 10, maxPages: 1, maxNew: 6 });
  const discover = await connect(t, directory);
  const first = (await discover({})).structuredContent;
  assert.deepEqual([first.status, first.reasons, first.groups.length], ['partial', ['cap'], 6]);
  const second = (await discover({ cursor: first.cursor })).structuredContent;
  assert.deepEqual(second.groups.map(group => group.id), Array.from({ length: 4 }, (_, i) => did(6 + i)));
  assert.equal(second.status, 'complete');
});

test('invalid or tampered cursors are rejected with a clear error, not restarted', async (t) => {
  const { directory } = fixture({ count: 12, pageSize: 5, maxPages: 1 });
  const discover = await connect(t, directory);
  const { cursor } = (await discover({})).structuredContent;
  const state = JSON.parse(Buffer.from(cursor, 'base64url').toString());
  const forge = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const bad = [
    'did:plc:g000',
    'not-base64-json',
    forge({ h: 0 }),
    forge({ ...state, v: 2 }),
    forge({ ...state, extra: 1 }),
    forge({ ...state, h: 7 }),
    forge({ ...state, s: -1 }),
    forge({ v: 1, s: 3 }),
    forge({ v: 1, p: 'not a did' }),
    forge({ v: 1, p: 'did:plc:unconfigured' }),
    cursor.slice(0, -2),
  ];
  for (const value of bad) {
    const result = await discover({ cursor: value });
    assert.equal(result.isError, true, value);
    assert.match(result.content[0].text, /Invalid discovery cursor/, value);
  }
});

test('an empty Group Host is complete; an unreachable one is partial upstream_error', async (t) => {
  const empty = (await (await connect(t, fixture({ count: 0 }).directory))({})).structuredContent;
  assert.deepEqual(empty, { groups: [], status: 'complete' });
  const down = fixture({ count: 5, listFails: true });
  const discover = await connect(t, down.directory);
  const failed = (await discover({})).structuredContent;
  assert.deepEqual([failed.groups, failed.status, failed.reasons, failed.incomplete], [[], 'partial', ['upstream_error'], true]);
  assert.ok(failed.cursor, 'a failed host page stays retryable');
  down.control.listFails = false;
  const retried = (await discover({ cursor: failed.cursor })).structuredContent;
  assert.deepEqual([retried.groups.length, retried.status], [5, 'complete']);
});

test('a transient lookup failure on the final candidate keeps a cursor at it until it recovers', async (t) => {
  const { directory, control } = fixture({ count: 3 });
  control.failMeta.add(did(2));
  const discover = await connect(t, directory);
  const first = (await discover({})).structuredContent;
  assert.deepEqual(first.groups.map(group => group.id), [did(0), did(1)]);
  assert.deepEqual([first.status, first.reasons], ['partial', ['upstream_error']]);
  assert.ok(first.cursor);
  const still = (await discover({ cursor: first.cursor })).structuredContent;
  assert.deepEqual([still.groups, still.status, still.cursor], [[], 'partial', first.cursor]);
  control.failMeta.clear();
  const second = (await discover({ cursor: first.cursor })).structuredContent;
  assert.deepEqual(second.groups.map(group => group.id), [did(2)]);
  assert.deepEqual([second.status, second.cursor], ['complete', undefined]);
});

test('a later verified candidate waits behind an earlier failed one and is emitted exactly once', async (t) => {
  const { directory, control } = fixture({ count: 4 });
  control.failMeta.add(did(1));
  const discover = await connect(t, directory);
  const first = (await discover({})).structuredContent;
  assert.deepEqual(first.groups.map(group => group.id), [did(0)]);
  assert.equal(first.status, 'partial');
  control.failMeta.clear();
  const second = (await discover({ cursor: first.cursor })).structuredContent;
  assert.deepEqual(second.groups.map(group => group.id), [did(1), did(2), did(3)]);
  assert.equal(second.status, 'complete');
});

test('many configured groups still produce a bounded cursor that walks them once', async (t) => {
  const listings = new Map(Array.from({ length: 400 }, (_, i) => [did(i), host]));
  const { directory } = fixture({ listings, enumerate: false, maxNew: 50 });
  const discover = await connect(t, directory);
  const seen = [];
  let cursor;
  do {
    const page = (await discover(cursor ? { cursor } : {})).structuredContent;
    seen.push(...page.groups.map(group => group.id));
    cursor = page.cursor;
    if (cursor) assert.ok(cursor.length <= maxDiscoveryCursor);
  } while (cursor);
  assert.deepEqual(seen, [...listings.keys()]);
});

test('an upstream cursor at the field bound round-trips; one over it is reported, never emitted', async (t) => {
  const at = fixture({ count: 2, repoCursor: 'x'.repeat(512), maxPages: 1 });
  const discover = await connect(t, at.directory);
  const first = (await discover({})).structuredContent;
  assert.ok(first.cursor && first.cursor.length <= maxDiscoveryCursor);
  const second = await discover({ cursor: first.cursor });
  assert.equal(second.isError, undefined);
  assert.equal(second.structuredContent.status, 'complete');
  const over = fixture({ count: 2, repoCursor: 'x'.repeat(513), maxPages: 1 });
  const result = (await (await connect(t, over.directory))({})).structuredContent;
  assert.deepEqual([result.groups.length, result.status, result.reasons, result.cursor], [2, 'partial', ['cursor_capacity'], undefined]);
});

test('a cursor longer than the accepted bound is rejected clearly', async (t) => {
  const discover = await connect(t, fixture({ count: 1 }).directory);
  for (const cursor of ['a'.repeat(maxDiscoveryCursor), 'a'.repeat(maxDiscoveryCursor + 1)]) {
    const result = await discover({ cursor });
    assert.equal(result.isError, true);
    assert.match(result.content[0].text, /discovery cursor|too_big|Too big/i);
  }
});
