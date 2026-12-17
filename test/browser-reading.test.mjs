import assert from 'node:assert/strict';
import test from 'node:test';
import { browserReading } from '../src/browser-reading.mjs';
import { books } from '../src/demo.mjs';
import { bookReference } from '../src/bookhive.mjs';
import worker from '../src/worker.mjs';

test('the browser renders BookHive activity only for a current group membership', async (t) => {
  const book = books.quantum;
  const actor = bookReference(book.uri).repo;
  const group = 'did:plc:overcommitted';
  const other = 'did:plc:outsider';
  const host = { origin: 'https://groups.test', audience: 'did:web:groups.test#atgrp' };
  const origin = 'https://preview.test';
  const issuer = 'https://issuer.test';
  let memberReads = 0;
  const read = browserReading({
    hosts: [host],
    credential: async ({ actor: caller, audience }) => {
      assert.equal(caller, actor);
      assert.equal(audience, host.audience);
      return 'fixture';
    },
    resolveIdentity: async did => ({ did, didDoc: { service: [{
      id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test',
    }] } }),
    async fetch(url) {
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Overcommitted' }] });
      if (url.pathname.endsWith('listMembers')) {
        memberReads += 1;
        assert.equal(url.searchParams.get('group'), group);
        return Response.json({ members: [{ actor: { did: actor, handle: 'reader.test' } }] });
      }
      assert.equal(url.searchParams.get('collection'), 'buzz.bookhive.book');
      return Response.json({ records: [book] });
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, issuer);
    assert.equal(url.pathname, '/browser/read');
    assert.equal(init.headers.get('cookie'), 'session=fixture');
    try {
      const view = url.searchParams.get('view');
      const result = await read({ actor, name: 'reader.test' }, view === 'group-hub' ? 'group' : view, url.searchParams.get('group'));
      return Response.json(view === 'group-hub' ? { ...result, hasClubLists: true, listSummaries: [
        { id: 'suggestions', name: 'Suggestions', count: 1, policy: { kind: 'anyMember' } },
      ] } : result);
    } catch (error) {
      return new Response(null, { status: error.status });
    }
  });
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: issuer, GROUPS_SERVICE_KEY: 'fixture' };
  const visit = path => worker.fetch(new Request(origin + path, { headers: { cookie: 'session=fixture' } }), env);
  assert.equal((await visit('/groups/' + encodeURIComponent(other))).status, 404);
  assert.equal(memberReads, 0);
  const page = await (await visit('/groups/' + encodeURIComponent(group))).text();
  assert.match(page, /Overcommitted/);
  assert.ok(page.includes(book.value.title));
  assert.match(page, /<span>1 member<\/span><span class="group-member-chip">You're a member</);
  assert.match(page, /lists#list-suggestions/);
  assert.match(page, /Suggestions/);
  assert.match(page, /\/club#member-reading/);
  assert.doesNotMatch(page, /Add to list/);
  const detail = await (await visit('/groups/' + encodeURIComponent(group) + '/club')).text();
  assert.ok(detail.includes('https://bookhive.buzz/books/' + book.value.hiveId));
  assert.equal((await visit('/groups/' + encodeURIComponent(other) + '/club')).status, 404);
});


test('hosted rehearsal list route renders only records approved by the issuer', async t => {
  const origin = 'https://preview.test';
  const issuer = 'https://issuer.test';
  const group = 'did:plc:bookclub';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, issuer);
    assert.equal(url.pathname, '/browser/read');
    assert.equal(url.searchParams.get('view'), 'club-lists');
    assert.equal(url.searchParams.get('group'), group);
    if (init.headers.get('cookie') !== 'fixture=member') return new Response(null, { status: 404 });
    return Response.json({ viewer: { id: 'did:plc:reader', name: 'Reader' }, group: { id: group, name: 'Book club' },
      groupLists: { canManage: false, lists: [{ id: 'space-rehearsal', name: 'Collective test list',
        policy: { kind: 'anyMember' }, canAdd: false, entries: [] }] } });
  });
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: issuer, GROUPS_SERVICE_KEY: 'fixture' };
  const read = cookie => worker.fetch(new Request(`${origin}/groups/${encodeURIComponent(group)}/lists`,
    { headers: { cookie } }), env);
  assert.match(await (await read('fixture=member')).text(), /Collective test list/);
  assert.equal((await read('fixture=outsider')).status, 404);
});

