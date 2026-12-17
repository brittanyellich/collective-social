import assert from 'node:assert/strict';
import test from 'node:test';
import { groupDirectory } from '../src/group-directory.mjs';

const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
const did = n => 'did:plc:g' + String(n).padStart(3, '0');
const tick = async (times = 20) => { for (let i = 0; i < times; i += 1) await new Promise(setImmediate); };

// Upstream with per-DID gates and a deadline the test fires by hand.
function slowFixture({ count, gated = [], listFails = false, listings = new Map(), ...options }) {
  const control = { hangList: false };
  const repos = Array.from({ length: count }, (_, i) => ({ did: did(i) }));
  const gates = new Map(gated.map(id => [id, Promise.withResolvers()]));
  const meta = [];
  let fire;
  const directory = groupDirectory({
    listings, hosts: [host], ...options,
    wait: () => {
      const { promise, resolve } = Promise.withResolvers();
      fire = resolve;
      return { promise, cancel: () => {} };
    },
    readPublicMeta: async (_host, id) => {
      meta.push(id);
      await gates.get(id)?.promise;
      return { handle: id.slice(8) + '.test', displayName: id.slice(8), joinPolicy: 'open' };
    },
    fetch: async url => {
      if (url.pathname.endsWith('listRepos')) {
        if (listFails) return new Response('', { status: 503 });
        if (control.hangList) return new Promise(() => {});
        const after = url.searchParams.get('cursor');
        const limit = Number(url.searchParams.get('limit'));
        const start = after ? repos.findIndex(repo => repo.did === after) + 1 : 0;
        const page = repos.slice(start, start + limit);
        return Response.json({ repos: page, ...(start + limit < repos.length && { cursor: page.at(-1).did }) });
      }
      const repo = url.searchParams.get('repo');
      return Response.json({ uri: `at://${repo}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });
    },
  });
  return { directory, meta, gates, control, deadline: () => fire() };
}

test('a cold request verifies at most maxNew candidates and the cursor resumes at the rest', async () => {
  const { directory, meta } = slowFixture({ count: 30, pageSize: 30, maxPages: 1, maxNew: 24 });
  const first = await directory.discoverGroups();
  assert.equal(first.groups.length, 24);
  assert.equal(meta.length, 24);
  assert.equal(first.incomplete, true);
  assert.ok(first.cursor);
  const second = await directory.discoverGroups({ cursor: first.cursor });
  assert.deepEqual(second.groups.map(group => group.id), Array.from({ length: 6 }, (_, i) => did(24 + i)));
  assert.equal(meta.length, 30);
  assert.equal(second.cursor, undefined);
  assert.equal(second.incomplete, undefined);
});

test('the deadline returns finished cards, and the cursor resumes at the slow candidate', async () => {
  const { directory, meta, gates, deadline } = slowFixture({ count: 4, gated: [did(3)], concurrency: 2 });
  const pending = directory.discoverGroups();
  await tick();
  deadline();
  const first = await pending;
  assert.deepEqual(first.groups.map(group => group.id), [did(0), did(1), did(2)]);
  assert.equal(first.incomplete, true);
  assert.ok(first.cursor);
  gates.get(did(3)).resolve();
  await tick();
  const second = await directory.discoverGroups({ cursor: first.cursor });
  assert.deepEqual(second.groups.map(group => group.id), [did(3)]);
  assert.equal(meta.filter(id => id === did(3)).length, 1, 'the slow lookup finished in the background and was reused');
});

test('concurrent requests share one in-flight verification per group', async () => {
  const { directory, meta, gates } = slowFixture({ count: 3, gated: [did(0), did(1), did(2)] });
  const requests = [directory.discoverGroups(), directory.discoverGroups(), directory.discoverGroups()];
  await tick();
  for (const gate of gates.values()) gate.resolve();
  const results = await Promise.all(requests);
  assert.deepEqual(meta.sort(), [did(0), did(1), did(2)]);
  for (const result of results) assert.equal(result.groups.length, 3);
});

test('a failing listRepos still renders verified configured cards with the incomplete notice', async () => {
  const listed = 'did:plc:configured';
  const { directory } = slowFixture({ count: 0, listFails: true, listings: new Map([[listed, host]]) });
  const result = await directory.discoverGroups();
  assert.deepEqual(result.groups.map(group => group.id), [listed]);
  assert.equal(result.incomplete, true);
});

test('a hanging listRepos still returns warm configured cards with incomplete and a cursor', async () => {
  const listed = 'did:plc:configured';
  const { directory, control, deadline } = slowFixture({ count: 0, listings: new Map([[listed, host]]) });
  await directory.discoverGroups();
  control.hangList = true;
  const pending = directory.discoverGroups();
  await tick();
  deadline();
  const result = await pending;
  assert.deepEqual(result.groups.map(group => group.id), [listed]);
  assert.equal(result.incomplete, true);
  assert.ok(result.cursor, 'resumes enumeration on the next page');
  control.hangList = false;
  const next = await directory.discoverGroups({ cursor: result.cursor });
  assert.deepEqual(next.groups, []);
  assert.equal(next.cursor, undefined);
});

test('a slow early candidate holds later finished cards for the next page: no repeats, no gaps', async () => {
  const { directory, meta, gates, deadline } = slowFixture({ count: 4, gated: [did(1)], concurrency: 4 });
  const pending = directory.discoverGroups();
  await tick();
  deadline();
  const first = await pending;
  assert.deepEqual(first.groups.map(group => group.id), [did(0)]);
  assert.equal(first.incomplete, true);
  gates.get(did(1)).resolve();
  await tick();
  const second = await directory.discoverGroups({ cursor: first.cursor });
  assert.deepEqual(second.groups.map(group => group.id), [did(1), did(2), did(3)]);
  assert.equal(second.cursor, undefined);
  assert.equal(meta.length, 4, 'held cards came from cache');
});

test('a configured group listed again on a later repo page renders only once across pages', async () => {
  const listed = did(2);
  const { directory } = slowFixture({ count: 4, pageSize: 2, maxPages: 1, listings: new Map([[listed, host]]) });
  const first = await directory.discoverGroups();
  assert.deepEqual(first.groups.map(group => group.id), [listed, did(0), did(1)]);
  const second = await directory.discoverGroups({ cursor: first.cursor });
  assert.deepEqual(second.groups.map(group => group.id), [did(3)]);
  assert.equal(second.cursor, undefined);
});
