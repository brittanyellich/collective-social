import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { clubProgressCollection, clubResponseCollection, spaceClubDiscussion } from '../src/space-club-discussion.mjs';
import { promptDraft } from '../public/section-prompts.js';

const origin = 'https://collective.test';
const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const did = name => 'did:plc:' + name.padEnd(24, 'a');
const me = did('me');
const sam = did('sam');
const groupId = did('club');
const viewer = { id: me, name: 'Me' };
const sections = [
  { id: 'one', name: 'Chapter One', startPage: 1, endPage: 30, range: 'Pages 1–30' },
  { id: 'two', name: 'Chapter Two', startPage: 31, endPage: 60, range: 'Pages 31–60' },
];
const book = { id: 'at://did:plc:lib/buzz.bookhive.book/q', value: { title: 'Quantum Computing', authors: 'A. Author', hiveId: 'bk_abc' } };
const group = (extra = {}) => ({ id: groupId, name: 'Overcommitted', list: [book], memberProfiles: [
  { did: me, name: 'Me', handle: 'me.test' }, { did: sam, name: 'Sam', handle: 'sam.test' }],
club: { book: book.id, current: 'one', sections, meetings: [{ section: sections[0], meeting: { name: 'Talk', startsAt: '2026-12-18T17:00:00Z' } }],
  ...extra } });
const flags = canAsk => ({ spaceWrites: Object.fromEntries(['response', 'progress', 'suggest', 'withdraw'].map(need => [need, { canAsk, has: false }])) });
const post = (ref, actor, text, more = {}) => ({ ref, actor, text, createdAt: '2026-12-15T12:00:00Z', ...more });

function serve(t, data) {
  const seen = [];
  t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target.pathname, '/browser/read');
    seen.push(target.searchParams);
    const value = data(target.searchParams);
    return value instanceof Response ? value : Response.json(value);
  });
  return seen;
}
const visit = path => worker.fetch(new Request(origin + path, { headers: { cookie: 'session=fixture' } }), env);
const page = section => visit(`/groups/${encodeURIComponent(groupId)}/sections/${section}`).then(response => response.text());