test('hosted section renders the approved private thread without write controls', async t => {
  const origin = 'https://preview.test';
  const issuer = 'https://issuer.test';
  const group = 'did:plc:bookclub';
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, issuer);
    assert.equal(url.pathname, '/browser/read');
    assert.equal(url.searchParams.get('view'), 'club-thread');
    assert.equal(url.searchParams.get('section'), 'opening');
    if (init.headers.get('cookie') !== 'fixture=member') return new Response(null, { status: 404 });
    return Response.json({ viewer: { id: 'did:plc:reader', name: 'Reader' }, group: { id: group, name: 'Book club' },
      thread: { section: { name: 'Opening', id: 'opening', range: 'Pages 3–21' },
        posts: [{ ref: 'fixture', name: 'Member', text: 'Private discussion fixture' }] } });
  });
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: issuer, GROUPS_SERVICE_KEY: 'fixture' };
  const read = cookie => worker.fetch(new Request(`${origin}/groups/${encodeURIComponent(group)}/sections/opening`,
    { headers: { cookie } }), env);
  const page = await (await read('fixture=member')).text();
  assert.match(page, /Private discussion fixture/);
  assert.doesNotMatch(page, /<button>Post|Post reply/);
  assert.equal((await read('fixture=outsider')).status, 404);
});

test('hosted profile renders only the signed-in reader’s identity, shelves and book lists', async (t) => {
  const origin = 'https://collective.example';
  const issuer = 'https://issuer.example';
  const book = books.quantum;
  const actor = bookReference(book.uri).repo;
  const listUri = `at://${actor}/social.popfeed.feed.list/reading`;
  const profileUri = `at://${actor}/app.bsky.actor.profile/self`;
  let profileRecord = { uri: profileUri, value: { $type: 'app.bsky.actor.profile',
    displayName: 'Reader <example>', description: 'Public reader bio',
    avatar: { $type: 'blob', ref: { $link: 'bafkreieild25gela42oi3n3yknxt7tbmpd23fzjd4sva5xelwvnahvcfqm' }, mimeType: 'image/jpeg' } } };
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: issuer, GROUPS_SERVICE_KEY: 'fixture' };
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test#atgrp' }],
    credential: async ({ actor: caller, method }) => {
      assert.equal(caller, actor);
      assert.equal(method, 'org.atgrp.internal.getActorGroups');
      return 'fixture';
    },
    resolveIdentity: async did => ({ did, didDoc: { service: [{
      id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test',
    }] } }),
    async fetch(url) {
      if (url.origin === 'https://groups.test') {
        assert.equal(url.pathname, '/xrpc/org.atgrp.internal.getActorGroups');
        assert.equal(url.searchParams.get('actor'), actor);
        return Response.json({ groups: [{ did: 'did:plc:membergroup', displayName: 'Member club' }] });
      }
      assert.equal(url.origin, 'https://pds.test');
      assert.equal(url.searchParams.get('repo'), actor);
      switch (url.searchParams.get('collection')) {
        case 'app.bsky.actor.profile':
          assert.equal(url.pathname, '/xrpc/com.atproto.repo.getRecord');
          assert.equal(url.searchParams.get('rkey'), 'self');
          return Response.json(profileRecord);
        case 'buzz.bookhive.book':
          return Response.json({ records: [book] });
        case 'social.popfeed.feed.list':
          return Response.json({ records: [{ uri: listUri, value: { $type: 'social.popfeed.feed.list', name: 'Weekend reads' } }] });
        case 'social.popfeed.feed.listItem':
          return Response.json({ records: [{ uri: `at://${actor}/social.popfeed.feed.listItem/item`, value: { $type: 'social.popfeed.feed.listItem', listUri, creativeWorkType: 'book',
            identifiers: { hiveId: book.value.hiveId } } }] });
        default:
          assert.fail('Unexpected profile request: ' + url);
      }
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), issuer + '/browser/read?view=profile');
    if (init.headers.get('cookie') !== 'collective_session=fixture') return new Response(null, { status: 401 });
    return Response.json(await read({ actor, name: 'reader.test' }, 'profile'));
  });
  const visit = () => worker.fetch(new Request(origin + '/profile', { headers: { cookie: 'collective_session=fixture' } }), env);
  const response = await visit();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Reader &lt;example&gt;/);
  assert.match(html, /@reader\.test/);
  assert.match(html, /Public reader bio/);
  assert.ok(html.includes(book.value.title));
  assert.match(html, /Book lists<\/h2>.*Weekend reads/s);
  assert.match(html, /Member club/);
  assert.match(html, /https:\/\/cdn.bsky.app\/img\/avatar\//);
  assert.match(response.headers.get('content-security-policy'), /img-src 'self' https:\/\/cdn.bsky.app/);
  assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(html, /<script src="\/account-menu.js" defer>/);
  const finished = await worker.fetch(new Request(origin + '/profile?shelf=finished',
    { headers: { cookie: 'collective_session=fixture' } }), env);
  assert.match(await finished.text(), /shelf=finished" aria-current="page".*No books on this shelf yet/s);

  profileRecord = { ...profileRecord, uri: 'at://did:plc:someoneelse/app.bsky.actor.profile/self' };
  const fallback = await (await visit()).text();
  assert.match(fallback, /reader\.test/);
  assert.doesNotMatch(fallback, /Public reader bio/);
  assert.match(fallback, /Weekend reads/);

  const signedOut = await worker.fetch(new Request(origin + '/profile'), env);
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.headers.get('location'), '/');
  assert.equal((await worker.fetch(new Request(origin + '/profile/another-account'), env)).status, 404);
});

