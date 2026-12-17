import assert from 'node:assert/strict';
import test from 'node:test';
import { browserSessions } from '../src/browser-session.mjs';
import {
  diagnosticOwner, diagnosticPds, listOwnResponses, pdsDiagnosticActive, pdsDiagnosticScope, pdsOwnDiagnostic, renderResult,
} from '../src/pds-own-diagnostic.mjs';

const origin = 'https://browser.test';
const space = 'at:space/did:plc:bnq5k43mh4ekjlqsktkzif3c/app.collectivesocial.group.space/book-club-discussion';
const collection = 'app.collectivesocial.group.response';
const cid = 'bafyreiabcdefghijklmnopqrstuvwxyz234567abcdefghijklmnopqrs';
const start = Date.parse('2026-12-16T12:00:00Z');
const on = { enabled: true, actor: diagnosticOwner, pds: diagnosticPds, until: '2026-12-16T12:20:00Z' };
const record = (rkey, value = { $type: collection, section: 'opening', createdAt: '2026-12-01T00:00:00Z', text: 'secret words' }) =>
  ({ collection, rkey, cid, value });

test('the requested scope is exactly atproto plus one read_self Space scope', () => {
  assert.equal(pdsDiagnosticScope(), 'space:app.collectivesocial.group.space?authority=did:plc:bnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=read_self');
  const diagnostic = pdsOwnDiagnostic({ config: () => on, origin, makeClient: () => ({}), now: () => start });
  assert.equal(diagnostic.scope, 'atproto ' + pdsDiagnosticScope());
});

test('activation needs the flag, the owner, the pinned PDS and a window of at most 30 minutes', () => {
  assert.equal(pdsDiagnosticActive(on, start), true);
  assert.equal(pdsDiagnosticActive(undefined, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, enabled: false }, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, actor: 'did:plc:someoneelse' }, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, pds: 'https://bsky.social' }, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, until: '2026-12-16T11:59:59Z' }, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, until: '2026-12-16T12:31:00Z' }, start), false);
  assert.equal(pdsDiagnosticActive({ ...on, until: 'soon' }, start), false);
});

function pds(pages) {
  const calls = [];
  return { calls, fetchHandler: async (path, init) => {
    calls.push(path);
    assert.equal(init.method, 'GET');
    const next = pages.shift();
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : Response.json(next);
  } };
}

test('listing reads every page, follows the trailing full-page cursor and reports a definitive zero', async () => {
  const fake = pds([{ records: [] }]);
  const result = await listOwnResponses({ ...fake, repo: diagnosticOwner });
  assert.deepEqual(result, { outcome: 'complete', exists: false, count: 0, records: [] });
  const params = new URL(fake.calls[0], 'https://x').searchParams;
  assert.equal(new URL(fake.calls[0], 'https://x').pathname, '/xrpc/com.atproto.space.listRecords');
  assert.deepEqual(Object.fromEntries(params), { space, repo: diagnosticOwner, collection, limit: '100', excludeValues: 'false' });

  const paged = pds([{ records: [record('a'), record('b')], cursor: 'c1' }, { records: [] }]);
  const full = await listOwnResponses({ ...paged, repo: diagnosticOwner, limit: 2 });
  assert.equal(full.outcome, 'complete');
  assert.equal(full.count, 2);
  assert.equal(new URL(paged.calls[1], 'https://x').searchParams.get('cursor'), 'c1');
});

test('the sanitizer keeps only uri, cid, createdAt and section', async () => {
  const result = await listOwnResponses({ ...pds([{ records: [record('3kabc', { text: 'secret words', section: 'opening',
    createdAt: '2026-12-01T00:00:00Z', extra: 'x', reply: { uri: 'at://other' } })] }]), repo: diagnosticOwner });
  assert.deepEqual(result.records, [{ uri: 'at:space/did:plc:bnq5k43mh4ekjlqsktkzif3c/app.collectivesocial.group.space/book-club-discussion/did:plc:4hodhjl2kposuchzvpiviwps/app.collectivesocial.group.response/3kabc', cid, createdAt: '2026-12-01T00:00:00Z', section: 'opening' }]);
  const html = await renderResult(result).text();
  assert.doesNotMatch(html, /secret words|extra|other/);
  assert.match(html, /exists: true\. count: 1\./);
});

