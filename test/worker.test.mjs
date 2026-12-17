import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Lexicons, jsonToLex } from '@atproto/lexicon';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import worker, { DemoState } from '../src/worker.mjs';
import { books } from '../src/demo.mjs';
import { bookReference, bookReview, itemType, shelfType, shelfView } from '../src/bookhive.mjs';

const origin = 'http://127.0.0.1:8787';
function harness() {
  const store = new Map();
  let queue = Promise.resolve();
  const state = new DemoState({ storage: {
    list: async ({ prefix }) => new Map([...store].filter(([key]) => key.startsWith(prefix))),
    transaction(callback) {
      const output = queue.then(() => callback({ get: async (key) => store.get(key), put: async (key, row) => store.set(key, row) }));
      queue = output.catch(() => {});
      return output;
    },
  } });
  const env = { COLLECTIVE_DEMO: 'true', DISCUSSIONS: {
    idFromName: (value) => value, get: () => ({ fetch: (url, init) => state.fetch(new Request(url, init)) }),
  } };
  return { request: (path, init = {}) => worker.fetch(new Request(new URL(path, origin), init), env),
    fetch: (url, init) => worker.fetch(new Request(url, init), env) };
}
const browser = (id, extra = {}) => ({ cookie: `collective_demo=${id}`, ...extra });
const setup = new Lexicons(['book', 'defs', 'popfeedList', 'popfeedListItem'].map((name) =>
  JSON.parse(readFileSync(new URL(`../lexicons/${name}.json`, import.meta.url)))));

test('uses the upstream BookHive record schema and Popfeed shelf join', () => {
  const value = bookReview(books.quantum.value, 7, 'Useful engineering examples');
  setup.assertValidRecord('buzz.bookhive.book', jsonToLex(value));
  assert.equal(value.hiveId, books.quantum.value.hiveId);
  assert.throws(() => bookReview(value, 12, 'too many'));
  const { repo } = bookReference(books.quantum.uri);
  const uri = `at://${repo}/${shelfType}/3n3ungtvsp2s2`;
  const list = { uri, value: { $type: shelfType, name: 'Club reads', createdAt: value.createdAt } };
  const item = { value: { $type: itemType, listUri: uri, creativeWorkType: 'book',
    addedAt: value.createdAt, identifiers: { hiveId: value.hiveId } } };
  setup.assertValidRecord(shelfType, list.value);
  setup.assertValidRecord(itemType, item.value);
  assert.deepEqual(shelfView([books.quantum], [list], [item])[0].books, [books.quantum]);
});

test('preview is loopback only, with server-side club boundaries and origin checks', async () => {
  const { request } = harness();
  assert.equal((await request('https://collectivesocial.example/groups/overcommitted', { headers: browser('maya') })).status, 401);
  assert.equal((await request('/groups/overcommitted', { headers: browser('priya') })).status, 404);
  assert.equal((await request('/mcp', { method: 'POST', headers: browser('maya') })).status, 401);
  const login = await request('/demo', { method: 'POST', headers: { origin }, body: new URLSearchParams({ reader: 'maya' }) });
  assert.equal(login.status, 303);
  assert.match(login.headers.get('set-cookie'), /HttpOnly/);
  assert.equal((await request('/groups/overcommitted/list', {
    method: 'POST', headers: browser('maya', { origin: 'https://example.com' }), body: new URLSearchParams({ book: 'quantum' }),
  })).status, 403);
  const page = await request('/groups/overcommitted', { headers: browser('maya') });
  assert.equal(page.status, 200);
  assert.match(await page.text(), /What members are reading.*Frankenstein/s);
});