test('a group page resolves each DID once and loads the agenda alongside member reading', async () => {
  const group = 'did:plc:overcommitted';
  const actor = 'did:plc:reader';
  let resolves = 0;
  let readingDone = false;
  let agendaStartedBeforeReading = false;
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test' }],
    credential: async () => 'token',
    resolveIdentity: async did => { resolves += 1; return { did, didDoc: { service: [{
      id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } }; },
    async fetch(url) {
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Overcommitted' }] });
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor, handle: 'reader.test' } }] });
      await new Promise(resolve => setTimeout(resolve, 20));
      readingDone = true;
      return Response.json({ records: [] });
    },
    agenda: async () => { agendaStartedBeforeReading = !readingDone; return { list: [] }; },
  });
  await read({ actor }, 'group', group);
  assert.ok(agendaStartedBeforeReading);
  await read({ actor }, 'group', group);
  assert.equal(resolves, 1);
});

test('a failed DID lookup does not evict the lookup that replaced it', async () => {
  const group = 'did:plc:overcommitted';
  const actor = 'did:plc:reader';
  let attempt = 0;
  let rejectFirst;
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test' }],
    credential: async () => 'token',
    resolveIdentity: did => {
      attempt += 1;
      if (attempt === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      return Promise.resolve({ did, didDoc: { service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } });
    },
    async fetch() { return Response.json({ records: [] }); },
  });
  const pending = read({ actor }, 'shelves').catch(() => 'failed');
  const realNow = Date.now;
  Date.now = () => realNow() + 700_000;
  try { await read({ actor }, 'shelves'); } finally { Date.now = realNow; }
  rejectFirst(new Error('timeout'));
  assert.equal(await pending, 'failed');
  Date.now = () => realNow() + 700_001;
  try { await read({ actor }, 'shelves'); } finally { Date.now = realNow; }
  assert.equal(attempt, 2);
});

test('a group without a club still renders when the agenda returns a plain value', async () => {
  const group = 'did:plc:otherclub';
  const actor = 'did:plc:reader';
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test' }],
    credential: async () => 'token',
    resolveIdentity: async did => ({ did, didDoc: { service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } }),
    async fetch(url) {
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Other' }] });
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [] });
      return Response.json({ records: [] });
    },
    agenda: () => ({ list: [] }),
  });
  const result = await read({ actor }, 'group', group);
  assert.equal(result.group.id, group);
  assert.equal(result.incomplete, false);
});

test('group pages reuse member shelves briefly, and a save clears them', async () => {
  const group = 'did:plc:overcommitted';
  const actor = 'did:plc:reader';
  let agendas = 0;
  let shelfReads = 0;
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test' }],
    credential: async () => 'token',
    resolveIdentity: async did => ({ did, didDoc: { service: [{
      id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } }),
    async fetch(url) {
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Overcommitted' }] });
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor, handle: 'reader.test' } }] });
      shelfReads += 1;
      return Response.json({ records: [] });
    },
    agenda: async () => { agendas += 1; return { list: [], club: { current: 's1', sections: [] } }; },
    sectionProgress: async () => ({ finished: [actor], total: 1 }),
  });
  const first = await read({ actor }, 'group', group);
  const reads = shelfReads;
  assert.ok(reads > 0);
  await read({ actor }, 'group', group);
  assert.equal(shelfReads, reads);
  assert.equal(agendas, 2);
  assert.equal(first.group.club.completion.finished, 1);
  read.forget();
  await read({ actor }, 'group', group);
  assert.ok(shelfReads > reads);
});

