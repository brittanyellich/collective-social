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
      return Response.json(await read({ actor, name: 'reader.test' }, url.searchParams.get('view'), url.searchParams.get('group')));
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
  assert.ok(page.includes('https://bookhive.buzz/books/' + book.value.hiveId));
  assert.doesNotMatch(page, /Add to list/);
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
  assert.doesNotMatch(page, /Post response|Post reply/);
  assert.equal((await read('fixture=outsider')).status, 404);
});

test('hosted profile uses only the signed-in reader’s shelves', async (t) => {
  const origin = 'https://collective.example';
  const issuer = 'https://issuer.example';
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: issuer, GROUPS_SERVICE_KEY: 'fixture' };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(String(url), issuer + '/browser/read?view=shelves');
    if (init.headers.get('cookie') !== 'collective_session=fixture') return new Response(null, { status: 401 });
    return Response.json({
      viewer: { name: 'Reader <example>' },
      shelves: { statuses: [
        { id: 'current', value: { title: 'Current book', authors: 'Author', status: 'buzz.bookhive.book#reading' } },
        { id: 'finished', value: { title: 'Past book', authors: 'Author', status: 'buzz.bookhive.book#finished' } },
      ] },
    });
  });
  const response = await worker.fetch(new Request(origin + '/profile', { headers: { cookie: 'collective_session=fixture' } }), env);
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /Reader &lt;example&gt;/);
  assert.match(html, /1 reading · 1 finished/);
  assert.match(html, /Current book/);
  assert.doesNotMatch(html, /Past book/);
  const signedOut = await worker.fetch(new Request(origin + '/profile'), env);
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.headers.get('location'), '/');
  assert.equal((await worker.fetch(new Request(origin + '/profile/another-account'), env)).status, 404);
});
