import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserSessions } from '../src/browser-session.mjs';
import { openIssuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';

test('browser session survives restart, checks upstream access, and clears at logout', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-browser-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const origin = 'https://browser.test';
  const actor = 'did:plc:reader';
  const clientId = 'https://issuer.test/browser/atproto/client.json';
  const secret = crypto.getRandomValues(new Uint8Array(32));
  let active = true;
  let revoked = 0;
  const group = 'did:plc:club';
  const receipts = new Map();
  const club = { group, isSteward: async did => did === actor, rehearsal: true, discussionExists: async did => did === actor,
    setupReceipts: { set: (key, value) => receipts.set(key, value), get: key => receipts.get(key) },
    begin: async (did, target) => {
      assert.equal(did, actor);
      assert.equal(target, group);
      return new URL('https://groups.test/oauth/authorize');
    },
    complete: async (did, params) => {
      assert.equal(did, actor);
      assert.equal(params.get('state'), 'space-approval');
    },
  };
  const pds = {
    did: actor, getTokenInfo: async () => ({ sub: actor }),
    fetchHandler: async (path) => {
      assert.equal(path, '/xrpc/com.atproto.server.getSession');
      return active ? Response.json({ did: actor }) : new Response(null, { status: 401 });
    },
  };
  club.write = {
    begin: async (did, target) => {
      assert.equal(did, actor);
      assert.equal(target, group);
      return new URL('https://groups.test/oauth/authorize?step=write');
    },
    complete: async (did, params) => {
      assert.equal(did, actor);
      assert.equal(params.get('state'), 'write-approval');
    },
  };
  club.discussion = {
    begin: async (did, target) => {
      assert.equal(did, actor);
      assert.equal(target, group);
      return new URL('https://groups.test/oauth/authorize?step=discussion');
    },
    complete: async (did, params) => {
      assert.equal(did, actor);
      assert.equal(params.get('state'), 'discussion-approval');
    },
  };
  const suggested = [];
  club.suggestions = async did => ({
    list: async target => ({ suggestions: [{ ref: 'at:space/one', actor: did, mine: true }], target }),
    suggest: async (target, input) => suggested.push(['suggest', target, input]),
    withdraw: async (target, ref) => suggested.push(['withdraw', target, ref]),
  });
  club.readLists = async () => ({ lists: [{ id: 'space-rehearsal' }, { id: 'different-list' }] });
  club.edit = {
    canRename: false,
    begin: async (did, target, intent) => {
      assert.equal(did, actor);
      assert.equal(target, group);
      assert.equal(intent.action, 'add');
      return new URL('https://groups.test/oauth/authorize?step=edit');
    },
  };
  let replies = 0;
  club.writeThread = async ({ actor: did, group: target, section, input, finish }) => {
    assert.deepEqual([did, target, section, input.text, finish], [actor, group, 'opening', 'Fixture note', false]);
    replies += 1;
  };
  let joiningAllowed = false;
  const joined = [];
  const directoryAdapter = {
    discover: async ({ query }) => {
      assert.equal(query, 'science');
      return { groups: [{ id: group, name: 'My group', joinPolicy: 'open' },
        { id: 'did:plc:public', name: 'Science club', joinPolicy: 'approval' }] };
    },
    canJoin: async did => did === actor && joiningAllowed,
    suggest: async query => ({ groups: Array.from({ length: 8 }, (_, i) => ({ id: 'did:plc:s' + i, name: query + i })) }),
    join: async (did, target, policy) => {
      assert.equal(did, actor);
      assert.equal(target, 'did:plc:public');
      assert.equal(policy, 'approval');
      joined.push(target);
      return { status: joined.length === 1 ? 'pending' : 'admitted' };
    },
  };
  function open() {
    const storage = openIssuerStorage(join(directory, 'state.sqlite'));
    const store = kind => oauthStore({ storage, secret, clientId, kind });
    return { storage, handle: browserSessions({ origin, attempts: store('browser-attempt'), sessions: store('browser-session'),
      resolveAccountId: async () => actor, club, directory: directoryAdapter, read: async (_saved, view) => view === 'groups' ? { groups: [{ id: group, name: 'Book club' }] } : { group: { id: group } },
      clientFor: ({ attempt }) => ({
        authorize: async () => new URL('https://pds.test/authorize'),
        callback: async () => ({ state: attempt, session: pds }),
      }),
      client: { restore: async () => pds, revoke: async () => { revoked += 1; } },
    }) };
  }
  const first = open();
  const form = { method: 'POST', body: new URLSearchParams({ account: 'reader.test' }),
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' } };
  let browserCookie;
  try {
    const login = await first.handle(new Request(origin + '/browser/login', form));
    const attempt = login.headers.getSetCookie()[0].split(';')[0];
    const finish = await first.handle(new Request(origin + '/browser/callback?state=fixture', { headers: { cookie: attempt } }));
    browserCookie = finish.headers.getSetCookie()[0];
    assert.match(browserCookie, /^__Host-collective-browser=.+Secure; HttpOnly; SameSite=Lax; Max-Age=34560000$/);
    browserCookie = browserCookie.split(';')[0];
  } finally { first.storage.close(); }

  const second = open();
  try {
    const session = () => second.handle(new Request(origin + '/browser/session', { headers: { cookie: browserCookie } }));
    assert.deepEqual(await (await session()).json(), { id: actor });
    const groups = await second.handle(new Request(origin + '/browser/read?view=groups&q=science',
      { headers: { cookie: browserCookie } }));
    const groupsData = await groups.json();
    assert.deepEqual(groupsData.setupGroup, { id: group, name: 'Book club' });
    assert.deepEqual(groupsData.directory.groups, [{ id: group, name: 'My group', joinPolicy: 'open', joined: true },
      { id: 'did:plc:public', name: 'Science club', joinPolicy: 'approval' }]);
    assert.equal(groupsData.directory.joinNeedsConsent, true);
    const suggestRead = q => second.handle(new Request(origin + '/browser/group-suggest?q=' + q, { headers: { cookie: browserCookie } }));
    assert.equal((await (await suggestRead('sci')).json()).groups.length, 6);
    assert.deepEqual(await (await suggestRead('s')).json(), { groups: [] });
    assert.equal((await second.handle(new Request(origin + '/browser/group-suggest?q=sci'))).status, 401);
    const join = (headers) => second.handle(new Request(origin + '/browser/group-join', {
      method: 'POST', headers, body: new URLSearchParams({ group: 'did:plc:public', policy: 'approval' }),
    }));
    assert.equal((await join({ origin })).status, 401);
    assert.equal((await join({ origin, cookie: browserCookie })).status, 403);
    joiningAllowed = true;
    assert.equal((await join({ origin: 'https://other.test', cookie: browserCookie })).status, 403);
    assert.equal(joined.length, 0);
    assert.equal((await join({ origin, cookie: browserCookie })).headers.get('location'), '/groups?join=requested');
    assert.equal((await join({ origin, cookie: browserCookie })).headers.get('location'), '/groups/did%3Aplc%3Apublic');
    const read = await second.handle(new Request(origin + '/browser/read?view=group&group=' + group,
      { headers: { cookie: browserCookie } }));
    assert.deepEqual(await read.json(), { group: { id: group }, hasClubLists: true, hasSuggestions: true, clubSpaces: { schedule: false, discussion: true }, canSetUpSpace: true, canSetUpDiscussion: true, rehearsalSpace: true, canSeedRehearsal: true });
    const begin = () => new Request(origin + '/browser/club-space/begin', {
      method: 'POST', headers: { origin, cookie: browserCookie }, body: new URLSearchParams({ group }),
    });
    assert.equal((await second.handle(begin())).headers.get('location'), 'https://groups.test/oauth/authorize');
    const callback = origin + '/browser/club-space/callback?state=space-approval';
    assert.equal((await second.handle(new Request(callback))).status, 401);
    const completed = await second.handle(new Request(callback, { headers: { cookie: browserCookie } }));
    assert.equal(completed.headers.get('location'), '/groups/did%3Aplc%3Aclub?club-space=ready');
    const verified = await second.handle(new Request(origin + '/browser/read?view=group&group=' + group,
      { headers: { cookie: browserCookie } }));
    assert.match((await verified.json()).clubSpaceVerifiedAt, /^\d{4}-\d{2}-\d{2}T/);
    const writeBegin = await second.handle(new Request(origin + '/browser/club-space/write/begin', {
      method: 'POST', headers: { origin, cookie: browserCookie }, body: new URLSearchParams({ group }),
    }));
    assert.equal(writeBegin.headers.get('location'), 'https://groups.test/oauth/authorize?step=write');
    const write = await second.handle(new Request(origin + '/browser/club-space/write/callback?state=write-approval',
      { headers: { cookie: browserCookie } }));
    assert.equal(write.headers.get('location'), '/groups/did%3Aplc%3Aclub?club-space=list-ready');
    const lists = await second.handle(new Request(origin + '/browser/read?view=club-lists&group=' + group,
      { headers: { cookie: browserCookie } }));
    assert.deepEqual((await lists.json()).groupLists.lists, [
      { id: 'space-rehearsal', canApproveEdit: true, canApproveRename: false },
      { id: 'different-list' },
    ]);
    const edit = intent => second.handle(new Request(origin + '/browser/club-space/edit/begin', {
      method: 'POST', headers: { origin, cookie: browserCookie }, body: new URLSearchParams({ group, ...intent }),
    }));
    assert.equal((await edit({ action: 'rename', name: 'Future book club books' })).status, 403);
    assert.equal((await edit({ action: 'add', uri: 'at://did:plc:catalog/buzz.bookhive.book/example', retryId: 'fixture-add-1' }))
      .headers.get('location'), 'https://groups.test/oauth/authorize?step=edit');
    const discussionBegin = await second.handle(new Request(origin + '/browser/club-space/discussion/begin', {
      method: 'POST', headers: { origin, cookie: browserCookie }, body: new URLSearchParams({ group }),
    }));
    assert.equal(discussionBegin.headers.get('location'), 'https://groups.test/oauth/authorize?step=discussion');
    const discussionDone = await second.handle(new Request(origin + '/browser/club-space/discussion/callback?state=discussion-approval',
      { headers: { cookie: browserCookie } }));
    assert.equal(discussionDone.headers.get('location'), '/groups/did%3Aplc%3Aclub?club-space=discussion-ready');
    const suggestions = await second.handle(new Request(origin + '/browser/read?view=club-suggestions&group=' + group,
      { headers: { cookie: browserCookie } }));
    const suggestionData = await suggestions.json();
    assert.equal(suggestionData.suggestions[0].ref, 'at:space/one');
    assert.equal(suggestionData.canPromote, true);
    assert.equal((await second.handle(new Request(origin + '/browser/read?view=club-suggestions&group=did:plc:other',
      { headers: { cookie: browserCookie } }))).status, 404);
    const suggest = (action, body, cookie = browserCookie, target = group) => second.handle(new Request(
      origin + '/browser/suggestions?' + new URLSearchParams({ group: target, action }),
      { method: 'POST', headers: { origin, ...(cookie && { cookie }) }, body: new URLSearchParams(body) }));
    assert.equal((await suggest('suggest', { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0001' }, null)).status, 401);
    assert.equal((await suggest('suggest', {}, browserCookie, 'did:plc:other')).status, 404);
    assert.equal((await suggest('suggest', { kind: 'link', url: 'https://example.org/', title: 'Ex', requestId: 'suggest-0001' }))
      .headers.get('location'), '/groups/did%3Aplc%3Aclub/suggestions?suggestion=saved');
    assert.equal((await suggest('withdraw', { ref: 'at:space/one' })).headers.get('location'), '/groups/did%3Aplc%3Aclub/suggestions?suggestion=withdrawn');
    assert.deepEqual(suggested, [
      ['suggest', group, { source: { kind: 'link', url: 'https://example.org/', title: 'Ex' }, note: undefined, requestId: 'suggest-0001' }],
      ['withdraw', group, 'at:space/one']]);
    const post = (cookie, caller, target = group) => second.handle(new Request(
      origin + '/browser/discussion?' + new URLSearchParams({ group: target, section: 'opening', action: 'post' }), {
        method: 'POST', headers: { origin: caller, ...(cookie && { cookie }) },
        body: new URLSearchParams({ text: 'Fixture note', requestId: 'fixture-1' }),
      }));
    assert.equal((await post(undefined, origin)).status, 401);
    assert.equal((await post(browserCookie, 'https://other.test')).status, 403);
    assert.equal((await post(browserCookie, origin, 'did:plc:other')).status, 404);
    assert.equal((await post(browserCookie, origin)).status, 303);
    assert.equal(replies, 1);
    active = false;
    assert.equal((await session()).status, 401);
    active = true;
    const logout = await second.handle(new Request(origin + '/browser/logout', { method: 'POST',
      headers: { origin, cookie: browserCookie } }));
    assert.match(logout.headers.getSetCookie()[0], /Max-Age=0/);
    assert.equal(revoked, 1);
    assert.equal((await session()).status, 401);
  } finally { second.storage.close(); }
});