test('fresh MCP clients share a private thread with the browser and preserve retry identity', async (t) => {
  const { request, fetch } = harness();
  const clients = [];
  t.after(() => Promise.all(clients.map((client) => client.close())));
  async function connect(id) {
    const client = new Client({ name: id, version: '1' });
    clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      fetch, requestInit: { headers: { authorization: `Bearer collective-demo-${id}` } },
    }));
    assert.ok((await client.listTools()).tools.some(({ name }) => name === 'collective_group'));
    return (name, arguments_) => client.callTool({ name: `collective_${name}`, arguments: arguments_ });
  }
  const maya = await connect('maya');
  const theo = await connect('theo');
  const priya = await connect('priya');
  const section = { group: 'overcommitted', section: 'chapter-5' };
  const input = { ...section, text: 'I found the hardware example helpful.', requestId: 'maya-preview-1' };
  const [a, retry] = await Promise.all([maya('post', input), maya('post', input)]);
  assert.equal(a.structuredContent.ref, retry.structuredContent.ref);
  assert.equal((await maya('post', { ...input, text: 'Changed' })).isError, true);
  const parent = a.structuredContent.ref;
  assert.equal((await theo('discussion', section)).structuredContent.posts.length, 1);
  await theo('post', { ...section, text: 'The error correction example helped me.', parent, requestId: 'theo-preview-1' });
  assert.equal((await priya('post', { ...section, text: 'outsider', parent, requestId: 'priya-preview-1' })).isError, true);
  assert.equal((await theo('post', { ...section, section: 'chapter-4', text: 'wrong thread', parent, requestId: 'theo-preview-2' })).isError, true);
  const page = await request('/groups/overcommitted/sections/chapter-5', { headers: browser('maya') });
  assert.match(await page.text(), /hardware example.*error correction/s);
  assert.equal((await maya('review', { book: 'quantum', stars: 7, review: 'Helpful' })).structuredContent.value.stars, 7);
  assert.equal((await theo('review', { book: 'quantum', stars: 7, review: 'Not mine' })).isError, true);
  assert.match(await (await request('/books/quantum', { headers: browser('maya') })).text(), /3.5 \/ 5 stars.*Helpful/s);
  await maya('add_book', { group: 'overcommitted', book: 'persuasion' });
  assert.ok((await maya('group', { group: 'overcommitted' })).structuredContent.list.some(({ id }) => id === 'persuasion'));
});

test('Atmosphere reader queries only group-authorized member libraries and Spaces', async () => {
  const { atmosphereReader } = await import('../src/atmosphere.mjs');
  const group = 'did:plc:gggggggggggggggggggggggg';
  const other = 'did:plc:hhhhhhhhhhhhhhhhhhhhhhhh';
  const actor = bookReference(books.quantum.uri).repo;
  const requests = [];
  const reader = atmosphereReader({ actor, async query(method, args) {
    requests.push({ method, args });
    if (method.endsWith('.getActorGroups')) return { groups: [{ did: group }] };
    if (method.endsWith('.listMembers')) return { members: [{ actor: { did: actor, handle: 'maya.example' }, roles: [] }] };
    if (method.endsWith('.listSpaceRecords')) return { records: [] };
    throw new Error('Unexpected XRPC method');
  }, library(did) {
    assert.equal(did, actor);
    return { books: async () => ({ statuses: [books.quantum, books.frankenstein] }) };
  } });
  await assert.rejects(reader.reading(other), { status: 404 });
  const result = await reader.reading(group);
  assert.equal(result.reading.length, 1);
  assert.equal(result.reading[0].book.uri, books.quantum.uri);
  assert.ok(!requests.some(({ args }) => args.group === other));
  assert.deepEqual(await reader.spaceRecords(group, `at:space/${group}/org.example.club/self`, 'community.lexicon.calendar.event'),
    { values: [], truncated: false });
  await assert.rejects(reader.spaceRecords(group, `at:space/${other}/org.example.club/self`, 'community.lexicon.calendar.event'),
    { status: 404 });
});

