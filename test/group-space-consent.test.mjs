import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserSessions } from '../src/browser-session.mjs';
import { openIssuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';
import { createDiscussionScope } from '../src/space-club-discussion-write.mjs';
import { suggestionScope } from '../src/space-club-suggestions.mjs';
import worker from '../src/worker.mjs';

const actor = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const other = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
const origin = 'https://browser.test';
const groupScopes = [
  createDiscussionScope(group, 'app.collectivesocial.group.response', { discussion: true }),
  createDiscussionScope(group, 'app.collectivesocial.group.progress', { discussion: true }),
  suggestionScope(group, 'create'), suggestionScope(group, 'delete'),
];
const groupScope = ['atproto', ...groupScopes].join(' ');

function fixture(t, { legacy = false, member = true, noClub = false, noGroup = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'collective-space-consent-'));
  const storage = openIssuerStorage(join(directory, 'state.sqlite'));
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const store = kind => oauthStore({ storage, secret, clientId: 'https://issuer.test/browser/atproto/client.json', kind });
  const state = { member, legacy, grants: new Set(), authorized: [], writes: [], callbackActor: actor, tokenSub: undefined,
    refuse: false, deny: false, signOuts: 0, canAsks: 0 };
  const base = did => ({ did, getTokenInfo: async () => ({ sub: did, scope: 'atproto' }),
    fetchHandler: async () => Response.json({ did, handle: 'reader.test' }) });
  const club = {
    group, isSteward: async () => false,
    spaceWrite: {
      scope: groupScope, redirectUri: origin + '/browser/space-consent/callback',
      canAsk: async (did, target) => { state.canAsks += 1; return target === group && did === actor && state.member; },
      has: async (did, target, need) => target === group && (state.legacy === true || !!state.legacy?.has?.(need) || state.grants.has(did)),
      clientFor: ({ actor: did, attempt }) => ({
        authorize: async (who, options) => {
          state.authorized.push([who, options.scope, options.redirect_uri]);
          return new URL('https://pds.test/authorize?request_uri=opaque');
        },
        callback: async () => {
          if (state.deny) throw new Error('access_denied');
          const callbackActor = state.callbackActor;
          // The per-group session store only accepts the attempt's own actor.
          if (callbackActor !== did) throw new Error('Unexpected OAuth account');
          const session = { did: callbackActor, signOut: async () => { state.signOuts += 1; state.grants.delete(did); },
            getTokenInfo: async () => ({ sub: state.tokenSub ?? callbackActor, scope: state.refuse ? 'atproto' : groupScope }) };
          state.grants.add(did);
          return { state: attempt, session };
        },
        revoke: async () => {},
      }),
    },
    writeThread: async ({ actor: did, group: target, section, input, finish }) => {
      if (state.legacy !== true && !state.legacy?.has?.(finish ? 'progress' : 'response') && !state.grants.has(did)) throw Object.assign(new Error('no grant'), { status: 403 });
      state.writes.push(['thread', did, target, section, finish, input.requestId]);
    },
    suggestions: async (did, action) => ({ list: async () => ({ suggestions: [] }),
      suggest: async (target, input) => state.writes.push(['suggest', did, target, input.requestId, action]),
      withdraw: async (target, ref) => state.writes.push(['withdraw', did, target, ref, action]),
    }),
    readThread: async () => ({ posts: [] }),
  };
  const handle = browserSessions({ origin, attempts: store('browser-attempt'), sessions: store('browser-session'),
    scope: 'atproto', resolveAccountId: async () => actor, club: noClub ? undefined : club,
    read: Object.assign(async (_saved, _view, target) => ({ viewer: { id: actor, name: 'reader.test' }, groups: [],
      ...(!noGroup && { group: { id: target ?? group, name: 'Overcommitted', club: {} } }) }), { forget() {} }),
    client: { restore: async did => base(did), revoke: async () => {} },
    clientFor: ({ attempt }) => ({ authorize: async () => new URL('https://pds.test/login'),
      callback: async () => ({ state: attempt, session: base(actor) }) }) });
  const form = (path, body, cookie, from = origin) => handle(new Request(origin + path, { method: 'POST',
    headers: { origin: from, 'content-type': 'application/x-www-form-urlencoded', ...(cookie && { cookie }) }, body: new URLSearchParams(body) }));
  const get = (path, cookie) => handle(new Request(origin + path, { headers: { ...(cookie && { cookie }) } }));
  return { state, form, get };
}

