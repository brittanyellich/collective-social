import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEvent } from '../src/club-meeting.mjs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import worker from '../src/worker.mjs';
import { discussionReadScope, discussionWriteScope, mcpDirectoryBinding, suggestionsReadScope,
  suggestionsWriteScope } from '../src/mcp-directory-binding.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { mcpClubServices } from '../src/mcp-club.mjs';
import { groupPdsScopes } from '../src/pds-service-auth.mjs';
import { agendaCollection } from '../src/space-club-agenda.mjs';
import { clubResponseCollection } from '../src/space-club-discussion.mjs';
import { createDiscussionScope } from '../src/space-club-discussion-write.mjs';
import { clubSuggestionCollection, suggestionScope } from '../src/space-club-suggestions.mjs';

// One in-memory member PDS and one Group Host index that copies the PDS only
// after `lag` index reads, so a write can be acked before it is listed.
const group = 'did:plc:club';
const actor = 'did:plc:member';
const audience = 'did:web:groups.example.test#atgrp';
const host = { origin: 'https://groups.example.test', audience };
const discussion = clubSpaceTarget(group, { discussion: true }).space;
const schedule = clubSpaceTarget(group, { schedule: true }).space;
const book = { uri: 'at://did:plc:catalog/buzz.bookhive.book/edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
  value: { $type: 'buzz.bookhive.book', title: 'Test edition', authors: 'Test author' } };
const jwt = () => `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.sig`;
const scope = groupPdsScopes([audience], { club: [audience], spaceWrites: [
  ...[clubResponseCollection, 'app.collectivesocial.group.progress'].map(collection => createDiscussionScope(group, collection, { discussion: true })),
  suggestionScope(group, 'create'), suggestionScope(group, 'delete')] });

function world({ lag = 0, indexCid = 'bafyrecord', failAfterWrite = false } = {}) {
  const groupRows = [
    { repo: group, uri: `${schedule}/${group}/${agendaCollection}/self`, value: { $type: agendaCollection,
      book: { uri: book.uri, cid: book.cid }, meetingKey: '3n3ungtvsp2s3', section: { id: 'opening', name: 'Opening chapters' } } },
    { repo: group, uri: `${schedule}/${group}/${calendarEvent}/3n3ungtvsp2s3`, value: { $type: calendarEvent,
      startsAt: '2027-12-11T18:00:00-08:00', createdAt: '2026-12-07T01:00:00Z', name: 'Meetup' } },
    { repo: group, uri: `${discussion}/${group}/com.atproto.space.policy/self`, value: { $type: 'com.atproto.space.policy',
      policy: { $type: 'org.atgrp.policy', publicRead: false, grants: [{ role: 'member', read: true, write: true }] } } },
  ];
  const pds = new Map();
  const state = { index: [], behind: 0, writes: [], uriReads: [] };
  const sync = () => { state.index = [...pds.values()].map(row => ({ ...structuredClone(row), cid: indexCid })); };
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope }),
    async fetchHandler(path, init) {
      if (path.startsWith('/xrpc/com.atproto.server.getServiceAuth')) return Response.json({ token: jwt() });
      const body = JSON.parse(init.body);
      state.writes.push([path.split('.').at(-1), body.collection]);
      assert.equal(body.repo, actor);
      const uri = `${body.space}/${actor}/${body.collection}/${body.rkey}`;
      if (path.endsWith('createRecord')) {
        // space.createRecord answers RecordAlreadyExists for a taken rkey (lexicons/com/atproto/space/createRecord.json).
        if (pds.has(uri)) return Response.json({ error: 'RecordAlreadyExists' }, { status: 400 });
        pds.set(uri, { repo: actor, uri, cid: 'bafyrecord', value: body.record });
        state.behind = lag;
        return Response.json({ uri, cid: 'bafyrecord' });
      }
      pds.delete(uri);
      state.behind = lag;
      return Response.json({});
    } };
  const fetch = async url => {
    const params = new URL(url).searchParams;
    if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor }, roles: [{ role: 'member' }] }] });
    // Exact-URI reads of the member's own records, not policy or agenda reads.
    const own = params.has('uri') && params.get('uri').includes(`/${actor}/`);
    if (own) state.uriReads.push(params.get('collection'));
    if (failAfterWrite && own && state.writes.some(([, collection]) => collection === params.get('collection'))) return new Response('down', { status: 503 });
    if (state.behind > 0) state.behind -= 1;
    else sync();
    const rows = [...groupRows, ...state.index].filter(row => row.uri.startsWith(`${params.get('space')}/`)
      && row.uri.split('/').at(-2) === params.get('collection') && (!params.has('uri') || row.uri === params.get('uri')));
    return Response.json({ records: rows });
  };
  const services = mcpClubServices({ group, host, schedule: true, audiences: [audience], fetch, clientFor: () => ({ restore: async () => session }),
    readBook: async () => book, catalogBook: async () => ({ title: 'Big', authors: 'A' }),
    discussion: true, discussionWrite: true, suggestions: true });
  return { services, state };
}

