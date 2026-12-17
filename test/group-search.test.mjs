import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { groupDirectory } from '../src/group-directory.mjs';

const origin = 'https://collective.test';
const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
const did = name => 'did:plc:' + name.padEnd(24, 'a');

test('suggestions come only from verified open or approval groups in the cache, at most six', async () => {
  const repos = [...Array.from({ length: 8 }, (_, i) => ({ did: did('club' + 'bcdefghi'[i]) })),
    { did: did('invite') }, { did: did('private') }];
  const policies = Object.fromEntries(repos.map(({ did: id }) => [id, id.includes('invite') ? 'invite' : id.includes('club') ? 'open' : undefined]));
  let clock = 0;
  let calls = 0;
  const directory = groupDirectory({ listings: new Map(), hosts: [host], pageSize: 20, now: () => clock,
    readPublicMeta: async (_host, id) => policies[id] && { handle: id.slice(8, 13) + '.test', displayName: 'Book ' + id.slice(8, 13), joinPolicy: policies[id] },
    fetch: async url => {
      calls += 1;
      if (url.pathname.endsWith('listRepos')) return Response.json({ repos });
      const repo = url.searchParams.get('repo');
      return Response.json({ uri: `at://${repo}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });
    } });
  assert.deepEqual(directory.suggestGroups('book').groups, []);
  await directory.discoverGroups();
  const before = calls;
  const { groups } = directory.suggestGroups('BOOK');
  assert.equal(groups.length, 6);
  assert.deepEqual(Object.keys(groups[0]).sort(), ['avatar', 'handle', 'id', 'name']);
  assert.equal(groups[0].avatar, '/avatars/' + groups[0].id);
  assert.deepEqual(directory.suggestGroups('invit').groups, []);
  assert.deepEqual(directory.suggestGroups('priva').groups, []);
  assert.deepEqual(directory.suggestGroups('b').groups, []);
  assert.deepEqual(directory.suggestGroups('b'.repeat(101)).groups, []);
  assert.equal(calls, before);
  clock += 60_001;
  assert.deepEqual(directory.suggestGroups('book').groups, []);
});

test('the suggest endpoint validates length, trims results and strips foreign fields', async t => {
  const forwarded = [];
  t.mock.method(globalThis, 'fetch', async target => {
    forwarded.push(target);
    assert.equal(target.pathname, '/browser/group-suggest');
    return Response.json({ groups: Array.from({ length: 9 }, (_, i) => ({ id: did('g' + i), name: 'G' + i, handle: 'g.test',
      avatar: i ? '/avatars/' + did('g' + i) : 'https://evil.test/x.png', email: 'secret' })) });
  });
  const short = await worker.fetch(new Request(origin + '/groups/suggest?q=a'), env);
  assert.deepEqual(await short.json(), { groups: [] });
  assert.equal(forwarded.length, 0);
  const response = await worker.fetch(new Request(origin + '/groups/suggest?q=%20gr%20'), env);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const { groups } = await response.json();
  assert.equal(forwarded[0].searchParams.get('q'), 'gr');
  assert.equal(groups.length, 6);
  assert.equal(groups[0].avatar, undefined);
  assert.equal(groups.some(group => 'email' in group), false);
});

test('only the groups page allows its script and same-origin fetches, and the GET form still submits', async t => {
  const reads = [];
  t.mock.method(globalThis, 'fetch', async target => {
    reads.push(target);
    if (target.searchParams.get('view') === 'groups') {
      return Response.json({ viewer: { id: 'did:plc:me', name: 'Me' }, groups: [], directory: { query: target.searchParams.get('q'),
        clubs: target.searchParams.get('clubs') === '1', groups: [] } });
    }
    return Response.json({ viewer: { id: 'did:plc:me', name: 'Me' }, shelves: { statuses: [], shelves: [] } });
  });
  const page = await worker.fetch(new Request(origin + '/groups?q=books&clubs=1&cursor=abc'), env);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /; script-src 'self'; connect-src 'self'$/);
  assert.match(csp, /^default-src 'none'; img-src 'self';/);
  const html = await page.text();
  assert.match(html, /<script src="\/group-search.js" defer><\/script>/);
  assert.match(html, /<form action="\/groups" method="get">/);
  assert.match(html, /<input id="group-search" name="q"[^>]*value="books"/);
  assert.equal(reads[0].searchParams.get('q'), 'books');
  assert.equal(reads[0].searchParams.get('clubs'), '1');
  assert.equal(reads[0].searchParams.get('cursor'), 'abc');
  const shelves = await worker.fetch(new Request(origin + '/shelves'), env);
  // Other signed-in pages keep the shared script-src for the account menu, but no fetches.
  assert.doesNotMatch(shelves.headers.get('content-security-policy'), /connect-src/);
});