test('member reading cards show the BookHive cover for the edition hiveId', async () => {
  const { groupView } = await import('../src/view.mjs');
  const page = groupView({ id: 'g', name: 'G', list: [], reading: [{ member: 'Brittany', memberDid: 'did:plc:4hodhjl2kposuchzvpiviwps',
    book: { uri: 'at://did:plc:4hodhjl2kposuchzvpiviwps/buzz.bookhive.book/x', value: { title: 'T', authors: 'A', hiveId: 'bk_hh26d0IUD2h12hUQauQK' } } }] }, { statuses: [] });
  assert.match(page, /class="spine" aria-hidden="true"><img src="\/covers\/bk_hh26d0IUD2h12hUQauQK" alt=""/);
});

test('My groups tags Book club only on the issuer-configured club, through the real read path', async (t) => {
  const { knownClubCounts } = await import('../src/group-directory.mjs');
  const actor = 'did:plc:readeraaaaaaaaaaaaaaaaaa';
  const club = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  const plain = 'did:plc:plainaaaaaaaaaaaaaaaaaaa';
  const host = { origin: 'https://groups.test', audience: 'did:web:groups.test#atgrp' };
  const read = browserReading({ hosts: [host], knownClubs: knownClubCounts([{ group: club }]),
    credential: async () => 'fixture', resolveIdentity: async did => ({ did, didDoc: { service: [] } }),
    async fetch(url) {
      assert.ok(url.pathname.endsWith('getActorGroups'), 'no reads beyond memberships');
      return Response.json({ groups: [{ did: club, displayName: 'Overcommitted' }, { did: plain, displayName: 'Plain Readers' }] });
    } });
  t.mock.method(globalThis, 'fetch', async url => Response.json(await read({ actor, name: 'reader.test' }, url.searchParams.get('view'))));
  const env = { BROWSER_ORIGIN: 'https://preview.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
  const html = await (await worker.fetch(new Request('https://preview.test/groups', { headers: { cookie: 'session=fixture' } }), env)).text();
  assert.match(html, /<strong>Overcommitted<\/strong>(<small>[^<]*<\/small>)?<span class="my-group-meta"><span class="group-tag">Book club<\/span>/);
  assert.match(html, /<strong>Plain Readers<\/strong><\/span>/);
  assert.equal(html.match(/class="group-tag">Book club</g).length, 1);
  assert.doesNotMatch(html, /Fridays|weekly|Meets /);
});

test('a failed or capped section progress read shows no aggregate and no member statuses', async () => {
  const { threadView } = await import('../src/view.mjs');
  const group = 'did:plc:overcommitted';
  const actor = 'did:plc:reader';
  const read = browserReading({
    hosts: [{ origin: 'https://groups.test', audience: 'did:web:groups.test' }],
    credential: async () => 'token',
    resolveIdentity: async did => ({ did, didDoc: { service: [{
      id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } }),
    async fetch(url) {
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Overcommitted' }] });
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor, handle: 'reader.test' } }] });
      return Response.json({ records: [] });
    },
    agenda: async () => ({ list: [], club: { current: 's1', sections: [{ id: 's1', name: 'One' }] } }),
    sectionProgress: async () => { throw new Error('Group Host returned too many pages'); },
  });
  const result = await read({ actor }, 'group', group, { section: 's1' });
  assert.equal(result.incomplete, true);
  assert.equal(result.group.club.sectionRoster, undefined);
  assert.equal(result.group.club.completion, undefined);
  const html = threadView(result.group, { section: { id: 's1', name: 'One' }, finished: true, posts: [] }, { viewer: { id: actor } });
  assert.doesNotMatch(html, /Who’s finished|<strong>\d+ of \d+<\/strong>|<progress|<strong>Read<\/strong>/);
  assert.match(html, /You’ve read this section/);
});