test('a hit page bound or the deadline reports partial, not complete', async () => {
  const pages = Array.from({ length: 20 }, (_, index) => ({ records: [record('r' + index)], cursor: 'c' + index }));
  const fake = pds(pages);
  const result = await listOwnResponses({ ...fake, repo: diagnosticOwner, limit: 1, pages: 3 });
  assert.deepEqual([result.outcome, result.reason, result.count, fake.calls.length], ['partial', 'page-limit', 3, 3]);
  assert.match(await renderResult(result).text(), /Partial listing/);
  let clock = 0;
  const slow = await listOwnResponses({ fetchHandler: async () => { clock += 20_000; return Response.json({ records: [record('a')], cursor: 'c' }); },
    repo: diagnosticOwner, now: () => clock });
  assert.deepEqual([slow.outcome, slow.reason, slow.count], ['partial', 'deadline', 1]);
  const aborted = await listOwnResponses({ ...pds([{ records: [record('a')], cursor: 'c' }, new DOMException('timed out', 'TimeoutError')]), repo: diagnosticOwner });
  assert.deepEqual([aborted.outcome, aborted.reason, aborted.count], ['partial', 'deadline', 1]);
});

test('malformed shapes are reported as malformed, never as zero', async () => {
  for (const body of [{}, { records: 'x' }, { records: [{ collection: 'other', rkey: 'a', cid }] }, { records: [{ collection, rkey: 'a' }] },
    { records: [], cursor: 7 }, { records: [record('a')], cursor: '' }]) {
    assert.deepEqual(await listOwnResponses({ ...pds([body]), repo: diagnosticOwner }), { outcome: 'malformed' });
  }
  assert.deepEqual(await listOwnResponses({ ...pds([new Response('not json')]), repo: diagnosticOwner }), { outcome: 'malformed' });
  assert.deepEqual(await listOwnResponses({ ...pds([{ records: [], cursor: 'same' }, { records: [], cursor: 'same' }]), repo: diagnosticOwner }), { outcome: 'malformed' });
  assert.match(await renderResult({ outcome: 'malformed' }).text(), /not a count of zero/);
});

test('upstream denials and failures report only the status class', async () => {
  const cases = [[new Response('{"error":"AuthMissing","message":"token xyz"}', { status: 401 }), '4xx'],
    [new Response(null, { status: 403 }), '4xx'], [new Response(null, { status: 400 }), '4xx'],
    [new Response(null, { status: 503 }), '5xx'], [new TypeError('fetch failed'), 'network']];
  for (const [response, status] of cases) {
    const result = await listOwnResponses({ ...pds([response]), repo: diagnosticOwner });
    assert.deepEqual(result, { outcome: 'upstream', status });
    const html = await renderResult(result).text();
    assert.match(html, /not a count of zero/);
    assert.doesNotMatch(html, /xyz|AuthMissing/);
  }
});

// A fake OAuth client that behaves like NodeOAuthClient's store usage.
function oauth({ sub = diagnosticOwner, iss = diagnosticPds, aud = diagnosticPds + '/', authorizeOrigin = diagnosticPds, list = [{ records: [record('a')] }], scope } = {}) {
  const log = { sessionWrites: 0, signedOut: 0, tokens: [] };
  const makeClient = ({ stateStore, sessionStore }) => ({
    async authorize(input, options) {
      assert.equal(input, diagnosticOwner);
      log.scope = options.scope;
      const key = 'oauth-state-' + Math.random().toString(36).slice(2, 12);
      await stateStore.set(key, { appState: options.state });
      return new URL(authorizeOrigin + '/oauth/authorize?state=' + key);
    },
    async callback(params) {
      const saved = await stateStore.get(params.get('state'));
      if (!saved) throw new Error('unknown state');
      await stateStore.del(params.get('state'));
      await sessionStore.set(sub, { token: 'access-token-secret' });
      log.sessionWrites += 1;
      const fake = pds([...list]);
      log.calls = fake.calls;
      log.afterExchange?.();
      return { state: saved.appState, session: {
        did: sub,
        getTokenInfo: async () => ({ sub, iss, aud, scope: scope ?? log.scope }),
        fetchHandler: fake.fetchHandler,
        signOut: async () => { log.signedOut += 1; await sessionStore.del(sub); if (log.revokeFails) throw new Error('revocation unreachable'); },
      } };
    },
  });
  return { log, makeClient };
}

