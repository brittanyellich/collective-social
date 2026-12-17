import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { maxSubrequests, concurrency, followCacheKey, followReading, follows, homeReading, isRecentReading, maxFollows, maxReaders, memberReading } from '../src/follow-reading.mjs';
import { home, sectionDue } from '../src/view.mjs';

const day = 86_400_000;
const now = Date.parse('2026-12-16T12:00:00Z');
const ago = days => new Date(now - days * day).toISOString();
const did = n => 'did:plc:' + String(n).padStart(24, 'a').replace(/[^a-z2-7]/g, 'b');
const viewer = did('viewer');
const book = (repo, title, at, status = 'buzz.bookhive.defs#reading', extra = {}) => ({ uri: `at://${repo}/buzz.bookhive.book/${title.length}${title.charCodeAt(0)}`,
  value: { $type: 'buzz.bookhive.book', status, title, authors: 'A', hiveId: 'bk_' + title.replace(/\W/g, ''), createdAt: at, ...extra } });

function memoryCache() {
  const store = new Map();
  return { store, match: async key => store.get(key)?.clone(), put: async (key, response) => { store.set(key, response); } };
}

// A fake public network: AppView follows, PLC documents and PDS book records.
function network({ people = [], shelves = {}, profile } = {}) {
  const calls = [];
  let active = 0;
  let peak = 0;
  const fetch = async input => {
    const url = new URL(input);
    calls.push(url);
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setImmediate(resolve));
    active -= 1;
    if (url.origin === 'https://public.api.bsky.app' && url.pathname.endsWith('getFollows')) {
      return Response.json({ subject: { did: url.searchParams.get('actor') }, follows: people });
    }
    if (url.origin === 'https://public.api.bsky.app' && url.pathname.endsWith('getProfile')) {
      return profile ? Response.json({ did: url.searchParams.get('actor'), ...profile }) : new Response(null, { status: 404 });
    }
    if (url.origin === 'https://plc.directory') {
      const id = url.pathname.slice(1);
      return Response.json({ id, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example.com' }] });
    }
    if (url.origin === 'https://pds.example.com') return Response.json({ records: shelves[url.searchParams.get('repo')] ?? [] });
    return new Response(null, { status: 404 });
  };
  return { fetch, calls, peak: () => peak };
}

test('recent reading is status reading, updated or created within 30 days', () => {
  assert.equal(isRecentReading(book(viewer, 'A', ago(29)).value, now), true);
  assert.equal(isRecentReading(book(viewer, 'A', ago(31)).value, now), false);
  assert.equal(isRecentReading(book(viewer, 'A', ago(90), undefined, { updatedAt: ago(2) }).value, now), true);
  assert.equal(isRecentReading(book(viewer, 'A', ago(2), undefined, { updatedAt: ago(40) }).value, now), false);
  assert.equal(isRecentReading(book(viewer, 'A', ago(1), 'buzz.bookhive.defs#finished').value, now), false);
  assert.equal(isRecentReading(book(viewer, 'A', 'not a date').value, now), false);
  assert.equal(isRecentReading(book(viewer, 'A', new Date(now + 10 * day).toISOString()).value, now), false);
});

test('follows read one bounded AppView page and are cached by viewer DID only', async () => {
  const people = Array.from({ length: 150 }, (_, index) => ({ did: did('p' + 'abcdefghijklmnopqrstuvwxyz'[index % 26].repeat(1 + Math.floor(index / 26))), handle: `p${index}.test` }));
  const net = network({ people });
  const cache = memoryCache();
  const first = await follows(viewer, { fetch: net.fetch, cache });
  assert.ok(first.length <= maxFollows);
  assert.equal(net.calls[0].origin, 'https://public.api.bsky.app');
  assert.equal(net.calls[0].searchParams.get('limit'), String(maxFollows));
  assert.deepEqual([...cache.store.keys()], [followCacheKey(viewer)]);
  assert.equal(followCacheKey(viewer), 'https://home-cache.collective.invalid/follows/' + encodeURIComponent(viewer));
  await follows(viewer, { fetch: net.fetch, cache });
  assert.equal(net.calls.length, 1);
});

test('only a bounded number of followed readers are read, a few at a time', async () => {
  const people = Array.from({ length: 60 }, (_, index) => ({ did: did('r' + 'abcdefghijklmnopqrstuvwxyz'[index % 26].repeat(1 + Math.floor(index / 26))) }));
  const net = network({ people });
  await followReading(viewer, { fetch: net.fetch, now });
  const plc = net.calls.filter(url => url.origin === 'https://plc.directory');
  assert.equal(plc.length, maxReaders);
  assert.ok(net.peak() <= concurrency);
});

const alice = did('alice');
const bob = did('bob');
const group = { id: 'did:plc:group', name: 'Overcommitted', reading: [{ member: 'Alice', memberDid: alice, book: book(alice, 'Club pick', ago(1)) },
  { member: 'Me', memberDid: viewer, book: book(viewer, 'Mine', ago(1)) }] };

test('a group label shows only for followed readers verified in the viewer’s own group view', async () => {
  const net = network({ people: [{ did: alice, handle: 'alice.test' }, { did: bob, handle: 'bob.test', displayName: 'Bob' }],
    shelves: { [alice]: [book(alice, 'Recent', ago(3))], [bob]: [book(bob, 'Newer', ago(1)), book(bob, 'Old', ago(60))] } });
  const { source, items } = await homeReading(viewer, group, { fetch: net.fetch, now });
  assert.equal(source, 'follows');
  assert.deepEqual(items.map(item => [item.name, item.book.value.title, item.group]), [['Bob', 'Newer', undefined], ['alice.test', 'Recent', 'Overcommitted']]);
  assert.ok(!net.calls.some(url => /listMembers|getActorGroups/.test(url.pathname)));
});

test('falls back to the viewer’s group members only when no followed reader has recent reading', async () => {
  const net = network({ people: [{ did: bob }], shelves: { [bob]: [book(bob, 'Old', ago(60))] } });
  const { source, items } = await homeReading(viewer, group, { fetch: net.fetch, now });
  assert.equal(source, 'members');
  assert.deepEqual(items.map(item => [item.name, item.group]), [['Alice', 'Overcommitted']]);
  assert.deepEqual(memberReading(viewer, undefined), []);
  const failed = await homeReading(viewer, undefined, { fetch: async () => { throw new Error('offline'); }, now });
  assert.deepEqual(failed, { source: 'members', items: [] });
});

const club = { id: 'did:plc:group', name: 'Overcommitted', initials: 'O', description: 'Books', reading: [],
  list: [{ id: 'b1', value: { title: 'The AGI Chronicles', hiveId: 'bk_abc' } }],
  club: { book: 'b1', current: 's1', sections: [{ id: 's1', name: 'Part one' }], completion: { finished: 0, total: 3, viewerFinished: false } } };

test('home leaves out absent values instead of placeholders', () => {
  const page = home({ id: viewer, name: viewer }, [club], club, { reading: { source: 'members', items: [] }, canWrite: true });
  assert.match(page, /Welcome back, did:plc:/);
  assert.doesNotMatch(page, /Next meetup|Due<|\[|undefined|null/);
  assert.match(page, /This section<\/p><p>Part one<\/p>/);
  assert.match(page, /<img src="\/covers\/bk_abc"/);
  assert.match(page, /action="\/groups\/did%3Aplc%3Agroup\/sections\/s1\/finish"><button>Mark section read/);
  assert.match(page, /href="\/groups\/did%3Aplc%3Agroup\/club">Open group/);
  assert.doesNotMatch(home({ id: viewer, name: viewer }, [club], club), /Mark section read/);
  const finished = home({ id: viewer, name: 'me.test' }, [club], { ...club, club: { ...club.club, completion: { viewerFinished: true } } }, { canWrite: true });
  assert.doesNotMatch(finished, /Mark section read/);
  assert.match(finished, /You finished this section/);
  const noProgress = home({ id: viewer, name: 'me.test' }, [club], { ...club, club: { ...club.club, completion: undefined } });
  assert.doesNotMatch(noProgress, /Mark section read/);
});

test('home welcomes by display name, then handle, and shows the next meetup and due date', () => {
  const startsAt = new Date(Date.now() + 2 * day).toISOString();
  const withMeeting = { ...club, club: { ...club.club, meeting: { name: 'M', startsAt } } };
  const page = home({ id: viewer, name: 'me.test' }, [withMeeting], withMeeting, { profile: { displayName: 'Brittany', handle: 'me.test' } });
  assert.match(page, /<p>me.test<\/p><h1>Welcome back, Brittany<\/h1>/);
  assert.match(page, /Next meetup: <strong><time/);
  assert.match(page, /Due<\/p><p>/);
  assert.match(home({ id: viewer, name: 'me.test' }, [], undefined), /Welcome back, me.test/);
});

test('home has graceful empty states and a See all link only when there is more', () => {
  const page = home({ id: viewer, name: 'new.test' }, [], undefined);
  assert.match(page, /Find your book club/);
  assert.match(page, /Nothing to show yet/);
  assert.match(page, /You haven’t joined a group yet/);
  assert.doesNotMatch(page, /See all/);
  const items = Array.from({ length: 8 }, (_, index) => ({ name: 'R' + index, book: book(alice, 'Book ' + index, ago(1)) }));
  const many = home({ id: viewer, name: 'me.test' }, [], undefined, { reading: { source: 'follows', items } });
  assert.match(many, /What people you follow are reading/);
  assert.match(many, /href="\/\?reading=all">See all/);
  assert.equal(many.match(/class="home-read"/g).length, 6);
  const all = home({ id: viewer, name: 'me.test' }, [], undefined, { reading: { source: 'follows', items }, all: true });
  assert.equal(all.match(/class="home-read"/g).length, 8);
});

test('signed-in Home keeps the existing CSP and reads only public follow data', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const net = network({ people: [{ did: alice, handle: 'alice.test' }], shelves: { [alice]: [book(alice, 'Recent', new Date(Date.now() - day).toISOString())] },
    profile: { displayName: 'Brittany', handle: 'me.test' } });
  const issuer = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    if (url.origin === 'https://issuer.test') {
      issuer.push(url.pathname + url.search);
      return Response.json({ viewer: { id: viewer, name: 'me.test' }, groups: [club], group: { ...club, reading: group.reading } });
    }
    return net.fetch(input, init);
  };
  const env = { BROWSER_ORIGIN: 'https://collective.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'k', ASSETS: { fetch: () => new Response('') } };
  const response = await worker.fetch(new Request('https://collective.test/', { headers: { cookie: 'session=x' } }), env);
  const body = await response.text();
  assert.equal(response.status, 200);
  assert.deepEqual(issuer, ['/browser/read?view=home']);
  assert.equal(response.headers.get('content-security-policy'),
    "default-src 'none'; img-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; script-src 'self'");
  assert.match(body, /Welcome back, Brittany/);
  assert.match(body, /<strong>alice.test<\/strong><br>Overcommitted/);
  assert.doesNotMatch(body, /session=x|token/i);
  assert.ok(net.calls.every(url => ['https://public.api.bsky.app', 'https://plc.directory', 'https://pds.example.com'].includes(url.origin)));
});

// Route-level: worker.fetch with a fake issuer (the viewer's authorized home view) and fake public network.
async function homeRoute(t, { people = [], shelves = {}, data = {}, wrap = fetch => fetch }) {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const net = network({ people, shelves, profile: { displayName: 'Brittany', handle: 'me.test' } });
  const slow = wrap(net.fetch);
  globalThis.fetch = async (input, init) => new URL(input).origin === 'https://issuer.test'
    ? Response.json({ viewer: { id: viewer, name: 'me.test' }, groups: [club], group: { ...club, reading: group.reading }, ...data })
    : slow(input, init);
  const env = { BROWSER_ORIGIN: 'https://collective.test', GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'k', ASSETS: { fetch: () => new Response('') } };
  const started = Date.now();
  const response = await worker.fetch(new Request('https://collective.test/', { headers: { cookie: 'session=x' } }), env);
  return { body: await response.text(), ms: Date.now() - started, net, response };
}
const recent = () => new Date(Date.now() - day).toISOString();
const verifiedGroup = { ...group, reading: [{ member: 'Alice A', memberDid: alice, memberHandle: 'alice.test', book: book(alice, 'Club pick', ago(1)) }] };

test('route: follows come first, with display name and @handle', async t => {
  const { body } = await homeRoute(t, { people: [{ did: bob, handle: 'bob.test', displayName: 'Bob' }], shelves: { [bob]: [book(bob, 'Followed book', recent())] } });
  assert.match(body, /What people you follow are reading/);
  assert.match(body, /<strong>Bob<\/strong> <span class="home-read-handle">@bob.test<\/span><\/p>/);
  assert.doesNotMatch(body, /Club pick/);
});

test('route: shared-group members only when no followed reader has recent reading', async t => {
  const { body } = await homeRoute(t, { people: [{ did: bob, handle: 'bob.test' }], shelves: { [bob]: [book(bob, 'Stale', ago(60))] },
    data: { group: { ...club, reading: verifiedGroup.reading } } });
  assert.match(body, /What members are reading/);
  assert.match(body, /<strong>Alice A<\/strong> <span class="home-read-handle">@alice.test<\/span><br>Overcommitted/);
  assert.doesNotMatch(body, /Stale/);
});

test('route: group attribution only for verified roster members', async t => {
  const { body } = await homeRoute(t, { people: [{ did: alice, handle: 'alice.test' }, { did: bob, handle: 'bob.test' }],
    shelves: { [alice]: [book(alice, 'Alice read', recent())], [bob]: [book(bob, 'Bob read', recent())] },
    data: { group: { ...club, reading: verifiedGroup.reading } } });
  assert.match(body, /<strong>alice.test<\/strong><br>Overcommitted/);
  assert.match(body, /<strong>bob.test<\/strong><\/p>/);
});

test('route: no invented meetup, section, due date or cadence; mark-read needs browser writes', async t => {
  const bare = { id: 'did:plc:group', name: 'Overcommitted', initials: 'O', reading: [], list: [{ id: 'b1', value: { title: 'Pick' } }],
    club: { book: 'b1', current: 's9', sections: [], meetings: [{ eventKey: 'old', section: { id: 's9' }, meeting: { name: 'Past', startsAt: ago(3) } }], eventKey: 'old', meeting: { name: 'Past', startsAt: ago(3) } } };
  const { body } = await homeRoute(t, { data: { groups: [bare], group: bare } });
  assert.doesNotMatch(body, /Next meetup|Due<|This section|Meets |Mark section read|undefined|\[/);
  const soon = new Date(Date.now() + 2 * day).toISOString();
  const later = new Date(Date.now() + 9 * day).toISOString();
  const planned = { ...bare, club: { ...bare.club, current: 's1', eventKey: 'k2', sections: [{ id: 's1', name: 'Part one' }],
    meetings: [{ eventKey: 'k1', section: { id: 's0' }, meeting: { startsAt: soon } }, { eventKey: 'k2', section: { id: 's1' }, meeting: { startsAt: later } }] } };
  assert.equal(sectionDue(planned.club), later);
  assert.equal(sectionDue({ ...planned.club, meetings: planned.club.meetings.slice(0, 1) }), undefined);
  const writable = await homeRoute(t, { data: { groups: [planned], group: planned, spaceWrites: { progress: { canAsk: true, has: false } } } });
  assert.match(writable.body, /Mark section read/);
  const readOnly = await homeRoute(t, { data: { groups: [planned], group: planned, spaceWrites: { progress: { canAsk: false, has: false } } } });
  assert.doesNotMatch(readOnly.body, /Mark section read/);
});

test('route: a slow upstream can’t hold Home past the feed deadline, and subrequests stay bounded', async t => {
  const people = Array.from({ length: 60 }, (_, index) => ({ did: did('s' + 'abcdefghijklmnopqrstuvwxyz'[index % 26].repeat(1 + Math.floor(index / 26))) }));
  // Every PDS read hangs forever; only the follows list and PLC answer.
  let calls = 0;
  const { body, ms } = await homeRoute(t, { people, data: { group: { ...club, reading: verifiedGroup.reading } },
    wrap: fetch => (input, init) => (calls += 1, new URL(input).origin === 'https://pds.example.com' ? new Promise(() => {}) : fetch(input, init)) });
  assert.ok(ms < 2500, `took ${ms}ms`);
  assert.match(body, /What members are reading/);
  assert.ok(calls <= maxSubrequests && maxSubrequests < 50, `${calls} calls`);
  assert.equal(maxSubrequests, 28);
});
