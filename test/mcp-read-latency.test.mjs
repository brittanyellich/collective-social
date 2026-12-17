import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { calendarEvent } from '../src/club-meeting.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { groupDirectory } from '../src/group-directory.mjs';
import { requestScopedClients, scopedPdsSessions } from '../src/issuer-pds-sessions.mjs';
import { continuationHeader, mcpDirectoryBinding } from '../src/mcp-directory-binding.mjs';
import { groupPdsScopes, pdsServiceAuth } from '../src/pds-service-auth.mjs';
import { agendaCollection, spaceClubAgenda } from '../src/space-club-agenda.mjs';
import { spaceClubDiscussion } from '../src/space-club-discussion.mjs';
import { spaceClubSuggestions } from '../src/space-club-suggestions.mjs';

const audience = 'did:web:groups.example.test#atgrp';
const jwt = () => `e30.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')}.sig`;
const scope = groupPdsScopes([audience], { club: [audience] });

function fakeClient(log) {
  return { async restore(actor) {
    log.push(['restore', actor]);
    return { did: actor,
      async getTokenInfo() { log.push(['tokenInfo', actor]); return { sub: actor, scope }; },
      async fetchHandler() { log.push(['mint', actor]); await new Promise(done => setTimeout(done, 5)); return Response.json({ token: jwt() }); } };
  } };
}

test('each MCP call restores the caller session again; one call shares one restore', async () => {
  const log = [];
  const client = fakeClient(log);
  const tokens = new Map();
  const credentialFor = () => pdsServiceAuth({ oauthClient: scopedPdsSessions({ clientFor: requestScopedClients(() => client) }),
    audiences: [audience], readMembers: true, readClubSpace: true, tokens });
  const method = 'org.atgrp.internal.listSpaceRecords';
  const call = credentialFor();
  await Promise.all([call({ actor: 'did:plc:a', audience, method }), call({ actor: 'did:plc:a', audience, method: 'org.atgrp.internal.listMembers' })]);
  assert.equal(log.filter(([kind]) => kind === 'restore').length, 1);
  // Concurrent reads by one actor share one service-token mint.
  assert.equal(log.filter(([kind]) => kind === 'mint').length, 2);
  // The next call restores and rechecks the grant again, even with a reusable token.
  log.length = 0;
  await credentialFor()({ actor: 'did:plc:a', audience, method });
  assert.deepEqual(log.map(([kind]) => kind).filter(kind => kind !== 'tokenInfo'), ['restore']);
  assert.ok(log.some(([kind]) => kind === 'tokenInfo'));
  // Another caller never receives the first caller's token or session.
  log.length = 0;
  const other = await credentialFor()({ actor: 'did:plc:b', audience, method });
  assert.deepEqual(log.map(([kind, actor]) => `${kind} ${actor}`).filter(entry => !entry.startsWith('tokenInfo')), ['restore did:plc:b', 'mint did:plc:b']);
  assert.ok(log.every(([, who]) => who === 'did:plc:b'));
  assert.ok(other);
});

test('a shared token mint that fails is not reused by the next read', async () => {
  let fail = true;
  let mints = 0;
  const oauthClient = { restore: async actor => ({ did: actor, getTokenInfo: async () => ({ sub: actor, scope }),
    async fetchHandler() { mints += 1; return fail ? new Response(null, { status: 500 }) : Response.json({ token: jwt() }); } }) };
  const credential = pdsServiceAuth({ oauthClient, audiences: [audience], readMembers: true, readClubSpace: true });
  const input = { actor: 'did:plc:a', audience, method: 'org.atgrp.internal.listMembers' };
  const results = await Promise.allSettled([credential(input), credential(input)]);
  assert.deepEqual(results.map(result => result.status), ['rejected', 'rejected']);
  assert.equal(mints, 1);
  fail = false;
  assert.ok(await credential(input));
  assert.equal(mints, 2);
});

const group = 'did:plc:club';
const actor = 'did:plc:reader';
const book = { uri: 'at://did:plc:catalog/buzz.bookhive.book/edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
  value: { $type: 'buzz.bookhive.book', title: 'Test edition', authors: 'Test author' } };
const plan = { $type: agendaCollection, book: { uri: book.uri, cid: book.cid }, meetingKey: '3n3ungtvsp2s3',
  section: { id: 'opening', name: 'Opening chapters' } };