function harness({ config = on, client = oauth(), clock = { now: start } } = {}) {
  const writes = [];
  const sessions = new Map([['main-hash', { actor: diagnosticOwner }]]);
  const diagnostic = pdsOwnDiagnostic({ config: () => config, origin, makeClient: client.makeClient, now: () => clock.now });
  const begin = async (viewer = { actor: diagnosticOwner, browserSession: 'browser-a' }) => {
    const response = await diagnostic.handle(new Request(origin + '/browser/space-diagnostic/begin', { method: 'POST', headers: { origin } }), viewer);
    return response;
  };
  const callback = (state, viewer = { actor: diagnosticOwner, browserSession: 'browser-a' }, iss = diagnosticPds) =>
    diagnostic.handle(new Request(origin + '/browser/space-diagnostic/callback?' + new URLSearchParams({ state, iss, code: 'c' })), viewer);
  const stateOf = response => new URL(response.headers.get('location')).searchParams.get('state');
  return { diagnostic, begin, callback, stateOf, clock, writes, sessions, client };
}

test('the owner completes once, and the token is revoked and never rendered', async () => {
  const h = harness();
  const intro = await h.diagnostic.handle(new Request(origin + '/browser/space-diagnostic'), { actor: diagnosticOwner, browserSession: 'browser-a' });
  const copy = await intro.text();
  assert.match(copy, /your own records/);
  assert.match(copy, /not only responses/);
  assert.match(copy, /stores nothing/);
  assert.match(intro.headers.get('content-security-policy'), /form-action 'self' https:\/\/pds\.crate\.social/);
  const started = await h.begin();
  assert.equal(started.status, 303);
  assert.equal(new URL(started.headers.get('location')).origin, diagnosticPds);
  assert.equal(h.client.log.scope, 'atproto ' + pdsDiagnosticScope());
  const result = await h.callback(h.stateOf(started));
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'no-store');
  const html = await result.text();
  assert.match(html, /Complete listing\. exists: true\. count: 1\./);
  assert.doesNotMatch(html, /access-token-secret|secret words/);
  assert.equal(h.client.log.signedOut, 1);
  const replay = await h.callback(h.stateOf(started));
  assert.equal(replay.status, 403);
});

test('only the signed-in owner, from the same browser, before expiry, can start or finish', async () => {
  const h = harness();
  for (const viewer of [null, { actor: 'did:plc:someoneelse', browserSession: 'browser-a' }, { actor: diagnosticOwner }]) {
    assert.equal((await h.begin(viewer)).status, 404);
  }
  const crossSite = await h.diagnostic.handle(new Request(origin + '/browser/space-diagnostic/begin', { method: 'POST', headers: { origin: 'https://evil.test' } }),
    { actor: diagnosticOwner, browserSession: 'browser-a' });
  assert.equal(crossSite.status, 404);
  const started = await h.begin();
  const state = h.stateOf(started);
  assert.equal((await h.callback('wrong-state-value-123456')).status, 403);
  assert.equal((await h.callback(state, { actor: diagnosticOwner, browserSession: 'browser-b' })).status, 403);
  assert.equal((await h.callback(state, { actor: 'did:plc:someoneelse', browserSession: 'browser-a' })).status, 404);
  h.clock.now += 11 * 60 * 1000;
  assert.equal((await h.callback(state)).status, 403);
  assert.equal(h.client.log.sessionWrites, 0);
});

