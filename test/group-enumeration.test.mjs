import assert from 'node:assert/strict';
import test from 'node:test';
import { groupDirectory, knownClubCounts } from '../src/group-directory.mjs';
import { groupsView } from '../src/view.mjs';

const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
const declared = did => ({ uri: `at://${did}/org.atgrp.declaration/self`, value: { $type: 'org.atgrp.declaration' } });

function fixture({ policies, pages, knownClubs, forged = {}, failing = new Set(), failList = false }) {
  const calls = { list: [], meta: [], joins: [], active: 0, peak: 0 };
  let clock = 0;
  const directory = groupDirectory({
    listings: new Map(), hosts: [host], knownClubs, pageSize: 2, maxPages: 2, now: () => clock,
    credential: async () => 'credential',
    readPublicMeta: async (_host, did) => {
      calls.meta.push(did);
      calls.active += 1;
      calls.peak = Math.max(calls.peak, calls.active);
      await new Promise(resolve => setImmediate(resolve));
      calls.active -= 1;
      if (failing.has(did)) throw new Error('meta unavailable');
      return policies[did] && { handle: `${did.slice(8)}.test`, displayName: did.slice(8), joinPolicy: policies[did] };
    },
    fetch: async (url, init) => {
      const method = url.pathname.slice(6);
      if (method === 'com.atproto.sync.listRepos') {
        if (failList) return new Response('', { status: 500 });
        const cursor = url.searchParams.get('cursor') ?? '';
        calls.list.push(cursor);
        return Response.json(pages[cursor]);
      }
      const did = url.searchParams.get('repo') ?? url.searchParams.get('group');
      if (method === 'com.atproto.repo.getRecord') return Response.json(forged[did] ?? declared(did));
      if (method === 'org.atgrp.requestJoin') {
        calls.joins.push(JSON.parse(init.body).group);
        return Response.json({ status: 'pending' });
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  return { directory, calls, advance: ms => { clock += ms; } };
}

test('listRepos pagination enumerates host groups and filters by policy and declaration', async () => {
  const policies = { 'did:plc:open': 'open', 'did:plc:approval': 'approval', 'did:plc:invite': 'invite',
    'did:plc:forged': 'open', 'did:plc:wrongtype': 'open', 'did:plc:later': 'open', 'did:plc:unknown': 'secret' };
  const { directory, calls } = fixture({
    policies,
    forged: {
      'did:plc:forged': declared('did:plc:other'),
      'did:plc:wrongtype': { uri: 'at://did:plc:wrongtype/org.atgrp.declaration/self', value: { $type: 'app.bsky.feed.post' } },
    },
    pages: {
      '': { cursor: 'a', repos: [{ did: 'did:plc:open', active: true }, { did: 'did:plc:invite', active: true }] },
      a: { cursor: 'b', repos: [{ did: 'did:plc:approval' }, { did: 'did:plc:private' }, { did: 'did:plc:gone', active: false }] },
      b: { cursor: 'c', repos: [{ did: 'did:plc:forged' }, { did: 'did:plc:wrongtype' }] },
      c: { repos: [{ did: 'did:plc:later' }, { did: 'did:plc:unknown' }] },
    },
  });
  const first = await directory.discoverGroups();
  assert.deepEqual(first.groups.map(group => [group.id, group.joinPolicy]),
    [['did:plc:open', 'open'], ['did:plc:approval', 'approval']]);
  assert.deepEqual(calls.list, ['', 'a']);
  assert.ok(first.cursor);
  assert.equal(calls.meta.includes('did:plc:gone'), false);
  const second = await directory.discoverGroups({ cursor: first.cursor });
  assert.deepEqual(calls.list, ['', 'a', 'b', 'c']);
  assert.deepEqual(second.groups.map(group => group.id), ['did:plc:later']);
  assert.equal(second.cursor, undefined);
  assert.equal(calls.meta.includes('did:plc:forged'), false);
  assert.equal(calls.meta.includes('did:plc:wrongtype'), false);
});

test('verified summaries are cached for the TTL and lookups stay within the concurrency bound', async () => {
  const repos = Array.from({ length: 20 }, (_, index) => ({ did: `did:plc:group${index}` }));
  const policies = Object.fromEntries(repos.map(({ did }) => [did, 'open']));
  const { directory, calls, advance } = fixture({ policies, pages: { '': { repos } } });
  assert.equal((await directory.discoverGroups()).groups.length, 20);
  assert.ok(calls.peak <= 6 && calls.peak > 1, `peak ${calls.peak}`);
  await directory.discoverGroups();
  assert.equal(calls.meta.length, 20);
  advance(60_001);
  await directory.discoverGroups();
  assert.equal(calls.meta.length, 40);
});

test('failed lookups disclose incomplete results', async () => {
  const { directory } = fixture({ policies: { 'did:plc:ok': 'open', 'did:plc:bad': 'open' }, failing: new Set(['did:plc:bad']),
    pages: { '': { repos: [{ did: 'did:plc:ok' }, { did: 'did:plc:bad' }] } } });
  const result = await directory.discoverGroups();
  assert.deepEqual(result.groups.map(group => group.id), ['did:plc:ok']);
  assert.equal(result.incomplete, true);
  const listing = fixture({ policies: {}, pages: {}, failList: true });
  assert.equal((await listing.directory.discoverGroups()).incomplete, true);
});

test('joining an enumerated group re-verifies the live policy and bypasses the cache', async () => {
  const policies = { 'did:plc:club': 'open' };
  const { directory, calls } = fixture({ policies, pages: { '': { repos: [{ did: 'did:plc:club' }] } } });
  await directory.discoverGroups();
  const grant = { actor: 'did:plc:person', subjectType: 'person', scopes: ['collective:groups:join'] };
  policies['did:plc:club'] = 'approval';
  await assert.rejects(directory.joinGroup(grant, 'did:plc:club', true, 'open'), { status: 409 });
  policies['did:plc:club'] = 'invite';
  await assert.rejects(directory.joinGroup(grant, 'did:plc:club', true), { status: 404 });
  policies['did:plc:club'] = 'approval';
  assert.deepEqual(await directory.joinGroup(grant, 'did:plc:club', true, 'approval'), { status: 'pending', group: 'did:plc:club' });
  assert.deepEqual(calls.joins, ['did:plc:club']);
});

test('discover shows joined groups as Joined and links to more groups', () => {
  const html = groupsView([], { directory: { query: 'sci fi', cursor: 'next', canJoin: true, groups: [
    { id: 'did:plc:mine', name: 'Mine', joinPolicy: 'open', joined: true },
    { id: 'did:plc:new', name: 'New', joinPolicy: 'approval' },
  ] } });
  assert.match(html, /data-policy="joined">Joined</);
  assert.doesNotMatch(html, /Join Mine/);
  assert.match(html, /Request to join New/);
  assert.match(html, /href="\/groups\?q=sci\+fi&amp;cursor=next">Load more groups</);
});

test('known Collective clubs dedupe per group and only positive counts are shown', () => {
  const counts = knownClubCounts([{ group: 'did:plc:club', skey: 'book-club' }, { group: 'did:plc:club', skey: 'book-club-schedule' },
    { group: 'did:plc:club', skey: 'book-club-discussion' }, { group: 'did:plc:club', skey: 'book-club-rehearsal' }, undefined, { group: 'bad' }]);
  assert.deepEqual([...counts], [['did:plc:club', 1]]);
  const html = groupsView([], { directory: { query: '', groups: [
    { id: 'did:plc:club', name: 'Club', joinPolicy: 'open', clubs: 1 },
    { id: 'did:plc:two', name: 'Two', joinPolicy: 'open', clubs: 2 },
    { id: 'did:plc:none', name: 'None', joinPolicy: 'open', clubs: 0 },
  ] } });
  assert.match(html, />1 book club on Collective</);
  assert.match(html, />2 book clubs on Collective</);
  assert.doesNotMatch(html, /0 book club/);
  assert.match(html, /clubs set up on Collective/);
});

test('Has book clubs filter uses the known set with search, and pagination keeps both', async () => {
  const policies = { 'did:plc:club': 'open', 'did:plc:plain': 'open', 'did:plc:other': 'approval' };
  const { directory, calls } = fixture({ policies, knownClubs: knownClubCounts([{ group: 'did:plc:club' }, { group: 'did:plc:other' }]),
    pages: { '': { cursor: 'a', repos: [{ did: 'did:plc:club' }, { did: 'did:plc:plain' }] }, a: { repos: [{ did: 'did:plc:other' }] } } });
  const all = await directory.discoverGroups();
  assert.deepEqual(all.groups.map(group => [group.id, group.clubs]), [['did:plc:club', 1], ['did:plc:plain', undefined], ['did:plc:other', 1]]);
  const listed = calls.list.length;
  const filtered = await directory.discoverGroups({ clubs: true, query: 'club' });
  assert.deepEqual(filtered.groups.map(group => group.id), ['did:plc:club']);
  assert.equal(calls.list.length, listed);
  const html = groupsView([], { directory: { query: 'club', clubs: true, cursor: 'next', groups: filtered.groups } });
  assert.match(html, /href="\/groups\?q=club&amp;clubs=1&amp;cursor=next">Load more groups</);
  assert.match(html, /name="clubs" value="1" aria-describedby="group-club-filter-note" checked/);
});
