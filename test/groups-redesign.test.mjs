import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';

const origin = 'https://collective.test';
const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const did = name => 'did:plc:' + name.padEnd(24, 'a');
const viewer = { id: did('me'), name: 'Me' };
const longTitle = 'The Extremely Long Named Reading Circle For People Who Read Very Long Books Slowly';

function serve(t, data) {
  t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target.pathname, '/browser/read');
    return Response.json(data(target.searchParams));
  });
}
const visit = path => worker.fetch(new Request(origin + path, { headers: { cookie: 'session=fixture' } }), env);

test('Groups renders only real counts and Collective club tags, with Join, Joined and Load more', async t => {
  serve(t, params => ({ viewer, groups: [
    { id: did('mine'), name: 'Overcommitted', initials: 'O', description: 'A podcast book club', club: { current: 'a' } },
    { id: did('plain'), name: 'Plain', initials: 'P', description: '' },
  ], directory: { query: params.get('q') ?? '', clubs: false, canJoin: true, cursor: 'next', groups: [
    { id: did('mine'), name: 'Overcommitted', handle: 'over.test', joinPolicy: 'open', joined: true, clubs: 1 },
    { id: did('open'), name: longTitle, handle: 'long.test', joinPolicy: 'open' },
    { id: did('ask'), name: 'Asking', handle: 'ask.test', joinPolicy: 'approval', clubs: 0 },
  ] } }));
  const page = await visit('/groups?q=read');
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /; script-src 'self'; connect-src 'self'$/);
  const html = await page.text();
  assert.match(html, /<nav aria-label="Main navigation">.*aria-current="page">Groups</);
  assert.match(html, /class="account-menu"/);
  assert.match(html, /<h2 id="group-discovery-title">Discover groups<\/h2>/);
  assert.doesNotMatch(html, /\d+ members?\b/);
  assert.doesNotMatch(html, /Fridays|weekly|monthly|Meets /i);
  assert.match(html, /<strong>Overcommitted<\/strong><small>A podcast book club<\/small><span class="my-group-meta"><span class="group-tag">Book club<\/span>/);
  assert.match(html, /<strong>Plain<\/strong><\/span>/);
  assert.equal(html.match(/book clubs? on Collective</g).length, 1);
  assert.match(html, />1 book club on Collective</);
  assert.match(html, /data-policy="joined">Joined<\/span><a class="group-card-open" href="\/groups\/did%3Aplc%3Amine/);
  assert.match(html, /aria-label="Join The Extremely Long Named/);
  assert.match(html, /aria-label="Request to join Asking"/);
  assert.match(html, new RegExp(`<h3>${longTitle}</h3>`));
  assert.match(html, /class="group-more" rel="next" href="\/groups\?q=read&amp;cursor=next">Load more groups</);
  assert.doesNotMatch(html, /Try again/);
});

test('Groups shows a partial-failure Try again and only says no club exists when it is true', async t => {
  let directory = { query: '', clubs: true, incomplete: true, groups: [] };
  serve(t, () => ({ viewer, groups: [], directory }));
  let html = await (await visit('/groups?clubs=1')).text();
  assert.match(html, /Some groups could not be loaded.<\/span> <a href="\/groups\?clubs=1">Try again<\/a>/);
  assert.doesNotMatch(html, /No groups with a book club/);
  directory = { query: '', clubs: true, groups: [] };
  html = await (await visit('/groups?clubs=1')).text();
  assert.match(html, /No groups with a book club on Collective\./);
  directory = { query: 'zz', clubs: false, groups: [] };
  html = await (await visit('/groups?q=zz')).text();
  assert.match(html, /No public groups match this search\./);
  assert.doesNotMatch(html, /book club on Collective/);
  directory = { query: '', clubs: false, groups: [{ id: did('x'), name: 'X', joinPolicy: 'open' }], canJoin: false, joinNeedsConsent: true };
  html = await (await visit('/groups')).text();
  assert.doesNotMatch(html, /<button class="group-join"/);
  assert.match(html, /Sign out and sign back in to approve joining groups/);
});

test('the group page shows only authorized member faces and existing list links', async t => {
  const group = did('over');
  const book = id => ({ id, value: { title: 'Book ' + id, authors: 'A' }, href: 'https://pdsls.dev/' + id });
  let extra = {};
  serve(t, () => ({ viewer, group: { id: group, name: 'Overcommitted', initials: 'O', description: '', list: [],
    reading: [{ member: 'Brittany', memberDid: did('brit'), book: book('one') }, { member: 'Brittany', memberDid: did('brit'), book: book('two') }] },
  ...extra }));
  let page = await visit('/groups/' + encodeURIComponent(group));
  const html = await page.text();
  assert.match(html, /<a class="group-back" href="\/groups">.*All groups<\/a>/);
  assert.equal(html.match(/class="group-faces"[^]*?<\/span><\/span>/)[0].match(/class="avatar"/g).length, 1);
  assert.doesNotMatch(html, /\d+ members?\b/);
  assert.match(html, /You're a member/);
  assert.match(html, /No reading assignment is scheduled yet./);
  assert.match(html, /No group lists are available./);
  assert.doesNotMatch(html, /New list|Add a book|Schedule a reading|Suggest a book/);
  assert.match(html, /Book one/);
  extra = { hasClubLists: true, hasSuggestions: true, listSummaries: [{ id: 'l1', name: 'Next up', count: 0, policy: { kind: 'anyMember' } }] };
  page = await (await visit('/groups/' + encodeURIComponent(group))).text();
  assert.match(page, /This list is empty./);
  assert.match(page, /href="\/groups\/did%3Aplc%3Aoveraaaaaaaaaaaaaaaaaaaa\/lists#list-l1">Open list</);
  assert.match(page, /\/suggestions">See suggestions</);
  assert.doesNotMatch(page, /New list|Add a book/);
});

test('member counts show wherever the payload carries one, and only there', async t => {
  serve(t, () => ({ viewer, groups: [{ id: did('mine'), name: 'Counted', initials: 'C', memberCount: 3 }, { id: did('two'), name: 'Uncounted', initials: 'U' }],
    directory: { query: '', clubs: false, groups: [{ id: did('pub'), name: 'Public', joinPolicy: 'open', memberCount: 12 }, { id: did('anon'), name: 'Anon', joinPolicy: 'open' }] } }));
  const html = await (await visit('/groups')).text();
  assert.match(html, /<strong>Counted<\/strong><span class="my-group-meta"><span>3 members<\/span>/);
  assert.match(html, /<strong>Uncounted<\/strong><\/span>/);
  assert.match(html, /<h3>Public<\/h3><p class="discovered-group-count">12 members<\/p>/);
  assert.match(html, /<h3>Anon<\/h3><\/div>/);
});