test('a token for another account, issuer, PDS or scope is rejected and revoked', async () => {
  for (const options of [{ sub: 'did:plc:someoneelse' }, { iss: 'https://bsky.social' }, { aud: 'https://pds.other.test/' },
    { scope: 'atproto' }]) {
    const h = harness({ client: oauth(options) });
    const result = await h.callback(h.stateOf(await h.begin()));
    assert.equal(result.status, 403, JSON.stringify(options));
    assert.equal(h.client.log.signedOut, 1);
  }
  const wrongIss = harness();
  assert.equal((await wrongIss.callback(wrongIss.stateOf(await wrongIss.begin()), undefined, 'https://bsky.social')).status, 403);
});

test('an authorization server other than the pinned PDS is refused before redirecting', async () => {
  const h = harness({ client: oauth({ authorizeOrigin: 'https://bsky.social' }) });
  assert.equal((await h.begin()).status, 502);
});

test('upstream errors in the callback render the error class and still revoke', async () => {
  const h = harness({ client: oauth({ list: [new Response(null, { status: 403 })] }) });
  const result = await h.callback(h.stateOf(await h.begin()));
  assert.match(await result.text(), /upstream error.*4xx/s);
  assert.equal(h.client.log.signedOut, 1);
});

test('off, expired or unrelated: every route is 404 and the main session store is untouched', async () => {
  const touched = [];
  const watch = name => ({
    get: async () => { touched.push(name + ':get'); return name === 'sessions' ? { actor: diagnosticOwner } : undefined; },
    set: async () => { touched.push(name + ':set'); }, del: async () => { touched.push(name + ':del'); },
    take: async () => { touched.push(name + ':take'); },
  });
  const client = { restore: async () => ({ did: diagnosticOwner, fetchHandler: async () => Response.json({ did: diagnosticOwner, handle: 'b.test' }) }) };
  const cookie = '__Host-collective-browser=' + 'a'.repeat(43);
  for (const config of [undefined, { ...on, enabled: false }, { ...on, until: '2026-12-16T11:00:00Z' }]) {
    const diagnostic = pdsOwnDiagnostic({ config: () => config, origin, makeClient: oauth().makeClient, now: () => start });
    const handle = browserSessions({ origin, attempts: watch('attempts'), sessions: watch('sessions'), client, pdsDiagnostic: diagnostic });
    for (const path of ['/browser/space-diagnostic', '/browser/space-diagnostic/callback?state=x']) {
      assert.equal((await handle(new Request(origin + path, { headers: { cookie } }))).status, 404);
    }
  }
  assert.deepEqual(touched, []);

  const fake = oauth();
  const diagnostic = pdsOwnDiagnostic({ config: () => on, origin, makeClient: fake.makeClient, now: () => start });
  const handle = browserSessions({ origin, attempts: watch('attempts'), sessions: watch('sessions'), client, pdsDiagnostic: diagnostic });
  const logs = [];
  const original = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...args) => logs.push(args.join(' '));
  try {
    const started = await handle(new Request(origin + '/browser/space-diagnostic/begin', { method: 'POST', headers: { cookie, origin } }));
    assert.equal(started.status, 303);
    const state = new URL(started.headers.get('location')).searchParams.get('state');
    const result = await handle(new Request(origin + '/browser/space-diagnostic/callback?' + new URLSearchParams({ state, iss: diagnosticPds, code: 'c' }), { headers: { cookie } }));
    assert.equal(result.status, 200);
    assert.doesNotMatch(await result.text(), /access-token-secret/);
  } finally {
    Object.assign(console, original);
  }
  assert.deepEqual(touched.filter(entry => !entry.endsWith(':get')), [], 'no writes to the browser session or attempt stores');
  assert.equal(fake.log.signedOut, 1);
  assert.doesNotMatch(logs.join('\n'), /access-token-secret|secret words|at:space|at:\/\//);
});