test('an MCP post is read back by its exact URI', async () => {
  const { services, state } = world();
  const { uri } = await (await services.clubDiscussion({ actor })).post(group, 'opening', { text: 'Loved it', requestId: 'post-0001' });
  const { posts } = await services.clubDiscussion({ actor }).thread(group, 'opening');
  assert.deepEqual(posts.map(row => row.ref), [uri]);
  assert.deepEqual(state.writes, [['createRecord', clubResponseCollection]]);
});

for (const [label, source] of [['a BookHive book', { kind: 'book', uri: book.uri }],
  ['an HTTPS link', { kind: 'link', url: 'https://www.elizabethgilbert.com/books/big-magic/', title: 'Big Magic' }]]) {
  test(`an MCP suggestion of ${label} is listed, then gone after withdrawal`, async () => {
    const { services, state } = world();
    const { uri } = await (await services.clubSuggestions({ actor })).suggest(group, { source, requestId: 'suggest-0001' });
    const listed = (await (await services.clubSuggestions({ actor })).list(group)).suggestions;
    assert.deepEqual(listed.map(row => [row.ref, row.item]), [[uri, source]]);
    assert.deepEqual(await (await services.clubSuggestions({ actor })).withdraw(group, uri), { withdrawn: true });
    assert.deepEqual((await (await services.clubSuggestions({ actor })).list(group)).suggestions, []);
    // Suggest and withdraw write only the member's suggestion record: no agenda or meeting write.
    assert.deepEqual(state.writes, [['createRecord', clubSuggestionCollection], ['deleteRecord', clubSuggestionCollection]]);
  });
}

test('a lagging index: writes are acked by the PDS, reads catch up later, and withdraw still reaches the PDS', async () => {
  const { services, state } = world({ lag: 10 });
  const suggestions = async () => services.clubSuggestions({ actor });
  const source = { kind: 'link', url: 'https://example.org/big-magic', title: 'Big Magic' };
  const { uri } = await (await suggestions()).suggest(group, { source, requestId: 'suggest-0002' });
  // Not yet listed: an empty read is not proof the write failed.
  assert.deepEqual((await (await suggestions()).list(group)).suggestions, []);
  // A same-requestId retry targets the same rkey, so it cannot add a second record; while the
  // index lags it cannot be verified either, and says so instead of claiming success.
  await assert.rejects((await suggestions()).suggest(group, { source, requestId: 'suggest-0002' }), { status: 502 });
  assert.equal(state.writes.filter(([method]) => method === 'createRecord').length, 2);
  for (let read = 0; read < 10; read += 1) await (await suggestions()).list(group);
  assert.deepEqual((await (await suggestions()).list(group)).suggestions.map(row => row.ref), [uri]);
  // Withdrawn while the index still shows it: the PDS ack decides, and the index may list it until it catches up.
  assert.deepEqual(await (await suggestions()).withdraw(group, uri), { withdrawn: true });
  assert.equal((await (await suggestions()).list(group)).suggestions.length, 1);
  assert.equal(state.writes.filter(([method]) => method === 'deleteRecord').length, 1);
});

// The real MCP SDK client, worker, liveService and directory binding, over the
// in-memory PDS and index above.
async function connect(t, services) {
  const base = 'https://collective.test';
  const grant = { actor, subjectType: 'person',
    scopes: ['collective:mcp', discussionReadScope, discussionWriteScope, suggestionsReadScope, suggestionsWriteScope] };
  const binding = mcpDirectoryBinding({ directory: {}, authenticate: header => header === 'Bearer fixture' ? grant : undefined,
    clubDiscussion: services.clubDiscussion, clubSuggestions: services.clubSuggestions });
  const env = { MCP_ORIGIN: base, MCP_ISSUER: 'https://issuer.test', MCP_DISCUSSION: 'true', MCP_SUGGESTIONS: 'true',
    GROUPS: { fetch: (url, init) => binding.fetch(new Request(url, init)) } };
  const client = new Client({ name: 'write-read-test', version: '1.0.0' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base), {
    fetch: (url, init) => worker.fetch(new Request(url, init), env),
    requestInit: { headers: { authorization: 'Bearer fixture' } } }));
  return async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    return result.structuredContent;
  };
}

test('through the MCP client: collective_post is read back by collective_discussion at its exact URI', async t => {
  const { services } = world();
  const call = await connect(t, services);
  const { uri } = await call('collective_post', { group, section: 'opening', text: 'Loved it', requestId: 'post-mcp-0001' });
  const { posts } = await call('collective_discussion', { group, section: 'opening' });
  assert.deepEqual(posts.map(row => row.ref), [uri]);
});