test('MCP lists only public groups and joins the confirmed group as the authenticated member', async (t) => {
  const preview = harness();
  const client = new Client({ name: 'join-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch: preview.fetch, requestInit: { headers: { authorization: 'Bearer collective-demo-theo' } },
  }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  assert.deepEqual((await call('collective_discover_groups')).structuredContent.groups.map(({ id }) => id), ['paperback']);
  assert.equal((await call('collective_group', { group: 'paperback' })).isError, true);
  assert.equal((await call('collective_join_group', { group: 'paperback' })).isError, true);
  assert.equal((await call('collective_join_group', { group: 'overcommitted', confirm: true })).isError, true);
  for (let attempt = 0; attempt < 2; attempt += 1) {
    assert.deepEqual((await call('collective_join_group', { group: 'paperback', confirm: true })).structuredContent,
      { status: 'admitted', group: 'paperback' });
  }
  assert.equal((await call('collective_groups')).structuredContent.groups.filter(({ id }) => id === 'paperback').length, 1);
  assert.equal((await call('collective_group', { group: 'paperback' })).structuredContent.id, 'paperback');
});

test('hosted MCP challenges on the canonical origin and checks adapter authorization on each request', async (t) => {
  const base = 'https://collective.test';
  const issuer = 'https://identity.test/collective';
  const resource = base + '/mcp';
  let allowed = true;
  let checks = 0;
  const env = { MCP_ORIGIN: base, MCP_ISSUER: issuer, GROUPS: { async fetch(_url, { headers, body }) {
    assert.equal(headers.get('x-collective-resource'), resource);
    assert.equal(headers.get('x-collective-issuer'), issuer);
    assert.equal(headers.get('x-collective-scope'), 'collective:mcp');
    assert.equal(headers.get('cookie'), null);
    if (!allowed || headers.get('authorization') !== 'Bearer fixture') return new Response(null, { status: 401 });
    const { operation } = JSON.parse(body);
    if (operation === 'viewer') checks += 1;
    return Response.json({ id: 'did:plc:fixture', name: 'Fixture' });
  } } };
  const fetch = (url, init) => worker.fetch(new Request(url, init), env);
  const metadataUrl = base + '/.well-known/oauth-protected-resource/mcp';
  const challenge = await fetch(resource, { headers: { cookie: 'browser=fixture' } });
  assert.equal(challenge.status, 401);
  assert.match(challenge.headers.get('www-authenticate'), /resource_metadata="https:\/\/collective.test\//);
  assert.match(challenge.headers.get('www-authenticate'), /scope="collective:mcp collective:groups:join collective:groups:read"/);
  assert.deepEqual(await (await fetch(metadataUrl)).json(), {
    resource, authorization_servers: [issuer], bearer_methods_supported: ['header'],
    scopes_supported: ['collective:mcp', 'collective:groups:join', 'collective:groups:read'],
  });
  assert.equal((await fetch('https://alias.test/mcp')).status, 503);
  const client = new Client({ name: 'hosted-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL(resource), {
    fetch, requestInit: { headers: { authorization: 'Bearer fixture', cookie: 'browser=fixture' } },
  }));
  assert.ok((await client.listTools()).tools.some(({ name }) => name === 'collective_join_group'));
  assert.ok(checks >= 2);
  allowed = false;
  await assert.rejects(client.listTools(), /Authorization required/);
});

test('directory-only binding publishes working tools and forwards trusted join consent', async (t) => {
  const { mcpDirectoryBinding } = await import('../src/mcp-directory-binding.mjs');
  const base = 'https://collective.test';
  const actor = 'did:plc:reader';
  const group = 'did:plc:group';
  const grant = { actor, subjectType: 'person', scopes: ['collective:mcp', 'collective:groups:join'] };
  const binding = mcpDirectoryBinding({
    authenticate: (header) => header === 'Bearer fixture' ? grant : undefined,
    directory: {
      discoverGroups: () => ({ groups: [{ id: group, joinPolicy: 'open' }] }),
      joinGroup: (consent, did, confirm) => {
        assert.deepEqual(consent, grant);
        assert.equal(did, group);
        assert.equal(confirm, true);
        return { status: 'admitted', group };
      },
    },
  });
  const env = { MCP_ORIGIN: base, MCP_ISSUER: 'https://issuer.test',
    GROUPS: { fetch: (url, init) => binding.fetch(new Request(url, init)) } };
  const client = new Client({ name: 'directory-binding-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
    requestInit: { headers: { authorization: 'Bearer fixture' } },
  }));
  assert.deepEqual((await client.listTools()).tools.map(({ name }) => name),
    ['collective_discover_groups', 'collective_join_group']);
  const result = await client.callTool({ name: 'collective_join_group', arguments: { group, confirm: true } });
  assert.deepEqual(result.structuredContent, { status: 'admitted', group });
});

