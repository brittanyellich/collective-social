import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../src/worker.mjs';
import { shelvesView } from '../src/view.mjs';
import { searchBooks } from '../src/bookhive-search.mjs';
import { catalogBook, catalogBookUri, catalogHiveId, resetCatalogOrigin } from '../src/book-cover.mjs';
import { addToShelf } from '../src/book-shelf.mjs';
import { browserSessions } from '../src/browser-session.mjs';
import { openIssuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';
import { bookShelfScope, browserPdsScopes, groupPdsScopes } from '../src/pds-service-auth.mjs';
import { listSource } from '../src/group-list.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { clubSuggestionCollection, spaceClubSuggestions, suggestionScope } from '../src/space-club-suggestions.mjs';

const catalogDid = 'did:plc:enu2j5xjlqsjaylv3du4myh4';
const hiveId = 'bk_GUShjG8U9l93XqIrGiKV';
const actor = 'did:plc:reader';
const dune = { hiveId, uri: catalogBookUri(hiveId), title: 'Dune', authors: 'Frank Herbert' };
const catalog = async id => id === hiveId ? dune : undefined;

test('book search sends only the query upstream, never follows redirects and caps results', async () => {
  const calls = [];
  const books = Array.from({ length: 20 }, (_, index) => ({ id: `bk_${index}`, title: `Book ${index}`, authors: 'A' }));
  const fetch = async (url, init) => {
    calls.push([String(url), init]);
    return Response.json({ books: [{ id: 'bk_0', title: 'Dup', authors: 'A' }, ...books, { id: '../x', title: 'Bad' }, { id: 'bk_y' }] });
  };
  const results = await searchBooks('  dune   herbert ', { fetch });
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, 'https://bookhive.buzz/xrpc/buzz.bookhive.searchBooks');
  assert.deepEqual([...parsed.searchParams.keys()], ['q', 'limit']);
  assert.equal(parsed.searchParams.get('q'), 'dune herbert');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers, undefined);
  assert.equal(results.length, 12);
  assert.deepEqual(results[0], { hiveId: 'bk_0', title: 'Dup', authors: 'A', cover: '/covers/bk_0' });
  assert.equal(new Set(results.map(book => book.hiveId)).size, 12);
  assert.deepEqual(await searchBooks('x', { fetch }), []);
  assert.deepEqual(await searchBooks('a'.repeat(101), { fetch }), []);
  assert.equal(calls.length, 1);
  await assert.rejects(searchBooks('dune', { fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }) }));
  await assert.rejects(searchBooks('dune', { fetch: async () => new Response('x'.repeat(600_000)) }));
});

test('catalog books are read from the canonical catalog repo and must match the hiveId', async t => {
  resetCatalogOrigin();
  t.after(resetCatalogOrigin);
  let value = { $type: 'buzz.bookhive.catalogBook', id: hiveId, title: 'Dune', authors: 'Frank Herbert' };
  let uri = `at://${catalogDid}/buzz.bookhive.catalogBook/${hiveId}`;
  const fetch = async url => {
    url = String(url);
    if (url === 'https://plc.directory/' + catalogDid) return Response.json({ id: catalogDid, service: [{ id: '#atproto_pds', serviceEndpoint: 'https://catalog.test' }] });
    const parsed = new URL(url);
    assert.equal(parsed.origin, 'https://catalog.test');
    assert.equal(parsed.searchParams.get('repo'), catalogDid);
    assert.equal(parsed.searchParams.get('collection'), 'buzz.bookhive.catalogBook');
    return Response.json({ uri, value });
  };
  assert.deepEqual(await catalogBook(hiveId, { fetch }), dune);
  assert.equal(await catalogBook('not-a-hive-id', { fetch }), undefined);
  value = { ...value, id: 'bk_other' };
  assert.equal(await catalogBook(hiveId, { fetch }), undefined);
  value = { ...value, id: hiveId, $type: 'buzz.bookhive.book' };
  assert.equal(await catalogBook(hiveId, { fetch }), undefined);
  value = { ...value, $type: 'buzz.bookhive.catalogBook' };
  uri = `at://did:plc:someoneelse/buzz.bookhive.catalogBook/${hiveId}`;
  assert.equal(await catalogBook(hiveId, { fetch }), undefined);
});