for (const [label, source] of [['a BookHive book', { kind: 'book', uri: book.uri }],
  ['the HTTPS Big Magic link', { kind: 'link', url: 'https://www.elizabethgilbert.com/books/big-magic/', title: 'Big Magic' }]]) {
  test(`through the MCP client: suggest ${label}, list it, withdraw it, gone`, async t => {
    const { services, state } = world();
    const call = await connect(t, services);
    const { uri } = await call('collective_suggest', { group, source, requestId: 'suggest-mcp-0001' });
    assert.deepEqual((await call('collective_suggestions', { group })).suggestions.map(row => [row.ref, row.item]), [[uri, source]]);
    assert.deepEqual(await call('collective_withdraw_suggestion', { group, ref: uri }), { withdrawn: true });
    assert.deepEqual((await call('collective_suggestions', { group })).suggestions, []);
    assert.deepEqual(state.writes, [['createRecord', clubSuggestionCollection], ['deleteRecord', clubSuggestionCollection]]);
  });
}

const notYet = "Saved to your PDS; the club index hasn't shown it yet. Don't repeat the write: re-read later, and reuse the same requestId if you retry.";

test('through the MCP client: an acked post the index confirms at the same cid is confirmed, after one verification read', async t => {
  const { services, state } = world();
  const call = await connect(t, services);
  const result = await call('collective_post', { group, section: 'opening', text: 'Loved it', requestId: 'post-ack-0001' });
  assert.deepEqual({ ...result, message: undefined }, { uri: result.uri, cid: 'bafyrecord', saved: true, clubIndex: 'confirmed', message: undefined });
  assert.match(result.message, /visible in the club index you read from/);
  // The pre-check and exactly one verification read of the response.
  assert.equal(state.uriReads.filter(collection => collection === clubResponseCollection).length, 2);
});

test('through the MCP client: a lagging index after the ack is not_yet_visible, with one read and no second create', async t => {
  const { services, state } = world({ lag: 10 });
  const call = await connect(t, services);
  for (const [name, args, written] of [['collective_post', { group, section: 'opening', text: 'Loved it', requestId: 'post-lag-0001' }, clubResponseCollection],
    ['collective_suggest', { group, source: { kind: 'link', url: 'https://example.org/x', title: 'X' }, requestId: 'suggest-lag-0001' }, clubSuggestionCollection],
    ['collective_finish_section', { group, section: 'opening' }, 'app.collectivesocial.group.progress']]) {
    const before = state.uriReads.length;
    const result = await call(name, args);
    assert.equal(result.saved, true, name);
    assert.equal(result.clubIndex, 'not_yet_visible', name);
    assert.equal(result.message, notYet, name);
    assert.equal(typeof result.uri, 'string');
    // The pre-check and one verification read; the thread read before posting or finishing also reads progress by exact URI.
    const reads = state.uriReads.slice(before);
    assert.equal(reads.filter(collection => collection === written).length - (written.endsWith('progress') ? 1 : 0), 2, name);
  }
  assert.equal(state.writes.filter(([method]) => method === 'createRecord').length, 3);
});

test('through the MCP client: an index row at the same URI with a different cid does not confirm the write', async t => {
  const { services } = world({ indexCid: 'bafystale' });
  const call = await connect(t, services);
  const post = await call('collective_post', { group, section: 'opening', text: 'Loved it', requestId: 'post-stale-0001' });
  const suggest = await call('collective_suggest', { group, source: { kind: 'link', url: 'https://example.org/y', title: 'Y' }, requestId: 'suggest-stale-0001' });
  for (const result of [post, suggest]) assert.deepEqual([result.saved, result.cid, result.clubIndex], [true, 'bafyrecord', 'not_yet_visible']);
});

test('through the MCP client: a failed verification read is unknown, still saved, and not an error', async t => {
  const { services, state } = world({ failAfterWrite: true });
  const call = await connect(t, services);
  const post = await call('collective_post', { group, section: 'opening', text: 'Loved it', requestId: 'post-fail-0001' });
  const suggest = await call('collective_suggest', { group, source: { kind: 'link', url: 'https://example.org/z', title: 'Z' }, requestId: 'suggest-fail-0001' });
  for (const result of [post, suggest]) {
    assert.deepEqual([result.saved, result.cid, result.clubIndex], [true, 'bafyrecord', 'unknown']);
    assert.match(result.message, /could not be checked/);
  }
  assert.equal(state.writes.length, 2);
});

test('a post already in the index is reported as existing, without a fresh PDS ack', async () => {
  const { services, state } = world();
  const input = { text: 'Loved it', requestId: 'post-again-0001' };
  const first = await (await services.clubDiscussion({ actor })).post(group, 'opening', input);
  const again = await (await services.clubDiscussion({ actor })).post(group, 'opening', input);
  assert.deepEqual([again.uri, again.cid, again.existing, again.clubIndex], [first.uri, 'bafyrecord', true, 'confirmed']);
  assert.equal(state.writes.length, 1);
});