test('group-owned lists share current contribution rules between browser and MCP', async (t) => {
  const { request, fetch } = harness();
  async function connect(id) {
    const client = new Client({ name: id, version: '1' });
    t.after(() => client.close());
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
      fetch, requestInit: { headers: { authorization: `Bearer collective-demo-${id}` } },
    }));
    return (name, arguments_) => client.callTool({ name: 'collective_' + name, arguments: arguments_ });
  }
  const admin = await connect('maya');
  const member = await connect('theo');
  const outsider = await connect('priya');
  const group = 'overcommitted';
  const list = 'club-picks';
  const source = { kind: 'book', uri: books.persuasion.uri };
  const addition = { group, list, source, retryId: 'theo-group-list-1' };
  assert.equal((await outsider('group_lists', { group })).isError, true);
  assert.equal((await member('add_list_item', addition)).isError, true);
  assert.equal((await member('set_list_contributors', { group, list, policy: { kind: 'anyMember' } })).isError, true);
  const open = await member('add_list_item', { ...addition, list: 'suggestions', retryId: 'theo-group-list-2' });
  assert.equal(open.structuredContent.item.uri, source.uri);
  const people = (await admin('group_lists', { group })).structuredContent.people;
  const theo = people.find(person => person.name === 'Theo Rivera').did;
  assert.equal((await admin('set_list_contributors', {
    group, list, policy: { kind: 'specificPeople', people: [theo] },
  })).structuredContent.policy.kind, 'specificPeople');
  const added = await member('add_list_item', addition);
  const retry = await member('add_list_item', addition);
  assert.deepEqual(added.structuredContent, retry.structuredContent);
  assert.equal(added.structuredContent.contributor, theo);
  const changed = await member('add_list_item', { ...addition, source: { kind: 'link', url: 'https://example.test/', title: 'Different' } });
  assert.equal(changed.isError, true);
  assert.equal((await admin('group_list', { group, list })).structuredContent.entries.length, 1);
  const search = await member('search_list_items', { group, query: 'Austen', kind: 'book' });
  assert.ok(search.structuredContent.items.some(item => item.uri === books.persuasion.uri));
  const episodes = await member('search_list_items', { group, query: 'qubits', kind: 'podcastEpisode' });
  assert.equal(episodes.structuredContent.items[0].title, 'Taking Care of Your Qubits');
  assert.equal((await outsider('search_list_items', { group, query: 'Austen' })).isError, true);
  const searchPage = await request('/groups/overcommitted/lists?q=Austen&kind=book', { headers: browser('theo') });
  assert.match(await searchPage.text(), /<option value="at:\/\/[^"]+">Book · Persuasion/);
  const settings = await request('/groups/overcommitted/settings', { headers: browser('maya') });
  assert.match(await settings.text(), /List contribution permissions/);
  assert.equal((await request('/groups/overcommitted/settings', { headers: browser('theo') })).status, 403);
  const policyUpdate = await request('/list-policy/overcommitted/club-picks', {
    method: 'POST', headers: browser('maya', { origin }),
    body: new URLSearchParams({ kind: 'selectedRoles', who: 'organizer' }),
  });
  assert.equal(policyUpdate.status, 303);
  assert.equal((await member('add_list_item', addition)).isError, true);
  const page = await request('/groups/overcommitted/lists', { headers: browser('theo') });
  assert.match(await page.text(), /Club picks.*Persuasion.*Added by Theo Rivera/s);
  const created = await request('/groups/overcommitted/lists', {
    method: 'POST', headers: browser('maya', { origin }),
    body: new URLSearchParams({ list: 'resources', name: 'Resources', kind: 'anyMember', who: '' }),
  });
  assert.equal(created.status, 303);
  assert.equal((await member('group_list', { group, list: 'resources' })).structuredContent.owner, group);
});

test('a steward schedules the next meeting and members see the exact book and section', async t => {
  const { request, fetch } = harness();
  const group = 'overcommitted';
  const meeting = { book: 'quantum', name: 'First live rehearsal', startsAt: '2026-12-11T18:00:00-08:00',
    sectionName: 'Read the opening', startPage: '2', endPage: '15', locationKind: 'in-person', place: 'Central Library' };
  const post = id => request(`/groups/${group}/meeting`, { method: 'POST',
    headers: browser(id, { origin }), body: new URLSearchParams(meeting) });
  assert.equal((await post('theo')).status, 403);
  assert.equal((await post('maya')).status, 303);
  const page = await request(`/groups/${group}`, { headers: browser('theo') });
  assert.match(await page.text(), /Read the opening.*Pages 2–15.*Next meetup/s);
  const client = new Client({ name: 'meeting-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch, requestInit: { headers: { authorization: 'Bearer collective-demo-theo' } },
  }));
  const read = await client.callTool({ name: 'collective_group', arguments: { group } });
  assert.equal(read.structuredContent.club.bookUri, books.quantum.uri);
  assert.equal(read.structuredContent.club.meeting.$type, 'community.lexicon.calendar.event');
  assert.equal(read.structuredContent.club.meeting.name, meeting.name);
});