function library({ scope = bookShelfScope, lose = false, records = [] } = {}) {
  const writes = [];
  let next = 1;
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope: `atproto ${scope}` }),
    async fetchHandler(path, init) {
      if (path.startsWith('/xrpc/com.atproto.repo.listRecords?')) {
        const params = new URLSearchParams(path.split('?')[1]);
        assert.equal(params.get('repo'), actor);
        assert.equal(params.get('collection'), 'buzz.bookhive.book');
        return Response.json({ records });
      }
      const body = JSON.parse(init.body);
      writes.push([path.split('.').at(-1), body]);
      assert.equal(body.repo, actor);
      assert.equal(body.collection, 'buzz.bookhive.book');
      if (path.endsWith('createRecord')) {
        const uri = `at://${actor}/buzz.bookhive.book/3k${next++}`;
        records.push({ uri, cid: 'cid' + next, value: body.record });
      } else {
        const row = records.find(item => item.uri.endsWith('/' + body.rkey));
        if (row.cid !== body.swapRecord) return new Response(null, { status: 400 });
        Object.assign(row, { value: body.record, cid: 'cid' + next++ });
      }
      if (lose) throw new Error('Lost response');
      return Response.json({ uri: records.at(-1).uri, cid: 'x' });
    } };
  return { session, writes, records };
}

test('adding creates one record with catalog fields; adding again moves it with swapRecord', async () => {
  const { session, writes, records } = library();
  const add = status => addToShelf({ actor, session, intent: { hiveId, status }, catalogBook: catalog, now: () => '2026-12-16T00:00:00.000Z' });
  assert.equal((await add('wantToRead')).action, 'created');
  assert.deepEqual(records[0].value, { $type: 'buzz.bookhive.book', title: 'Dune', authors: 'Frank Herbert', hiveId,
    status: 'buzz.bookhive.defs#wantToRead', createdAt: '2026-12-16T00:00:00.000Z' });
  const cid = records[0].cid;
  assert.equal((await add('reading')).action, 'moved');
  assert.equal((await add('reading')).action, 'unchanged');
  assert.equal(records.length, 1);
  assert.equal(records[0].value.status, 'buzz.bookhive.defs#reading');
  assert.deepEqual(writes.map(([method]) => method), ['createRecord', 'putRecord']);
  assert.equal(writes[1][1].swapRecord, cid);
  await assert.rejects(addToShelf({ actor, session, intent: { hiveId: 'bk_missing', status: 'reading' }, catalogBook: catalog }), { status: 404 });
  await assert.rejects(addToShelf({ actor, session, intent: { hiveId, status: 'deleted' }, catalogBook: catalog }), { status: 400 });
});

test('a retried add after a lost response does not duplicate the book', async () => {
  const { session, writes, records } = library({ lose: true });
  const intent = { hiveId, status: 'finished' };
  assert.equal((await addToShelf({ actor, session, intent, catalogBook: catalog })).action, 'created');
  assert.equal((await addToShelf({ actor, session, intent, catalogBook: catalog })).action, 'unchanged');
  assert.equal(records.length, 1);
  assert.equal(writes.length, 1);
});

test('shelf writes need the BookHive repo scope', async () => {
  const { session, writes } = library({ scope: 'rpc:org.atgrp.internal.getActorGroups?aud=did%3Aplc%3Ahost%23svc' });
  await assert.rejects(addToShelf({ actor, session, intent: { hiveId, status: 'reading' }, catalogBook: catalog }), { status: 403 });
  assert.equal(writes.length, 0);
});

test('the base browser scope asks for BookHive create and update only; MCP scopes do not', () => {
  assert.equal(bookShelfScope, 'repo:buzz.bookhive.book?action=create&action=update');
  const audiences = ['did:web:groups.test#atgrp'];
  const browser = browserPdsScopes(audiences).split(' ');
  assert.equal(browser.filter(scope => scope.startsWith('repo:')).join(' '), bookShelfScope);
  assert.doesNotMatch(browserPdsScopes(audiences), /action=delete|repo:\*/);
  assert.doesNotMatch(groupPdsScopes(audiences, { memberships: true, club: audiences }), /repo:/);
});

