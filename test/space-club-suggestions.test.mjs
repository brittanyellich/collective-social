import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { clubSuggestionCollection, spaceClubSuggestions, suggestionScope } from '../src/space-club-suggestions.mjs';

const group = 'did:plc:club';
const actor = 'did:plc:member';
const other = 'did:plc:other';
const left = 'did:plc:left';
const { space } = clubSpaceTarget(group, { discussion: true });
const book = { kind: 'book', uri: 'at://did:plc:catalog/buzz.bookhive.book/example' };
const at = (repo, key, value) => ({ repo, uri: `${space}/${repo}/${clubSuggestionCollection}/${key}`,
  value: { $type: clubSuggestionCollection, createdAt: '2026-12-15T10:00:00.000Z', ...value } });

function fixture({ scope = [suggestionScope(group, 'create'), suggestionScope(group, 'delete')], allowed = true, lose = false } = {}) {
  const rows = [at(other, 'a', { item: book, note: 'Short' }), at(left, 'b', { item: book }),
    at(other, 'bad', { item: { kind: 'link', url: 'http://insecure.test', title: 'x' } }),
    { ...at(other, 'c', { item: book }), uri: `${clubSpaceTarget(group).space}/${other}/${clubSuggestionCollection}/c` }];
  const calls = [];
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope: scope.join(' ') }),
    async fetchHandler(path, init) {
      const body = JSON.parse(init.body);
      calls.push(path);
      assert.equal(body.repo, actor);
      assert.equal(body.space, space);
      assert.equal(body.collection, clubSuggestionCollection);
      const uri = `${space}/${actor}/${clubSuggestionCollection}/${body.rkey}`;
      if (path.endsWith('createRecord')) rows.push({ repo: actor, uri, value: body.record });
      else rows.splice(rows.findIndex(row => row.uri === uri), 1);
      if (lose) throw new Error('Lost response');
      return Response.json({ uri, cid: 'bafy' });
    } };
  const service = (who = actor) => spaceClubSuggestions({ actor: who, group, session,
    membership: async ({ actor: did }) => [actor, other].includes(did) ? { did, roles: ['member'] } : undefined,
    members: async () => [actor, other],
    records: async ({ space: requested, uri }) => {
      assert.equal(requested, space);
      return rows.filter(row => !uri || row.uri === uri);
    },
    canWriteSpace: async ({ collection }) => allowed && collection === clubSuggestionCollection });
  return { rows, calls, service };
}

test('the merged view shows valid suggestions from current members only', async () => {
  const { service } = fixture();
  const { suggestions } = await service().list(group);
  assert.deepEqual(suggestions.map(row => [row.actor, row.note, row.mine]), [[other, 'Short', false]]);
  await assert.rejects(service(left).list(group), { status: 404 });
  await assert.rejects(service().list('did:plc:elsewhere'), { status: 404 });
});

test('members suggest into their own repo, retries keep one record, and they can withdraw', async () => {
  const { rows, calls, service } = fixture({ lose: true });
  const input = { source: book, note: 'Read this', requestId: 'suggest-0001' };
  const { uri } = await service().suggest(group, input);
  assert.ok(uri.startsWith(`${space}/${actor}/`));
  assert.deepEqual(await service().suggest(group, input), { uri, saved: true, existing: true, clubIndex: 'confirmed',
    message: 'Already saved and visible in the club index you read from; nothing new was written.' });
  assert.equal(calls.length, 1);
  await assert.rejects(service().suggest(group, { ...input, note: 'Different' }), { status: 409 });
  assert.equal((await service().list(group)).suggestions.find(row => row.mine).note, 'Read this');
  await assert.rejects(service().withdraw(group, rows[0].uri), { status: 404 });
  // A lost delete reply is unknown even if the index no longer shows the row.
  await assert.rejects(service().withdraw(group, uri), { status: 502 });
  assert.equal(rows.some(row => row.uri === uri), false);
});

test('writes need the member grant, the Space policy and membership', async () => {
  const input = { source: { kind: 'link', url: 'https://example.org/', title: 'Example' }, requestId: 'suggest-0002' };
  await assert.rejects(fixture({ scope: [] }).service().suggest(group, input), { status: 403 });
  await assert.rejects(fixture({ scope: [suggestionScope(group, 'create')] }).service().withdraw(group,
    `${space}/${actor}/${clubSuggestionCollection}/x`), { status: 403 });
  await assert.rejects(fixture({ allowed: false }).service().suggest(group, input), { status: 403 });
  await assert.rejects(fixture().service(left).suggest(group, input), { status: 404 });
  await assert.rejects(fixture().service().suggest(group, { ...input, source: { kind: 'link', url: 'http://x.test', title: 'x' } }));
  assert.match(suggestionScope(group, 'create'), /skey=book-club-discussion&collection=app.collectivesocial.group.suggestion&action=create$/);
});