test('section header, breadcrumb, schedule and Next come from real fields', async t => {
  serve(t, () => ({ viewer, group: group(), thread: { section: sections[0], finished: false, posts: [] }, ...flags(true) }));
  const html = await page('one');
  assert.match(html, /aria-label="Breadcrumb"[^]*>Overcommitted<\/a>[^]*>Book club<\/a>[^]*<span aria-current="page">Section 1<\/span>/);
  assert.match(html, /<p class="thread-book">Quantum Computing<\/p><h1 id="thread-title">Chapter One<\/h1>/);
  assert.match(html, /Section 1 of 2/);
  assert.match(html, /Pages 1–30/);
  assert.match(html, /Discuss <time datetime="2026-12-18T17:00:00Z">/);
  assert.match(html, /src="\/covers\/bk_abc"/);
  assert.match(html, /about pages 1–30"/);
  assert.match(html, /<li aria-current="page"><span class="thread-step" aria-hidden="true">1<\/span>/);
  assert.match(html, /class="thread-next" href="[^"]+\/sections\/two">Next section/);
  assert.match(html, /Mark section as read<\/button><\/form><p class="thread-note">Spoilers stay hidden/);
});

test('missing fields are omitted: no cover, pages, meetup, prompts or Next', async t => {
  const bare = { id: 'two', name: 'Chapter Two' };
  serve(t, () => ({ viewer, group: { id: groupId, name: 'Overcommitted', list: [], club: { sections: [sections[0], bare], meetings: [] } },
    thread: { section: bare, posts: [] }, ...flags(false) }));
  const html = await page('two');
  assert.doesNotMatch(html, /thread-cover|thread-chip-meetup|thread-chip">Pages|thread-prompts|thread-next|Who’s finished|Discuss /);
  assert.match(html, /Section 2 of 2/);
  assert.match(html, /Be the first to share a thought about this section\./);
});

test('empty thread with prompts shows the card, empty state and JS-only chips', async t => {
  serve(t, () => ({ viewer, group: group(), thread: { section: sections[0], posts: [], prompts: ['What clicked?', 'What next?'] }, ...flags(true) }));
  const html = await page('one');
  assert.match(html, /<h2 id="thread-prompts-title">Questions to get started<\/h2><ol><li>What clicked\?<\/li>/);
  assert.match(html, /<span>No responses yet<\/span>/);
  assert.match(html, /<svg aria-hidden="true"[^>]*>.*<\/svg>\n<p class="thread-empty-title">Nobody has posted yet<\/p><p>Be the first to share a thought about pages 1–30\.<\/p>/);
  assert.match(html, /data-prompt-chips hidden><p>Not sure where to start\? Pick a question\.<\/p><div><button type="button" data-prompt="What clicked\?">/);
  assert.match(html, /<script type="module" src="\/section-prompts.js"><\/script>/);
});

test('empty thread without prompts has no prompts card or chips', async t => {
  serve(t, () => ({ viewer, group: group(), thread: { section: sections[0], posts: [] }, ...flags(true) }));
  const html = await page('one');
  assert.match(html, /Nobody has posted yet/);
  assert.doesNotMatch(html, /thread-prompts|data-prompt|Pick a question|section-prompts\.js/);
});

test('a read failure shows the failure notice, not the empty state', async t => {
  serve(t, () => new Response(null, { status: 502 }));
  const response = await visit(`/groups/${encodeURIComponent(groupId)}/sections/one`);
  assert.ok(response.status >= 400);
  assert.doesNotMatch(await response.text(), /Nobody has posted yet|No responses yet/);
});

test('hidden spoilers stay out of the markup, show a count and a no-JS reveal link instead of the empty state', async t => {
  const seen = serve(t, params => ({ viewer, group: group(), ...flags(true), thread: params.get('spoilers') === 'show'
    ? { section: sections[0], revealed: true, hiddenCount: 0, posts: [post('r1', sam, 'The twist ending', { spoiler: true })] }
    : { section: sections[0], hiddenSpoilers: true, hiddenCount: 1, posts: [] } }));
  let html = await page('one');
  assert.doesNotMatch(html, /twist ending|Nobody has posted yet|No responses yet/);
  assert.match(html, /1 response is hidden as a spoiler until you finish this section\./);
  assert.match(html, /<span>1 response<\/span>/);
  assert.match(html, /<a class="thread-reveal" href="\/groups\/[^"]+\/sections\/one\?spoilers=show#discussion">Show anyway<\/a>/);
  html = await visit(`/groups/${encodeURIComponent(groupId)}/sections/one?spoilers=show`).then(response => response.text());
  assert.equal(seen.at(-1).get('spoilers'), 'show');
  assert.match(html, /The twist ending/);
  assert.match(html, /class="thread-spoiler-tag">Spoiler/);
  assert.doesNotMatch(html, /Show anyway/);
});

test('cards use real names, handles, avatars, times and reply counts from parent refs', async t => {
  serve(t, () => ({ viewer, group: group(), ...flags(true), thread: { section: sections[0], finished: true, posts: [
    post('r1', sam, 'Root post'), post('r2', me, 'First reply', { parent: 'r1' }), post('r3', sam, 'Second reply', { parent: 'r1' }),
    post('r4', me, 'Lonely root') ] } }));
  const html = await page('one');
  assert.match(html, /<span>4 responses<\/span>/);
  assert.match(html, /<strong>Sam<\/strong> <span>@sam\.test<\/span> · <time datetime="2026-12-15T12:00:00Z"/);
  assert.match(html, /src="\/avatars\/did:plc:samaaaaaaaaaaaaaaaaaaaaa"/);
  assert.equal((html.match(/<summary>Reply <span>· 2 replies<\/span><\/summary>/g) ?? []).length, 1);
  assert.equal((html.match(/<summary>Reply<\/summary>/g) ?? []).length, 1);
  assert.match(html, /You’ve read this section/);
  assert.doesNotMatch(html, /Mark section as read/);
});

test('Who’s finished appears only with a complete roster and shows 0 of N with an empty bar', async t => {
  let extra = { sectionRoster: { section: 'one', total: 2, finished: [], members: [me, sam] } };
  serve(t, () => ({ viewer, group: group(extra), thread: { section: sections[0], posts: [] }, ...flags(true) }));
  let html = await page('one');
  assert.match(html, /<strong>0 of 2<\/strong> members have read this section/);
  assert.match(html, /<progress aria-label="Members who finished this section" value="0" max="2"><\/progress>/);
  assert.match(html, /me\.test \(you\)/);
  assert.doesNotMatch(html, /Reading<|<strong>Read<\/strong>/);
  extra = { sectionRoster: { section: 'one', total: 2, finished: [sam], members: [me, sam] } };
  html = await page('one');
  assert.match(html, /<strong>1 of 2<\/strong>/);
  assert.match(html, /sam\.test<\/span><strong>Read<\/strong>/);
  extra = {};
  html = await page('one');
  assert.doesNotMatch(html, /Who’s finished| of 2<\/strong>/);
});

test('#117 gating: read-only members see no composer, reply forms or mark-read', async t => {
  serve(t, () => ({ viewer, group: group(), thread: { section: sections[0], posts: [post('r1', sam, 'Root')] }, ...flags(false) }));
  const html = await page('one');
  assert.doesNotMatch(html, /<form class="thread-composer"|thread-reply-form|Mark section as read|Hide as a spoiler/);
  assert.match(html, /Root/);
});

test('reveal rechecks membership and the section before returning spoilers', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const author = 'did:plc:author';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const value = { $type: clubResponseCollection, section: 'one', createdAt: '2026-12-07T01:00:00Z', text: 'Ending', spoiler: true };
  let member = true;
  const thread = spaceClubDiscussion({ actor, discussion: true,
    membership: async () => member ? { did: actor } : undefined,
    readAgenda: async () => ({ club: { sections: [{ id: 'one', name: 'One' }] } }),
    records: async ({ collection }) => collection === clubProgressCollection ? []
      : [{ uri: `${space}/${author}/${collection}/a`, repo: author, value }] });
  const hiddenRead = await thread(group, 'one');
  assert.deepEqual([hiddenRead.posts.length, hiddenRead.hiddenCount], [0, 1]);
  assert.equal((await thread(group, 'one', { reveal: true })).posts[0].text, 'Ending');
  await assert.rejects(thread(group, 'missing', { reveal: true }), { status: 404 });
  member = false;
  await assert.rejects(thread(group, 'one', { reveal: true }), { status: 404 });
});

test('prompt chips fill an empty draft and never replace an existing one', () => {
  assert.equal(promptDraft('', 'What clicked?'), 'What clicked?');
  assert.equal(promptDraft('  \n', 'What clicked?'), 'What clicked?');
  assert.equal(promptDraft('My draft  ', 'What clicked?'), 'My draft\n\nWhat clicked?');
  assert.equal(promptDraft('My draft\n\nWhat clicked?', 'What clicked?'), 'My draft\n\nWhat clicked?');
});

test('after Show anyway, Reply appears only on roots the writer accepts, and those replies post', async () => {
  const { threadView } = await import('../src/view.mjs');
  const { createDiscussionScope, spaceClubDiscussionWriter } = await import('../src/space-club-discussion-write.mjs');
  const group = 'did:plc:club';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const root = (repo, key, spoiler) => ({ repo, uri: `${space}/${repo}/${clubResponseCollection}/${key}`,
    value: { $type: clubResponseCollection, section: 'one', text: `${key} text`, createdAt: '2026-12-07T01:00:00Z', ...(spoiler && { spoiler }) } });
  const rows = [root(sam, 'open', false), root(sam, 'secret', true), root(me, 'mine', true)];
  let finished = false;
  const records = async ({ collection, uri }) => collection === clubProgressCollection
    ? (finished ? [{ repo: me, uri, value: { $type: collection, section: 'one', finished: true, updatedAt: '2026-12-08T00:00:00Z' } }] : [])
    : rows.filter(row => !uri || row.uri === uri);
  const thread = spaceClubDiscussion({ actor: me, discussion: true, records, membership: async () => ({ did: me }),
    readAgenda: async () => ({ club: { sections: [{ id: 'one', name: 'One' }] } }) });
  const session = { did: me, getTokenInfo: async () => ({ sub: me, scope: createDiscussionScope(group, clubResponseCollection, { discussion: true }) }),
    async fetchHandler(path, init) {
      const { space: target, collection, rkey, record } = JSON.parse(init.body);
      rows.push({ repo: me, uri: `${target}/${me}/${collection}/${rkey}`, value: record });
      return Response.json({ uri: `${target}/${me}/${collection}/${rkey}`, cid: 'bafy' });
    } };
  const writer = spaceClubDiscussionWriter({ actor: me, session, discussion: true, records,
    canWriteSpace: async () => true, readThread: (target, part) => thread(target, part) });
  const page = async () => threadView({ id: group, name: 'G' }, await thread(group, 'one', { reveal: true }),
    { viewer: { id: me }, spaceWrites: true });
  const parents = html => [...html.matchAll(/name="parent" value="([^"]+)"/g)].map(match => match[1].replaceAll('&#39;', "'"));
  let html = await page();
  assert.match(html, /secret text/);
  assert.deepEqual(parents(html).map(ref => ref.split('/').at(-1)), ['open', 'mine']);
  assert.match(html, /Mark this section read to reply/);
  let n = 0;
  for (const parent of parents(html)) await writer.post(group, 'one', { text: 'reply', parent, requestId: `reply-ok-${n += 1}` });
  await assert.rejects(writer.post(group, 'one', { text: 'reply', parent: rows[1].uri, requestId: 'reply-blocked' }), { status: 404 });
  finished = true;
  html = await page();
  assert.deepEqual(parents(html).map(ref => ref.split('/').at(-1)), ['open', 'secret', 'mine']);
  assert.doesNotMatch(html, /Mark this section read to reply/);
  await writer.post(group, 'one', { text: 'reply', parent: rows[1].uri, requestId: 'reply-finished' });
  assert.equal(rows.filter(row => row.value.parent).length, 3);
});

test('reply textarea ids stay unique when different authors reuse a root rkey', async () => {
  const { threadView } = await import('../src/view.mjs');
  const html = threadView({ id: groupId, name: 'G' }, { section: { id: 'one', name: 'One' }, finished: true, posts: [
    post('at:space/x/' + sam + '/c/same', sam, 'A'), post('at:space/x/' + me + '/c/same', me, 'B')] }, { viewer, spaceWrites: true });
  const ids = [...html.matchAll(/<textarea id="([^"]+)"/g)].map(match => match[1]);
  const labels = [...html.matchAll(/<label for="([^"]+)" class="visually-hidden">/g)].map(match => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, 3);
  assert.deepEqual(labels, ids);
});