const meetup = { $type: calendarEvent, startsAt: '2027-12-11T18:00:00-08:00', createdAt: '2026-12-07T01:00:00Z', name: 'Meetup' };

function agendaFixture({ member = true, plans = true, failEvents = false, failPlans = false } = {}) {
  const calls = [];
  const { space } = clubSpaceTarget(group, { schedule: true });
  const read = spaceClubAgenda({ actor, schedule: true, readBook: async () => book,
    membership: async () => { calls.push('membership'); return member ? { did: actor } : undefined; },
    records: async ({ collection }) => {
      calls.push(collection);
      if (collection === agendaCollection) {
        if (failPlans) throw Object.assign(new Error('plans'), { status: 502 });
        return plans ? [{ repo: group, uri: `${space}/${group}/${agendaCollection}/self`, value: plan }] : [];
      }
      if (failEvents) throw Object.assign(new Error('events'), { status: 503 });
      return [{ repo: group, uri: `${space}/${group}/${calendarEvent}/${plan.meetingKey}`, value: meetup }];
    } });
  return { read, calls };
}

test('the agenda reads both collections together only after live membership, keeping error order', async () => {
  const outsider = agendaFixture({ member: false });
  await assert.rejects(outsider.read(group), { status: 404 });
  assert.deepEqual(outsider.calls, ['membership']);

  const ok = agendaFixture();
  assert.equal((await ok.read(group)).club.current, 'opening');
  assert.equal(ok.calls[0], 'membership');

  // No plan: a failed calendar read is not needed, so the empty agenda still returns.
  assert.deepEqual(await agendaFixture({ plans: false, failEvents: true }).read(group), { list: [] });
  await assert.rejects(agendaFixture({ failEvents: true }).read(group), /events/);
  // Both failing: the agenda error is reported, as when it was read first.
  await assert.rejects(agendaFixture({ failPlans: true, failEvents: true }).read(group), /plans/);
});

test('a thread reads no Space records for non-members and reports agenda and section errors first', async () => {
  const reads = [];
  const thread = ({ member = true, agenda = async () => ({ club: { sections: [{ id: 'opening' }] } }), fail = false } = {}) =>
    spaceClubDiscussion({ actor, discussion: true, readAgenda: agenda,
      membership: async () => member ? { did: actor } : undefined,
      records: async ({ collection }) => { reads.push(collection); if (fail) throw new Error('records'); return []; } })(group, 'opening');
  await assert.rejects(thread({ member: false }), { status: 404 });
  assert.equal(reads.length, 0);
  await assert.rejects(thread({ fail: true, agenda: async () => { throw Object.assign(new Error('agenda'), { status: 502 }); } }), /agenda/);
  await assert.rejects(thread({ fail: true, agenda: async () => ({ club: { sections: [] } }) }), /Section unavailable/);
  await assert.rejects(thread({ fail: true }), /records/);
  assert.equal((await thread()).section.id, 'opening');
});

test('suggestion reads do not wait for the member session; writes still need it', async () => {
  let resolveSession;
  const session = new Promise(done => { resolveSession = done; });
  const service = spaceClubSuggestions({ actor, group, session, membership: async () => ({ did: actor }),
    members: async () => [actor], records: async () => [], canWriteSpace: async () => true });
  assert.deepEqual(await service.list(group), { suggestions: [] });
  resolveSession(undefined);
  const { space } = clubSpaceTarget(group, { discussion: true });
  await assert.rejects(service.withdraw(group, `${space}/${actor}/app.collectivesocial.group.suggestion/abc`), { status: 403 });
});

test('memberships read every Group Host in parallel and merge in host order', async () => {
  const hosts = ['one', 'two'].map(name => ({ origin: `https://${name}.example.test`, audience: `did:web:${name}.example.test#atgrp` }));
  let open = 0;
  let peak = 0;
  const directory = groupDirectory({ listings: new Map(), hosts, credential: async () => 'token', async fetch(url) {
    open += 1; peak = Math.max(peak, open);
    await new Promise(done => setTimeout(done, 10));
    open -= 1;
    if (url.host.startsWith('two')) return new Response(null, { status: 500 });
    return Response.json({ groups: [{ did: 'did:plc:first', handle: 'first.test' }] });
  } });
  const result = await directory.memberships({ subjectType: 'person', actor, scopes: ['collective:groups:read'] });
  assert.equal(peak, 2);
  assert.deepEqual(result, { groups: [{ id: 'did:plc:first', name: 'first.test', handle: 'first.test' }], incomplete: true });
});