test('a window that ends during the token exchange revokes the token without listing', async () => {
  const client = oauth();
  const h = harness({ client });
  const state = h.stateOf(await h.begin());
  client.log.afterExchange = () => { h.clock.now = Date.parse(on.until) + 1; };
  const result = await h.callback(state);
  assert.equal(result.status, 404);
  assert.match(await result.text(), /window ended/);
  assert.deepEqual(client.log.calls, []);
  assert.equal(client.log.signedOut, 1);
});

test('website forwards the diagnostic routes to the issuer and passes its security headers through', async t => {
  const { default: worker } = await import('../src/worker.mjs');
  const web = { BROWSER_ORIGIN: 'https://collective.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
  const seen = [];
  const issuerHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': "default-src 'none'; form-action 'self' https://pds.crate.social; frame-ancestors 'none'; base-uri 'none'" };
  t.mock.method(globalThis, 'fetch', async (target, init) => {
    seen.push({ url: String(target), method: init.method, cookie: init.headers.get('cookie'), origin: init.headers.get('origin'),
      key: init.headers.get('x-collective-service-key') === 'fixture' });
    return init.method === 'POST'
      ? new Response(null, { status: 303, headers: { 'cache-control': 'no-store', location: 'https://pds.crate.social/oauth/authorize?x=1' } })
      : new Response('<p>diag</p>', { headers: issuerHeaders });
  });
  const cookie = '__Host-collective-browser=abc';
  const intro = await worker.fetch(new Request(web.BROWSER_ORIGIN + '/browser/space-diagnostic', { headers: { cookie } }), web);
  assert.equal(intro.status, 200);
  for (const [name, value] of Object.entries(issuerHeaders)) assert.equal(intro.headers.get(name), value, name);
  const begin = await worker.fetch(new Request(web.BROWSER_ORIGIN + '/browser/space-diagnostic/begin',
    { method: 'POST', headers: { cookie, origin: web.BROWSER_ORIGIN } }), web);
  assert.equal(begin.status, 303);
  assert.equal(begin.headers.get('location'), 'https://pds.crate.social/oauth/authorize?x=1');
  assert.equal(begin.headers.get('cache-control'), 'no-store');
  const crossSite = await worker.fetch(new Request(web.BROWSER_ORIGIN + '/browser/space-diagnostic/begin',
    { method: 'POST', headers: { cookie, origin: 'https://evil.test' } }), web);
  assert.equal(crossSite.status, 403);
  const callback = await worker.fetch(new Request(web.BROWSER_ORIGIN + '/browser/space-diagnostic/callback?state=s1&iss=https%3A%2F%2Fpds.crate.social&code=c',
    { headers: { cookie } }), web);
  assert.equal(callback.status, 200);
  for (const [name, value] of Object.entries(issuerHeaders)) assert.equal(callback.headers.get(name), value, name);
  assert.deepEqual(seen, [
    { url: 'https://issuer.test/browser/space-diagnostic', method: 'GET', cookie, origin: null, key: true },
    { url: 'https://issuer.test/browser/space-diagnostic/begin', method: 'POST', cookie, origin: web.BROWSER_ORIGIN, key: true },
    { url: 'https://issuer.test/browser/space-diagnostic/callback?state=s1&iss=https%3A%2F%2Fpds.crate.social&code=c', method: 'GET', cookie, origin: null, key: true },
  ]);
});

test('the page says whether signing out succeeded, never claiming a confirmed revocation', async () => {
  const ok = harness();
  const done = await (await ok.callback(ok.stateOf(await ok.begin()))).text();
  assert.match(done, /asked your PDS to revoke it/);
  const client = oauth();
  client.log.revokeFails = true;
  const failed = harness({ client });
  const response = await failed.callback(failed.stateOf(await failed.begin()));
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /could not confirm the revocation/);
  assert.match(html, /count: 1/);
  assert.equal(client.log.signedOut, 1);
});