test('MCP suggestion read and write scopes are separate', async () => {
  const { mcpDirectoryBinding, suggestionsReadScope, suggestionsWriteScope } = await import('../src/mcp-directory-binding.mjs');
  let scopes = ['collective:mcp', suggestionsReadScope];
  const writes = [];
  const binding = mcpDirectoryBinding({ directory: {},
    authenticate: async () => ({ actor, subjectType: 'person', scopes }),
    clubSuggestions: async grant => ({ list: async () => ({ suggestions: [], actor: grant.actor }),
      suggest: async (...args) => { writes.push(args); return { uri: 'x' }; }, withdraw: async () => ({ withdrawn: true }) }),
  });
  const call = (operation, args) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp' }, body: JSON.stringify({ operation, args }),
  }));
  const tools = async () => (await (await call('viewer', [])).json()).mcpTools;
  assert.ok((await tools()).includes('collective_suggestions'));
  assert.equal((await tools()).includes('collective_suggest'), false);
  assert.deepEqual(await (await call('suggestions', [group])).json(), { suggestions: [], actor });
  assert.equal((await call('suggest', [group, {}])).status, 403);
  scopes = ['collective:mcp', suggestionsWriteScope];
  assert.equal((await call('suggest', [group, {}])).status, 403);
  scopes.push(suggestionsReadScope);
  assert.equal((await call('suggest', [group])).status, 400);
  assert.deepEqual(await (await call('suggest', [group, { a: 1 }])).json(), { uri: 'x' });
  assert.deepEqual(await (await call('withdrawSuggestion', [group, 'ref'])).json(), { withdrawn: true });
  assert.equal(writes.length, 1);
});

// space.deleteRecord (atproto 941254a, lexicons/com/atproto/space/deleteRecord.json,
// packages/pds/src/api/com/atproto/space/deleteRecord.ts:47-59) is idempotent and
// answers {} whether or not the record existed; its output schema has no properties.
function withdrawFixture(reply, { indexed = [] } = {}) {
  const calls = [];
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope: suggestionScope(group, 'delete') }),
    async fetchHandler(path, init) { calls.push([path, JSON.parse(init.body)]); return reply(); } };
  const service = spaceClubSuggestions({ actor, group, session,
    membership: async ({ actor: did }) => ({ did, roles: ['member'] }), members: async () => [actor],
    records: async ({ uri }) => indexed.filter(row => !uri || row.uri === uri), canWriteSpace: async () => true });
  return { calls, service };
}
const mine = `${space}/${actor}/${clubSuggestionCollection}/abc`;

test('withdraw always asks the member PDS, even when the index has no row', async () => {
  const { calls, service } = withdrawFixture(() => Response.json({}));
  assert.deepEqual(await service.withdraw(group, mine), { withdrawn: true });
  assert.deepEqual(calls, [['/xrpc/com.atproto.space.deleteRecord',
    { repo: actor, space, collection: clubSuggestionCollection, rkey: 'abc' }]]);
});

test('withdraw is never confirmed by a lost, denied, failed or malformed PDS reply', async () => {
  for (const [reply, status] of [[() => { throw new Error('timeout'); }, 502], [() => new Response(null, { status: 401 }), 403],
    [() => new Response(null, { status: 403 }), 403], [() => Response.json({ error: 'SpaceNotFound' }, { status: 400 }), 502],
    [() => new Response(null, { status: 500 }), 502], [() => new Response('nope'), 502], [() => Response.json([]), 502], [() => Response.json(null), 502],
    [() => Response.json({ error: 'X' }), 502], [() => Response.json({ commit: {} }), 502]]) {
    await assert.rejects(withdrawFixture(reply).service.withdraw(group, mine), { status });
  }
});

test('a stale index row after an acked delete does not undo the withdrawal or trigger another delete', async () => {
  const indexed = [at(actor, 'abc', { item: book })];
  const { calls, service } = withdrawFixture(() => Response.json({}), { indexed });
  assert.deepEqual(await service.withdraw(group, mine), { withdrawn: true });
  assert.equal(calls.length, 1);
  // The index catches up on its own; until then the merged view may still list it.
  assert.equal((await service.list(group)).suggestions.length, 1);
});

test('refs outside the caller repo, Space or collection are rejected before any PDS call', async () => {
  const { calls, service } = withdrawFixture(() => Response.json({}));
  for (const ref of [`${space}/${other}/${clubSuggestionCollection}/abc`,
    `${clubSpaceTarget(group).space}/${actor}/${clubSuggestionCollection}/abc`,
    `${space}/${actor}/app.collectivesocial.group.response/abc`, `${mine}/../x`]) {
    await assert.rejects(service.withdraw(group, ref), { status: 404 });
  }
  assert.equal(calls.length, 0);
});

test('a create ack without a CID and no index row is an error, and nothing is written twice', async () => {
  const calls = [];
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope: suggestionScope(group, 'create') }),
    async fetchHandler(path, init) {
      calls.push(path);
      return Response.json({ uri: `${space}/${actor}/${clubSuggestionCollection}/${JSON.parse(init.body).rkey}` });
    } };
  const service = spaceClubSuggestions({ actor, group, session, membership: async ({ actor: did }) => ({ did, roles: ['member'] }),
    members: async () => [actor], records: async () => [], canWriteSpace: async () => true });
  const input = { source: { kind: 'link', url: 'https://example.org/big-magic', title: 'Big Magic' }, requestId: 'suggest-nocid' };
  await assert.rejects(service.suggest(group, input), { status: 502 });
  assert.deepEqual(calls, ['/xrpc/com.atproto.space.createRecord']);
});