test('a tool call may reuse its own viewer call token check, never another token', async () => {
  let clock = 1_800_000_000_000;
  let introspections = 0;
  const binding = mcpDirectoryBinding({ directory: { memberships: async grant => ({ groups: [], actor: grant.actor }) }, now: () => clock,
    authenticate: async authorization => {
      introspections += 1;
      const actor = authorization === 'Bearer one' ? 'did:plc:one' : 'did:plc:two';
      return { subjectType: 'person', actor, scopes: ['collective:mcp'], expiresAt: Math.floor(clock / 1000) + 3600 };
    } });
  const call = (operation, authorization, id) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp', authorization, ...(id && { [continuationHeader]: id }) },
    body: JSON.stringify({ operation, args: [] }) }));
  const viewer = await call('viewer', 'Bearer one');
  const id = viewer.headers.get(continuationHeader);
  assert.match(id, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(introspections, 1);
  assert.equal((await (await call('groups', 'Bearer one', id)).json()).actor, 'did:plc:one');
  assert.equal(introspections, 1);
  // A later viewer call always introspects, even when it presents one.
  await call('viewer', 'Bearer one', id);
  assert.equal(introspections, 2);
  // A different bearer token presenting it is introspected as itself.
  assert.equal((await (await call('groups', 'Bearer two', id)).json()).actor, 'did:plc:two');
  assert.equal(introspections, 3);
  // Only viewer calls hand one out, and it lapses after 15 s.
  assert.equal((await call('groups', 'Bearer one')).headers.get(continuationHeader), null);
  clock += 15_001;
  await call('groups', 'Bearer one', id);
  assert.equal(introspections, 5);
});

test('the latency harness: one session restore per call and fewer upstream calls', async () => {
  const { stdout } = await promisify(execFile)(process.execPath, ['scripts/mcp-latency-harness.mjs'],
    { env: { ...process.env, MCP_HARNESS_SCALE: '0.02' } });
  const { results } = JSON.parse(stdout);
  for (const [name, { calls }] of Object.entries(results)) {
    assert.equal(calls.store, 1, name);
    if (name.endsWith('warm')) assert.equal(calls.svcauth, undefined, name);
  }
  // The thread shares one live membership read between itself and its agenda.
  assert.equal(results['thread warm'].calls.grain, 5);
  assert.equal(results['agenda warm'].calls.bookPds, undefined);
});

function continuationBinding({ now = () => 1_800_000_000_000, ...options } = {}) {
  const seen = { introspections: 0 };
  const binding = mcpDirectoryBinding({ directory: { memberships: async () => ({ groups: [] }), discoverGroups: async () => ({ groups: [] }) }, now,
    authenticate: async () => {
      seen.introspections += 1;
      return { subjectType: 'person', actor: 'did:plc:one', scopes: ['collective:mcp'], expiresAt: Math.floor(now() / 1000) + 3600 };
    }, ...options });
  const call = (operation, id, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp', authorization: 'Bearer one', ...(id && { [continuationHeader]: id }) },
    body: JSON.stringify({ operation, args }) }));
  return { seen, call };
}

test('a continuation serves exactly one tool call', async () => {
  const { seen, call } = continuationBinding();
  const id = (await call('viewer')).headers.get(continuationHeader);
  assert.equal((await call('groups', id)).status, 200);
  assert.equal(seen.introspections, 1);
  // Replay of the same continuation re-introspects.
  assert.equal((await call('groups', id)).status, 200);
  assert.equal(seen.introspections, 2);

  // Two concurrent tool calls with one continuation: one reuses it, the other introspects.
  const next = (await call('viewer')).headers.get(continuationHeader);
  assert.equal(seen.introspections, 3);
  const both = await Promise.all([call('groups', next), call('groups', next)]);
  assert.deepEqual(both.map(response => response.status), [200, 200]);
  assert.equal(seen.introspections, 4);
});

test('a continuation that expires during its token check introspects', async () => {
  let clock = 1_800_000_000_000;
  let jump = false;
  const { seen, call } = continuationBinding({ now: () => {
    const value = clock;
    // The first clock read in the check passes; the read after the digest is past expiry.
    if (jump) { jump = false; clock += 15_001; }
    return value;
  } });
  const id = (await call('viewer')).headers.get(continuationHeader);
  jump = true;
  await call('groups', id);
  assert.equal(seen.introspections, 2);
});