const cookieOf = response => response.headers.getSetCookie().filter(value => !/=;/.test(value)).map(value => value.split(';')[0]);

async function signIn({ form, get }) {
  const login = await form('/browser/login', { account: 'reader.test' });
  const done = await get('/browser/callback?state=x', cookieOf(login)[0]);
  return cookieOf(done)[0];
}

const post = { requestId: 'request-0001', text: 'Loved it' };
const discussion = (action = 'post') => '/browser/discussion?' + new URLSearchParams({ group, section: 'opening', action });

async function interstitial(env, browserCookie, path = discussion(), body = post) {
  const begin = await env.form(path, body, browserCookie);
  assert.equal(begin.status, 303);
  assert.equal(begin.headers.get('location'), '/club-writes/approve');
  assert.equal(env.state.authorized.length, 0, 'no OAuth redirect before the interstitial');
  const consent = cookieOf(begin)[0];
  assert.match(consent, /^__Host-collective-space-consent=[A-Za-z0-9_-]{43}$/);
  const cookies = [browserCookie, consent].join('; ');
  return cookies;
}

test('a member without the club grant sees the interstitial, approves only that club, and the post lands once', async t => {
  const env = fixture(t);
  const browserCookie = await signIn(env);
  const cookies = await interstitial(env, browserCookie);
  assert.deepEqual(await (await env.get('/browser/space-consent', cookies)).json(), {
    viewer: { id: actor, name: 'reader.test' }, group: { id: group, name: 'Overcommitted' }, kind: 'discussion', action: 'post' });
  const go = await env.form('/browser/space-consent?action=continue', {}, cookies);
  assert.equal(go.headers.get('location'), 'https://pds.test/authorize?request_uri=opaque');
  assert.deepEqual(env.state.authorized, [[actor, groupScope, origin + '/browser/space-consent/callback']]);
  for (const scope of groupScope.split(' ').slice(1)) {
    assert.match(scope, /^space:app\.collectivesocial\.group\.space\?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app\.collectivesocial\.group\.(response|progress|suggestion)&action=(create|delete)$/);
  }
  // The intent is single use.
  assert.equal((await env.form('/browser/space-consent?action=continue', {}, cookies)).headers.get('location'), '/');
  const attempt = cookieOf(go)[0];
  // Tampered callback params can't redirect the write.
  const done = await env.get('/browser/space-consent/callback?state=x&group=did:plc:evil&section=evil&action=finish', [browserCookie, attempt].join('; '));
  assert.equal(done.headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening');
  assert.deepEqual(env.state.writes, [['thread', actor, group, 'opening', false, 'request-0001']]);
  const replay = await env.get('/browser/space-consent/callback?state=x', [browserCookie, attempt].join('; '));
  assert.equal(replay.headers.get('location'), '/?space=expired');
  assert.equal(env.state.writes.length, 1);
  // Progress and suggestions now go straight through, and the base session still works.
  assert.equal((await env.form(discussion('finish'), {}, browserCookie)).headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening');
  const suggest = await env.form('/browser/suggestions?' + new URLSearchParams({ group, action: 'suggest' }),
    { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0001' }, browserCookie);
  assert.match(suggest.headers.get('location'), /suggestion=saved$/);
  assert.equal(env.state.authorized.length, 1);
  assert.equal(env.state.writes.length, 3);
  assert.deepEqual(await (await env.get('/browser/session', browserCookie)).json(), { id: actor });
});

test('a lost callback response is safe to retry: the write is keyed by the stored requestId', async t => {
  const env = fixture(t);
  const browserCookie = await signIn(env);
  const cookies = await interstitial(env, browserCookie, '/browser/suggestions?' + new URLSearchParams({ group, action: 'suggest' }),
    { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0002' });
  const go = await env.form('/browser/space-consent?action=continue', {}, cookies);
  await env.get('/browser/space-consent/callback?state=x', [browserCookie, cookieOf(go)[0]].join('; '));
  // The member resubmits the same form after a lost response; it carries the same requestId.
  await env.form('/browser/suggestions?' + new URLSearchParams({ group, action: 'suggest' }),
    { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0002' }, browserCookie);
  assert.deepEqual(env.state.writes.map(row => row[3]), ['suggest-0002', 'suggest-0002']);
});

test('another account, a token subject mismatch, cancel or refusal: nothing is written and the base session stays', async t => {
  for (const [setup, reason] of [[state => { state.callbackActor = other; }, 'other-account'],
    [state => { state.tokenSub = other; }, 'other-account'], [state => { state.refuse = true; }, 'declined'],
    [state => { state.deny = true; }, 'declined']]) {
    const env = fixture(t);
    const browserCookie = await signIn(env);
    const cookies = await interstitial(env, browserCookie);
    const go = await env.form('/browser/space-consent?action=continue', {}, cookies);
    setup(env.state);
    const done = await env.get('/browser/space-consent/callback?state=x' + (env.state.deny ? '&error=access_denied' : ''),
      [browserCookie, cookieOf(go)[0]].join('; '));
    assert.equal(done.headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening?space=' + reason);
    assert.equal(env.state.writes.length, 0);
    assert.equal(env.state.grants.size, 0);
    assert.deepEqual(await (await env.get('/browser/session', browserCookie)).json(), { id: actor });
  }
  const env = fixture(t);
  const browserCookie = await signIn(env);
  const cookies = await interstitial(env, browserCookie);
  const cancel = await env.form('/browser/space-consent?action=cancel', {}, cookies);
  assert.equal(cancel.headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening?space=cancelled');
  assert.equal((await env.get('/browser/space-consent', cookies)).status, 404);
  assert.equal(env.state.authorized.length, 0);
  assert.equal(env.state.writes.length, 0);
});

test('non-members get no consent and no write, before or after approval', async t => {
  const env = fixture(t, { member: false });
  const browserCookie = await signIn(env);
  assert.equal((await env.form(discussion(), post, browserCookie)).status, 403);
  assert.equal((await env.form('/browser/suggestions?' + new URLSearchParams({ group, action: 'withdraw' }), { ref: 'x' }, browserCookie)).status, 403);
  assert.equal(env.state.authorized.length, 0);
  // Membership lost between interstitial and callback.
  const later = fixture(t);
  const laterCookie = await signIn(later);
  const cookies = await interstitial(later, laterCookie);
  const go = await later.form('/browser/space-consent?action=continue', {}, cookies);
  later.state.member = false;
  const done = await later.get('/browser/space-consent/callback?state=x', [laterCookie, cookieOf(go)[0]].join('; '));
  assert.match(done.headers.get('location'), /space=unavailable$/);
  assert.equal(later.state.writes.length, 0);
  assert.equal(later.state.signOuts, 1, 'the new per-group session is signed out');
  assert.equal(later.state.grants.size, 0);
  // And before authorization starts.
  const early = fixture(t);
  const earlyCookie = await signIn(early);
  const earlyConsent = await interstitial(early, earlyCookie);
  early.state.member = false;
  assert.match((await early.form('/browser/space-consent?action=continue', {}, earlyConsent)).headers.get('location'), /space=unavailable$/);
  assert.equal(early.state.authorized.length, 0);
});

test('a legacy session with the old static scopes writes directly, and other-origin posts are refused', async t => {
  const env = fixture(t, { legacy: true });
  const browserCookie = await signIn(env);
  const direct = await env.form(discussion(), post, browserCookie);
  assert.equal(direct.headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening');
  assert.equal(env.state.writes.length, 1);
  assert.equal(env.state.authorized.length, 0);
  assert.equal((await env.form(discussion(), post, browserCookie, 'https://evil.test')).status, 403);
  assert.equal((await env.form('/browser/space-consent?action=continue', {}, browserCookie, 'https://evil.test')).status, 403);
  assert.equal(env.state.writes.length, 1);
});

test('read views split canAskSpaceWrite from hasSpaceWrite', async t => {
  const env = fixture(t);
  const browserCookie = await signIn(env);
  const thread = async () => (await env.get('/browser/read?view=club-thread&group=' + group + '&section=opening', browserCookie)).json();
  assert.deepEqual((await thread()).spaceWrites, { response: { canAsk: true, has: false }, progress: { canAsk: true, has: false } });
  env.state.legacy = new Set(['response']);
  assert.deepEqual((await thread()).spaceWrites, { response: { canAsk: true, has: true }, progress: { canAsk: true, has: false } });
  assert.equal((await thread()).hasSpaceWrite, false);
  env.state.legacy = true;
  assert.equal((await thread()).hasSpaceWrite, true);
  env.state.member = false;
  const none = await thread();
  assert.deepEqual([none.canAskSpaceWrite, none.hasSpaceWrite, none.spaceWrites.response.canAsk, none.spaceWrites.progress.canAsk], [false, false, false, false]);
});

const web = { BROWSER_ORIGIN: 'https://collective.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const webGet = path => worker.fetch(new Request(web.BROWSER_ORIGIN + path), web);

test('website: members see write controls without a grant; non-members and unsigned viewers see none', async t => {
  const all = canAsk => ({ spaceWrites: Object.fromEntries(['response', 'progress', 'suggest', 'withdraw'].map(need => [need, { canAsk, has: false }])) });
  let flags = all(true);
  let status = 200;
  t.mock.method(globalThis, 'fetch', async target => {
    if (status !== 200) return new Response(null, { status });
    const view = target.searchParams.get('view');
    const base = { viewer: { id: actor, name: 'reader.test' }, group: { id: group, name: 'Overcommitted' }, ...flags };
    if (view === 'club-thread') return Response.json({ ...base, thread: { section: { id: 'opening', name: 'Opening', range: 'pp 1–20' }, posts: [] } });
    return Response.json({ ...base, suggestions: [] });
  });
  const thread = () => webGet('/groups/' + encodeURIComponent(group) + '/sections/opening').then(response => response.text());
  const suggestions = () => webGet('/groups/' + encodeURIComponent(group) + '/suggestions').then(response => response.text());
  assert.match(await thread(), /Mark section as read/);
  assert.match(await thread(), /<button>Post<\/button>/);
  assert.match(await suggestions(), /\/suggestions" method|action="\/groups\/[^"]+\/suggestions"/);
  flags = all(false);
  assert.doesNotMatch(await thread(), /Mark section as read|<button>Post<\/button>/);
  assert.doesNotMatch(await suggestions(), /action="\/groups\/[^"]+\/suggestions"/);
  status = 401;
  const unsigned = await webGet('/groups/' + encodeURIComponent(group) + '/sections/opening');
  assert.equal(unsigned.status, 303);
  assert.equal(unsigned.headers.get('location'), '/');
});

test('website: the interstitial uses the shared signed-in page and only widens form-action', async t => {
  t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target.pathname, '/browser/space-consent');
    return Response.json({ viewer: { id: actor, name: 'reader.test' }, group: { id: group, name: 'Overcommitted' }, kind: 'discussion', action: 'finish' });
  });
  const page = await webGet('/club-writes/approve');
  const html = await page.text();
  assert.match(html, /Allow Collective to save your posts in Overcommitted/);
  assert.match(html, /mark this section as read/);
  assert.match(html, /account-menu/);
  assert.match(html, /action="\/club-writes\/approve"/);
  assert.match(page.headers.get('content-security-policy'), /form-action 'self' https:; base-uri 'none'/);
  assert.match(page.headers.get('content-security-policy'), /script-src 'self'$/);
});

test('issuer: base browser scope has no space: scopes; the per-group client asks only that club’s explicit scopes', async t => {
  const { execFileSync } = await import('node:child_process');
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const { createPilotIssuer } = await import('../src/pilot-issuer.mjs');
  const directory = mkdtempSync(join(tmpdir(), 'collective-space-issuer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const audience = 'did:web:host.test#atgrp';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', browser: 'https://browser.test',
    clientCallback: 'http://127.0.0.1:55172/callback', filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.clubSpace = { group, setupScheduleSpace: true, readAgenda: true, discussionSpace: true, readDiscussion: true,
    writeDiscussion: true, suggestions: true };
  const issuer = await createPilotIssuer(config);
  try {
    const { metadata, club } = issuer.browser;
    const rpc = method => `rpc:${method}?aud=${encodeURIComponent(audience)}`;
    assert.equal(metadata.scope, ['atproto', rpc('org.atgrp.internal.getActorGroups'),
      'repo:buzz.bookhive.book?action=create&action=update', rpc('org.atgrp.internal.listMembers'), rpc('org.atgrp.internal.listSpaceRecords')].join(' '));
    assert.doesNotMatch(metadata.scope, /space:/);
    assert.equal(club.spaceWrite.metadata.scope, groupScope);
    assert.equal(club.spaceWrite.metadata.client_id, 'https://issuer.test/browser/space-consent/client.json');
    assert.deepEqual(club.spaceWrite.metadata.redirect_uris, ['https://browser.test/browser/space-consent/callback']);
    assert.equal(club.spaceWrite.metadata.jwks_uri, metadata.jwks_uri);
    assert.ok(club.spaceWrite.metadata.scope.split(' ').every(scope => scope === 'atproto' || /&collection=[^&]+&action=(create|delete)$/.test(scope)));
    // No grant on either client: the read flag is false and nothing writes.
    assert.equal(await club.spaceWrite.has(actor, group, 'response'), false);
    assert.equal(await club.spaceWrite.has(actor, 'did:plc:other', 'response'), false);
    assert.equal(await club.spaceWrite.canAsk(actor, 'did:plc:other', 'response'), false);
    await assert.rejects(club.writeThread({ actor, group, section: 'opening', agenda: {}, input: post }), { status: 403 });
    // MCP keeps its own client and scopes.
    assert.doesNotMatch(issuer.clientMetadata.scope, /space:/);
  } finally {
    await issuer.close();
  }
});

test('a session holding only some legacy scopes writes what it holds and asks consent for the rest', async t => {
  const env = fixture(t, { legacy: new Set(['response', 'suggest']) });
  const browserCookie = await signIn(env);
  assert.equal((await env.form(discussion(), post, browserCookie)).headers.get('location'), '/groups/' + encodeURIComponent(group) + '/sections/opening');
  assert.equal((await env.form(discussion('finish'), {}, browserCookie)).headers.get('location'), '/club-writes/approve');
  assert.match((await env.form('/browser/suggestions?' + new URLSearchParams({ group, action: 'suggest' }),
    { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0003' }, browserCookie)).headers.get('location'), /suggestion=saved$/);
  assert.equal((await env.form('/browser/suggestions?' + new URLSearchParams({ group, action: 'withdraw' }), { ref: 'x' }, browserCookie))
    .headers.get('location'), '/club-writes/approve');
  assert.equal(env.state.writes.length, 2);
  assert.equal(env.state.authorized.length, 0);
  const suggestions = await (await env.get('/browser/read?view=club-suggestions&group=' + group, browserCookie)).json();
  assert.deepEqual(suggestions.spaceWrites, { suggest: { canAsk: true, has: true }, withdraw: { canAsk: true, has: false } });
});

test('website: each control is gated by its own flag', async t => {
  let flags;
  t.mock.method(globalThis, 'fetch', async target => {
    const view = target.searchParams.get('view');
    const base = { viewer: { id: actor, name: 'reader.test' }, group: { id: group, name: 'Overcommitted' }, spaceWrites: flags };
    if (view === 'club-thread') return Response.json({ ...base, thread: { section: { id: 'opening', name: 'Opening', range: 'pp 1–20' }, posts: [] } });
    return Response.json({ ...base, suggestions: [{ ref: 'at:space/mine', actor, mine: true, item: { kind: 'link', url: 'https://example.org/', title: 'Mine' }, createdAt: '2026-12-15T00:00:00Z' }] });
  });
  flags = { response: { canAsk: true }, progress: { canAsk: false } };
  let html = await webGet('/groups/' + encodeURIComponent(group) + '/sections/opening').then(response => response.text());
  assert.match(html, /<button>Post<\/button>/);
  assert.doesNotMatch(html, /Mark section as read/);
  flags = { suggest: { canAsk: false }, withdraw: { canAsk: true } };
  html = await webGet('/groups/' + encodeURIComponent(group) + '/suggestions').then(response => response.text());
  assert.match(html, /Withdraw/);
  assert.doesNotMatch(html, /action="\/groups\/[^"]+\/suggestions"/);
});

test('Home reads fine with no configured club, or a club but no group, and offers no write controls', async t => {
  for (const options of [{ noClub: true, noGroup: true }, { noGroup: true }, { noClub: true }]) {
    const env = fixture(t, options);
    const browserCookie = await signIn(env);
    const home = await env.get('/browser/read?view=home', browserCookie);
    assert.equal(home.status, 200, JSON.stringify(options));
    const data = await home.json();
    assert.equal(data.spaceWrites, undefined);
    assert.equal(data.canAskSpaceWrite, undefined);
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json({ viewer: { id: actor, name: 'reader.test' }, groups: [] }));
  const page = await worker.fetch(new Request(web.BROWSER_ORIGIN + '/', { headers: { cookie: 'x=y' } }), web);
  assert.equal(page.status, 200);
  assert.doesNotMatch(await page.text(), /Mark section read/);
});