function sessionFixture(t, { granted }) {
  const directory = mkdtempSync(join(tmpdir(), 'collective-shelf-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const storage = openIssuerStorage(join(directory, 'state.sqlite'));
  t.after(() => storage.close());
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const store = kind => oauthStore({ storage, secret, clientId: 'https://issuer.test/browser/atproto/client.json', kind });
  const origin = 'https://browser.test';
  const scope = 'atproto ' + bookShelfScope;
  const state = { granted, callbackActor: actor, tokenSub: undefined, authorized: [] };
  const fixture = library();
  const session = did => ({ ...fixture.session, did,
    getTokenInfo: async () => ({ sub: state.tokenSub ?? did, scope: state.granted ? scope : 'atproto' }),
    fetchHandler: (path, init) => path === '/xrpc/com.atproto.server.getSession'
      ? Response.json({ did, handle: 'reader.test' }) : fixture.session.fetchHandler(path, init) });
  const handle = browserSessions({ origin, attempts: store('browser-attempt'), sessions: store('browser-session'), scope,
    resolveAccountId: async () => actor, read: { forget() {} }, shelf: { catalogBook: catalog },
    client: { restore: async did => session(did) },
    clientFor: ({ attempt }) => ({
      authorize: async (did, options) => {
        state.authorized.push([did, options.scope]);
        return new URL('https://pds.test/authorize?request_uri=opaque');
      },
      callback: async () => { if (state.deny) throw new Error('access_denied'); state.granted = true; return { state: attempt, session: session(state.callbackActor) }; },
    }) });
  const form = (path, body, cookie) => handle(new Request(origin + path, { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded', ...(cookie && { cookie }) }, body: new URLSearchParams(body) }));
  const get = (path, cookie) => handle(new Request(origin + path, { headers: { ...(cookie && { cookie }) } }));
  return { state, fixture, form, get, handle };
}

async function signIn({ state, form, get }) {
  const login = await form('/browser/login', { account: 'reader.test' });
  const attempt = login.headers.getSetCookie()[0].split(';')[0];
  const done = await get('/browser/callback?state=x', attempt);
  state.granted = false;
  return done.headers.getSetCookie()[0].split(';')[0];
}

const cookieOf = response => response.headers.getSetCookie().filter(value => !/=;/.test(value)).map(value => value.split(';')[0]);

async function beginConsent(env, browserCookie, status = 'reading') {
  const begin = await env.form('/browser/shelves/add', { hiveId, status }, browserCookie);
  assert.equal(begin.status, 303);
  assert.equal(begin.headers.get('location'), '/shelves/approve');
  assert.equal(env.state.authorized.length, 1, 'no OAuth redirect before the interstitial');
  const consent = cookieOf(begin)[0];
  assert.doesNotMatch(consent, /bk_|reading|at:/);
  const cookies = [browserCookie, consent].join('; ');
  const pending = await env.get('/browser/shelves/consent', cookies);
  assert.deepEqual(await pending.json(), { hiveId, status, title: 'Dune' });
  return cookies;
}

test('an old session sees the interstitial, approves once, and the pending add runs for the same reader', async t => {
  const env = sessionFixture(t, { granted: true });
  const browserCookie = await signIn(env);
  const cookies = await beginConsent(env, browserCookie);
  assert.equal(env.fixture.records.length, 0);
  const go = await env.form('/browser/shelves/consent?action=continue', {}, cookies);
  const location = go.headers.get('location');
  assert.equal(location, 'https://pds.test/authorize?request_uri=opaque');
  assert.doesNotMatch(location, /bk_|at:|reading/);
  assert.deepEqual(env.state.authorized.at(-1), [actor, 'atproto ' + bookShelfScope]);
  assert.equal((await env.form('/browser/shelves/consent?action=continue', {}, cookies)).headers.get('location'), '/shelves');
  const attempt = cookieOf(go)[0];
  const done = await env.get('/browser/callback?state=x', [browserCookie, attempt].join('; '));
  assert.equal(done.headers.get('location'), '/shelves?book=created');
  assert.equal(env.fixture.records.length, 1);
  assert.equal(env.fixture.records[0].value.status, 'buzz.bookhive.defs#reading');
  const replay = await env.get('/browser/callback?state=x', [browserCookie, attempt].join('; '));
  assert.match(replay.headers.get('location'), /signin=failed/);
  assert.equal(env.fixture.writes.length, 1);
  const newCookie = done.headers.getSetCookie()[0].split(';')[0];
  const move = await env.form('/browser/shelves/add', { hiveId, status: 'finished' }, newCookie);
  assert.equal(move.headers.get('location'), '/shelves?book=moved');
  assert.equal(env.fixture.records.length, 1);
  assert.equal(env.fixture.records[0].value.status, 'buzz.bookhive.defs#finished');
});

test('cancelling or refusing approval discards the pending add and keeps the session', async t => {
  const env = sessionFixture(t, { granted: true });
  const browserCookie = await signIn(env);
  let cookies = await beginConsent(env, browserCookie);
  assert.equal((await env.form('/browser/shelves/consent?action=cancel', {}, cookies)).headers.get('location'), '/shelves?book=cancelled');
  assert.equal((await env.get('/browser/shelves/consent', cookies)).status, 404);
  assert.equal(env.state.authorized.length, 1);
  env.state.authorized.length = 1;
  const again = await env.form('/browser/shelves/add', { hiveId, status: 'reading' }, browserCookie);
  cookies = [browserCookie, cookieOf(again)[0]].join('; ');
  const go = await env.form('/browser/shelves/consent?action=continue', {}, cookies);
  env.state.deny = true;
  const done = await env.get('/browser/callback?state=x&error=access_denied', [browserCookie, cookieOf(go)[0]].join('; '));
  assert.equal(done.headers.get('location'), '/shelves?book=declined');
  assert.equal(env.fixture.writes.length, 0);
  assert.equal((await env.get('/browser/session', browserCookie)).status === 401, false, 'session intact');
  assert.equal((await env.form('/browser/shelves/add', { hiveId, status: 'reading' }, browserCookie)).headers.get('location'), '/shelves/approve');
});

test('re-consent by a different account does not run the pending add', async t => {
  const env = sessionFixture(t, { granted: true });
  const browserCookie = await signIn(env);
  const cookies = await beginConsent(env, browserCookie);
  const go = await env.form('/browser/shelves/consent?action=continue', {}, cookies);
  env.state.callbackActor = 'did:plc:someoneelse';
  const done = await env.get('/browser/callback?state=x', [browserCookie, cookieOf(go)[0]].join('; '));
  assert.equal(done.headers.get('location'), '/shelves?book=other-account');
  assert.equal(done.headers.getSetCookie().some(c => c.startsWith('collective_session=')), false, 'old session cookie untouched');
  assert.equal(env.fixture.writes.length, 0);
  // The old session is still the same reader.
  const still = await env.get('/browser/session', browserCookie);
  assert.equal(still.status, 200);
  assert.equal((await still.json()).id, actor);
  // A token whose sub differs from the session DID is treated the same way.
  env.state.callbackActor = actor;
  env.state.tokenSub = 'did:plc:someoneelse';
  env.state.granted = false;
  env.state.authorized.length = 1;
  const again = await beginConsent(env, browserCookie);
  const go2 = await env.form('/browser/shelves/consent?action=continue', {}, again);
  assert.equal((await env.get('/browser/callback?state=x', [browserCookie, cookieOf(go2)[0]].join('; '))).headers.get('location'), '/shelves?book=other-account');
  assert.equal(env.fixture.writes.length, 0);
  env.state.tokenSub = undefined;
  assert.equal((await env.form('/browser/shelves/add', { hiveId: '../x', status: 'reading' }, browserCookie)).status, 400);
  assert.equal((await env.form('/browser/shelves/add', { hiveId, status: 'reading' })).status, 401);
});

test('authenticated shelf and suggestion posts from another origin are rejected', async t => {
  const env = sessionFixture(t, { granted: true });
  const browserCookie = await signIn(env);
  for (const path of ['/browser/shelves/add', '/browser/suggestions?group=did%3Aplc%3Aclub&action=suggest', '/browser/shelves/consent?action=continue']) {
    const response = await env.handle(new Request('https://browser.test' + path, { method: 'POST',
      headers: { origin: 'https://evil.test', cookie: browserCookie, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ hiveId, status: 'reading', kind: 'book', requestId: 'suggest-0001' }) }));
    assert.equal(response.status, 403, path);
  }
  assert.equal(env.fixture.writes.length, 0);
});

test('a lost create response is found on reread and the shelves view shows the book on the right shelf', async () => {
  const { session, writes, records } = library({ lose: true });
  const shelvesPage = () => shelvesView({ name: 'Reader' }, { statuses: records.map(row => ({ uri: row.uri, value: row.value })), shelves: [] });
  const shelfOf = page => [...page.matchAll(/<section class="panel shelf"><h3>([^<]+) <small>(\d+)<\/small>/g)].filter(m => m[2] !== '0').map(m => m[1].trim());
  await assert.doesNotReject(addToShelf({ actor, session, intent: { hiveId, status: 'wantToRead' }, catalogBook: catalog }));
  assert.equal((await addToShelf({ actor, session, intent: { hiveId, status: 'wantToRead' }, catalogBook: catalog })).action, 'unchanged');
  assert.equal(records.length, 1);
  assert.deepEqual(shelfOf(shelvesPage()), ['Want to read']);
  assert.match(shelvesPage(), /Dune/);
  await addToShelf({ actor, session, intent: { hiveId, status: 'finished' }, catalogBook: catalog }).catch(() => {});
  assert.equal(records.length, 1);
  assert.deepEqual(shelfOf(shelvesPage()), ['Finished']);
  assert.equal(writes.filter(([method]) => method === 'createRecord').length, 1);
});

test('listSource accepts catalog books only from the canonical catalog DID', () => {
  const ok = uri => listSource.safeParse({ kind: 'book', uri }).success;
  assert.equal(ok(`at://${catalogDid}/buzz.bookhive.catalogBook/${hiveId}`), true);
  assert.equal(ok('at://did:plc:member/buzz.bookhive.book/3kabc'), true);
  assert.equal(ok(`at://did:plc:aaaaaaaaaaaaaaaaaaaaaaaa/buzz.bookhive.catalogBook/${hiveId}`), false);
  assert.equal(ok(`at://${catalogDid}/buzz.bookhive.catalogBook/not-hive`), false);
  assert.equal(ok(`at://${catalogDid}/buzz.bookhive.catalogBook/${hiveId}/extra`), false);
  assert.equal(listSource.safeParse({ kind: 'book', uri: catalogBookUri(hiveId), title: 'Forged' }).success, false);
  assert.equal(catalogHiveId(`at://did:web:${catalogDid}/buzz.bookhive.catalogBook/${hiveId}`), undefined);
});

test('a member with only Space consent suggests a catalog book', async () => {
  const group = 'did:plc:club';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const rows = [];
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor,
    scope: ['atproto', suggestionScope(group, 'create'), suggestionScope(group, 'delete')].join(' ') }),
    async fetchHandler(path, init) {
      assert.equal(path, '/xrpc/com.atproto.space.createRecord');
      const body = JSON.parse(init.body);
      const uri = `${space}/${actor}/${clubSuggestionCollection}/${body.rkey}`;
      rows.push({ repo: actor, uri, value: body.record });
      return Response.json({ uri });
    } };
  const service = spaceClubSuggestions({ actor, group, session, catalogBook: catalog,
    membership: async () => ({ did: actor, roles: ['member'] }), members: async () => [actor],
    records: async ({ uri }) => rows.filter(row => !uri || row.uri === uri), canWriteSpace: async () => true });
  const source = { kind: 'book', uri: catalogBookUri(hiveId) };
  await service.suggest(group, { source, note: 'Spice!', requestId: 'suggest-catalog-1' });
  assert.deepEqual(rows[0].value.item, source);
  const { suggestions } = await service.list(group);
  assert.deepEqual(suggestions[0].book, { hiveId, title: 'Dune', authors: 'Frank Herbert' });
  await assert.rejects(service.suggest(group, { source: { kind: 'book', uri: catalogBookUri('bk_missing') }, requestId: 'suggest-catalog-2' }), { status: 404 });
  assert.equal(rows.length, 1);
});

const browserEnv = { BROWSER_ORIGIN: 'https://collective.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const csp = "default-src 'none'; img-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'";

test('the picker page and suggestion selector render catalog results without new CSP origins', async t => {
  t.mock.method(globalThis, 'fetch', async target => {
    const url = new URL(target);
    if (url.origin === 'https://bookhive.buzz') return Response.json({ books: [{ id: hiveId, title: 'Dune', authors: 'Frank Herbert' }] });
    if (url.searchParams.get('view') === 'club-suggestions') return Response.json({ viewer: { id: actor, name: 'Reader' },
      group: { id: 'did:plc:club', name: 'Club' }, suggestions: [], spaceWrites: { suggest: { canAsk: true }, withdraw: { canAsk: true } } });
    return Response.json({ viewer: { id: actor, name: 'Reader' }, shelves: { statuses: [], shelves: [] } });
  });
  const picker = await worker.fetch(new Request('https://collective.test/shelves/add?q=dune&status=wantToRead'), browserEnv);
  assert.equal(picker.headers.get('content-security-policy'), csp);
  const html = await picker.text();
  assert.match(html, /name="hiveId" value="bk_GUShjG8U9l93XqIrGiKV"/);
  assert.match(html, /src="\/covers\/bk_GUShjG8U9l93XqIrGiKV"/);
  assert.match(html, /value="wantToRead" selected/);
  const shelves = await worker.fetch(new Request('https://collective.test/shelves'), browserEnv);
  assert.equal(shelves.headers.get('content-security-policy'), csp);
  assert.match(await shelves.text(), /href="\/shelves\/add\?status=finished"/);
  const suggestions = await worker.fetch(new Request('https://collective.test/groups/did%3Aplc%3Aclub/suggestions?q=dune'), browserEnv);
  assert.equal(suggestions.headers.get('content-security-policy'), csp);
  const page = await suggestions.text();
  assert.match(page, /type="radio" name="hiveId" value="bk_GUShjG8U9l93XqIrGiKV"/);
  assert.match(page, /<summary>Paste a link instead<\/summary>/);
  assert.doesNotMatch(page, /name="uri"/);
});

test('shelf and catalog suggestion posts are validated and forwarded without client titles', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push([target.pathname + target.search, options.body]);
    return new Response(null, { status: 303, headers: { location: '/shelves?book=created' } });
  });
  const post = (path, body) => worker.fetch(new Request('https://collective.test' + path,
    { method: 'POST', headers: { origin: 'https://collective.test' }, body: new URLSearchParams(body) }), browserEnv);
  assert.equal((await post('/shelves/add', { hiveId, status: 'reading' })).status, 303);
  assert.equal((await post('/shelves/add', { hiveId, status: 'reading', title: 'Forged' })).status, 400);
  assert.equal((await post('/shelves/add', { hiveId: 'x', status: 'reading' })).status, 400);
  assert.equal((await post('/groups/did%3Aplc%3Aclub/suggestions', { kind: 'book', hiveId, requestId: 'suggest-0001' })).status, 303);
  assert.deepEqual(calls, [['/browser/shelves/add', `hiveId=${hiveId}&status=reading`],
    ['/browser/suggestions?group=did%3Aplc%3Aclub&action=suggest', `kind=book&hiveId=${hiveId}&requestId=suggest-0001`]]);
});

test('the approval interstitial explains the permission and uses the shared signed-in page', async t => {
  t.mock.method(globalThis, 'fetch', async target => {
    if (target.pathname === '/browser/shelves/consent') return Response.json({ hiveId, status: 'reading', title: 'Dune' });
    return Response.json({ viewer: { id: actor, name: 'Reader' }, shelves: { statuses: [], shelves: [] } });
  });
  const page = await worker.fetch(new Request('https://collective.test/shelves/approve'), browserEnv);
  assert.equal(page.headers.get('content-security-policy'), csp.replace("form-action 'self'", "form-action 'self' https:"));
  const html = await page.text();
  assert.match(html, /Continue to approve/);
  assert.match(html, /Cancel/);
  assert.match(html, /<strong>Dune<\/strong>/);
  assert.match(html, /can’t delete books/);
  assert.match(html, /data-menu-item/);
  assert.equal((html.match(/action="\/browser\/logout"/g) ?? []).length, 1);
});