test('viewer, discovery and unrelated calls restore no session and mint no token for club reads', async () => {
  const { mcpClubServices } = await import('../src/mcp-club.mjs');
  const spy = { restores: 0, mints: 0 };
  const clientFor = () => ({ async restore(did) { spy.restores += 1;
    return { did, getTokenInfo: async () => ({ sub: did, scope }), async fetchHandler() { spy.mints += 1; return Response.json({ token: jwt() }); } }; } });
  const host = { origin: 'https://groups.example.test', audience };
  const services = mcpClubServices({ group, host, schedule: true, audiences: [audience], clientFor, readBook: async () => book,
    fetch: async () => { throw new Error('no network'); }, discussion: true, discussionWrite: true, suggestions: true });
  const { discussionReadScope, discussionWriteScope, clubAgendaScope, suggestionsReadScope } = await import('../src/mcp-directory-binding.mjs');
  const binding = mcpDirectoryBinding({ ...services, directory: { memberships: async () => ({ groups: [] }), discoverGroups: async () => ({ groups: [] }) },
    authenticate: async () => ({ subjectType: 'person', actor, scopes: ['collective:mcp', 'collective:groups:read', clubAgendaScope,
      discussionReadScope, discussionWriteScope, suggestionsReadScope], expiresAt: Math.floor(Date.now() / 1000) + 3600 }) });
  const call = (operation, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp', authorization: 'Bearer one' }, body: JSON.stringify({ operation, args }) }));
  // MCP initialize and tools/list make only the viewer call.
  const viewer = await (await call('viewer')).json();
  assert.ok(viewer.mcpTools.includes('collective_discussion'));
  assert.equal((await call('discoverGroups', [{}])).status, 200);
  assert.equal((await call('groups')).status, 200);
  // Building suggestion readers restores nothing either.
  await services.clubSuggestions({ actor });
  assert.deepEqual(spy, { restores: 0, mints: 0 });
});

test('the shared service-token cache drops expired entries and stays under its cap', async () => {
  const { maxServiceTokens } = await import('../src/pds-service-auth.mjs');
  const tokens = new Map();
  for (let index = 0; index < maxServiceTokens + 50; index += 1) {
    tokens.set(`stale ${index}`, { token: 't', until: Date.now() - 1 });
  }
  tokens.set('live', { token: 't', until: Date.now() + 30_000 });
  const oauthClient = { restore: async did => ({ did, getTokenInfo: async () => ({ sub: did, scope }),
    fetchHandler: async () => Response.json({ token: jwt() }) }) };
  const credential = pdsServiceAuth({ oauthClient, audiences: [audience], readMembers: true, tokens });
  await credential({ actor: 'did:plc:a', audience, method: 'org.atgrp.internal.listMembers' });
  assert.deepEqual([...tokens.keys()], ['live', `did:plc:a ${audience} org.atgrp.internal.listMembers`]);
  // Reuse never outlives the token: it ends 15 s before its 60 s expiry.
  const entry = tokens.get(`did:plc:a ${audience} org.atgrp.internal.listMembers`);
  assert.ok(entry.until <= Date.now() + 45_000);

  tokens.clear();
  for (let index = 0; index < maxServiceTokens; index += 1) tokens.set(`live ${index}`, { token: 't', until: Date.now() + 30_000 });
  await credential({ actor: 'did:plc:b', audience, method: 'org.atgrp.internal.listMembers' });
  assert.ok(tokens.size <= maxServiceTokens);
  assert.equal(tokens.has('live 0'), false);
  assert.ok(tokens.has(`did:plc:b ${audience} org.atgrp.internal.listMembers`));
});

test('in-flight mints never grow the shared token cache past its cap', async () => {
  const { maxServiceTokens } = await import('../src/pds-service-auth.mjs');
  const tokens = new Map();
  const stalled = new Promise(() => {});
  for (let index = 0; index < maxServiceTokens; index += 1) tokens.set(`pending ${index}`, { pending: stalled, until: 0 });
  const oauthClient = { restore: async did => ({ did, getTokenInfo: async () => ({ sub: did, scope }),
    fetchHandler: async () => Response.json({ token: jwt() }) }) };
  const credential = pdsServiceAuth({ oauthClient, audiences: [audience], readMembers: true, tokens });
  assert.ok(await credential({ actor: 'did:plc:c', audience, method: 'org.atgrp.internal.listMembers' }));
  assert.equal(tokens.size, maxServiceTokens);
});

test('concurrent viewer calls keep the continuation map under its cap', async () => {
  const { seen, call } = continuationBinding();
  const ids = (await Promise.all(Array.from({ length: 5100 }, () => call('viewer')))).map(response => response.headers.get(continuationHeader));
  // The oldest were evicted: using the first id introspects, the last is still valid.
  await call('groups', ids[0]);
  assert.equal(seen.introspections, 5101);
  await call('groups', ids.at(-1));
  assert.equal(seen.introspections, 5101);
});

test('a tool call by group handle: resolveGroup introspects, only the tool call consumes the continuation', async () => {
  const { liveService } = await import('../src/service.mjs');
  const { mcp } = await import('../src/mcp.mjs');
  const { clubAgendaScope } = await import('../src/mcp-directory-binding.mjs');
  const groupDidValue = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  const seen = { introspections: 0, operations: [] };
  const binding = mcpDirectoryBinding({
    directory: { verifiedGroup: async did => ({ id: did, handle: 'club.example.test' }) },
    resolveGroupHandle: async () => groupDidValue,
    clubAgenda: async ({ group: target }) => ({ list: [], club: { id: target } }),
    authenticate: async () => { seen.introspections += 1;
      return { subjectType: 'person', actor, scopes: ['collective:mcp', clubAgendaScope], expiresAt: Math.floor(Date.now() / 1000) + 3600 }; } });
  const env = { GROUPS: { async fetch(url, init) {
    const request = new Request(url, init);
    const { operation } = await request.clone().json();
    seen.operations.push([operation, request.headers.has(continuationHeader)]);
    return binding.fetch(request);
  } } };
  const resource = { metadata: { resource: 'https://app.test/mcp', authorization_servers: ['https://issuer.test/'], scopes_supported: ['collective:mcp'] } };
  const toolCall = group => new Request('https://app.test/mcp', { method: 'POST',
    headers: { authorization: 'Bearer one', 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'collective_group', arguments: { group } } }) });
  async function run(group) {
    const request = toolCall(group);
    const response = await mcp(request, await liveService(env, request, 'mcp', resource));
    return (await response.json()).result;
  }

  const byHandle = await run('club.example.test');
  assert.equal(byHandle.structuredContent.club.id, groupDidValue);
  // viewer (introspects) → resolveGroup (introspects, continuation untouched) → group (consumes it).
  assert.deepEqual(seen.operations, [['viewer', false], ['resolveGroup', true], ['group', true]]);
  assert.equal(seen.introspections, 2);

  seen.introspections = 0;
  seen.operations.length = 0;
  const byDid = await run(groupDidValue);
  assert.equal(byDid.structuredContent.club.id, groupDidValue);
  assert.deepEqual(seen.operations, [['viewer', false], ['group', true]]);
  assert.equal(seen.introspections, 1);
});

test('after the tool call consumes a continuation, any further operation re-introspects', async () => {
  const seen = { introspections: 0 };
  const binding = mcpDirectoryBinding({ directory: { memberships: async () => ({ groups: [] }), verifiedGroup: async did => ({ id: did, handle: 'club.example.test' }) },
    resolveGroupHandle: async () => 'did:plc:club',
    authenticate: async () => { seen.introspections += 1;
      return { subjectType: 'person', actor, scopes: ['collective:mcp', 'collective:groups:read'], expiresAt: Math.floor(Date.now() / 1000) + 3600 }; } });
  const call = (operation, id, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp', authorization: 'Bearer one', ...(id && { [continuationHeader]: id }) },
    body: JSON.stringify({ operation, args }) }));
  const id = (await call('viewer')).headers.get(continuationHeader);
  assert.equal((await call('resolveGroup', id, ['club.example.test'])).status, 200);
  assert.equal(seen.introspections, 2);
  assert.equal((await call('groups', id)).status, 200);
  assert.equal(seen.introspections, 2);
  assert.equal((await call('groups', id)).status, 200);
  assert.equal((await call('resolveGroup', id, ['club.example.test'])).status, 200);
  assert.equal(seen.introspections, 4);
});