test('MCP rehearsal item tool requires separate consent and uses the approved actor', async () => {
  const { mcpDirectoryBinding, rehearsalItemScope } = await import('../src/mcp-directory-binding.mjs');
  const actor = 'did:plc:steward';
  const group = 'did:plc:club';
  let scoped = false;
  let writes = 0;
  const binding = mcpDirectoryBinding({
    authenticate: async () => ({ subjectType: 'person', actor, scopes: ['collective:mcp', ...(scoped ? [rehearsalItemScope] : [])] }),
    directory: {},
    rehearsalLists: grant => {
      assert.equal(grant.actor, actor);
      return { addGroupListItem: async (target, list, source, retryId) => {
        assert.deepEqual([target, list, source.kind, retryId], [group, 'space-rehearsal', 'link', 'rehearsal-1']);
        writes += 1;
        return { contributor: grant.actor };
      } };
    },
  });
  const call = (operation, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp' }, body: JSON.stringify({ operation, args }),
  }));
  const args = [group, 'space-rehearsal', { kind: 'link', url: 'https://example.org/', title: 'Rehearsal' }, 'rehearsal-1'];
  assert.equal((await call('addGroupListItem', args)).status, 403);
  assert.ok(!(await (await call('viewer')).json()).mcpTools.includes('collective_add_list_item'));
  scoped = true;
  assert.ok((await (await call('viewer')).json()).mcpTools.includes('collective_add_list_item'));
  assert.deepEqual(await (await call('addGroupListItem', args)).json(), { contributor: actor });
  assert.equal(writes, 1);
});

test('browser and MCP hide spoiler threads until the reader finishes the section', async t => {
  const { request, fetch } = harness();
  const group = 'overcommitted';
  const section = 'chapter-5';
  const path = `/groups/${group}/sections/${section}`;
  const posted = await request(path, { method: 'POST', headers: browser('maya', { origin }),
    body: new URLSearchParams({ text: 'Hidden ending fixture', spoiler: 'on', requestId: 'spoiler-fixture' }) });
  assert.equal(posted.status, 303);
  const client = new Client({ name: 'spoiler-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch, requestInit: { headers: { authorization: 'Bearer collective-demo-theo' } },
  }));
  const thread = () => client.callTool({ name: 'collective_discussion', arguments: { group, section } });
  assert.deepEqual((await thread()).structuredContent.posts, []);
  assert.doesNotMatch(await (await request(path, { headers: browser('theo') })).text(), /Hidden ending fixture/);
  const reply = await client.callTool({ name: 'collective_post', arguments: { group, section,
    text: 'Reply to hidden post', parent: `${group}/${section}/maya/spoiler-fixture`, requestId: 'reply-fixture' } });
  assert.equal(reply.isError, true);
  const finished = await request(`/section-progress/${group}/${section}`, { method: 'POST', headers: browser('theo', { origin }) });
  assert.equal(finished.status, 303);
  assert.equal((await thread()).structuredContent.posts[0].text, 'Hidden ending fixture');
});

test('MCP resource advertises club reads only when enabled', async () => {
  const { mcpResource } = await import('../src/mcp.mjs');
  const env = { GROUPS: {}, MCP_ORIGIN: 'https://collective.test', MCP_ISSUER: 'https://auth.collective.test' };
  assert.doesNotMatch(mcpResource(env).metadata.scopes_supported.join(' '), /collective:club:read/);
  assert.match(mcpResource({ ...env, MCP_CLUB_READ: 'true' }).metadata.scopes_supported.join(' '), /collective:club:read/);
  assert.doesNotMatch(mcpResource(env).metadata.scopes_supported.join(' '), /discussion/);
  assert.match(mcpResource({ ...env, MCP_DISCUSSION: 'true' }).metadata.scopes_supported.join(' '), /collective:club:discussion:read collective:club:discussion:write/);
});

test('the account menu dialog shows how to connect an agent over MCP', async () => {
  const { layout, profileView } = await import('../src/view.mjs');
  const page = layout('Home', '', { id: 'did:plc:abc', name: 'maya' }, '/', { account: { mcpUrl: 'https://collectivesocial.app/mcp' } });
  assert.match(page, /<h2 id="connect-agent-title">Connect your agent<\/h2>/);
  assert.match(page, />https:\/\/collectivesocial.app\/mcp<\/code>/);
  assert.match(page, />claude mcp add --transport http collective https:\/\/collectivesocial.app\/mcp<\/code>/);
  assert.match(page, /action="\/browser\/logout"><button role="menuitem">Sign out</);
  assert.doesNotMatch(profileView({ id: 'x', name: 'maya' }, { statuses: [], shelves: [] }), /connect-agent/);
});
