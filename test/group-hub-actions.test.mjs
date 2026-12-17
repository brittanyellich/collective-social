import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browserSessions } from '../src/browser-session.mjs';
import { openIssuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';
import { rehearsalList } from '../src/club-space-rehearsal.mjs';
import worker from '../src/worker.mjs';

const actor = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
const origin = 'https://browser.test';
const cookieOf = response => response.headers.getSetCookie().filter(value => !/=;/.test(value)).map(value => value.split(';')[0]);

async function hubData(t, { steward = false, member = true, suggestions = async () => ({ suggestions: [] }) } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'collective-hub-actions-'));
  const storage = openIssuerStorage(join(directory, 'state.sqlite'));
  t.after(() => { storage.close(); rmSync(directory, { recursive: true, force: true }); });
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const store = kind => oauthStore({ storage, secret, clientId: 'https://issuer.test/browser/atproto/client.json', kind });
  const base = did => ({ did, getTokenInfo: async () => ({ sub: did, scope: 'atproto' }), fetchHandler: async () => Response.json({ did }) });
  const club = { group, meeting: true, schedule: true, edit: {}, isSteward: async () => steward,
    readLists: async () => ({ canManage: false, lists: [{ id: rehearsalList, name: 'Collective test list', entries: [], policy: { kind: 'anyMember' } },
      { id: 'other', name: 'Other', entries: [], policy: { kind: 'anyMember' } }] }),
    suggestions: async () => ({ list: suggestions }),
    spaceWrite: { scope: 'atproto', canAsk: async (did, target, need) => member && target === group && need === 'suggest', has: async () => false } };
  const handle = browserSessions({ origin, attempts: store('browser-attempt'), sessions: store('browser-session'), scope: 'atproto',
    resolveAccountId: async () => actor, club,
    read: Object.assign(async (_saved, _view, target) => {
      if (!member) throw Object.assign(new Error('not a member'), { status: 404 });
      return { viewer: { id: actor, name: 'reader.test' }, groups: [], group: { id: target, name: 'Overcommitted', memberCount: 3, list: [], reading: [] } };
    }, { forget() {} }),
    client: { restore: async did => base(did), revoke: async () => {} },
    clientFor: ({ attempt }) => ({ authorize: async () => new URL('https://pds.test/login'), callback: async () => ({ state: attempt, session: base(actor) }) }) });
  const login = await handle(new Request(origin + '/browser/login', { method: 'POST',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ account: 'reader.test' }) }));
  const done = await handle(new Request(origin + '/browser/callback?state=x', { headers: { cookie: cookieOf(login)[0] } }));
  return handle(new Request(origin + '/browser/read?view=group-hub&group=' + group, { headers: { cookie: cookieOf(done)[0] } }));
}

test('hub capability flags reuse the steward check, the Lists-page edit gate and the suggest consent check', async t => {
  const plain = await (await hubData(t)).json();
  assert.equal(plain.canScheduleReading, undefined);
  assert.equal(plain.canManageLists, undefined);
  assert.equal(plain.listSummaries.some(list => list.canAddLink), false);
  assert.equal(plain.spaceWrites.suggest.canAsk, true);
  const steward = await (await hubData(t, { steward: true })).json();
  assert.equal(steward.canScheduleReading, true);
  assert.deepEqual(steward.listSummaries.filter(list => list.canAddLink).map(list => list.id), [rehearsalList]);
  assert.equal((await hubData(t, { member: false })).status, 404);
});

const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
async function page(t, extra, status = 200) {
  t.mock.method(globalThis, 'fetch', async () => status === 200 ? Response.json({ viewer: { id: actor, name: 'Me' }, groups: [],
    group: { id: group, name: 'Overcommitted', initials: 'O', memberCount: 3, list: [], reading: [] }, hasClubLists: true, hasSuggestions: true,
    listSummaries: [{ id: rehearsalList, name: 'Collective test list', count: 0, policy: { kind: 'anyMember' }, ...(extra.canAddLink && { canAddLink: true }) }], ...extra })
    : new Response(null, { status }));
  const response = await worker.fetch(new Request(origin + '/groups/' + encodeURIComponent(group), { headers: { cookie: 'session=fixture' } }), env);
  return { status: response.status, html: await response.text() };
}
const hub = '/groups/' + encodeURIComponent(group);

test('a plain member sees only Suggest a book, linking to the existing picker', async t => {
  const { html } = await page(t, { spaceWrites: { suggest: { canAsk: true, has: false } } });
  assert.match(html, new RegExp(`href="${hub}/suggestions#suggest-query">Suggest a book<`));
  assert.doesNotMatch(html, /Schedule a reading|New list|Add a book/);
  assert.match(html, /<span>3 members<\/span>/);
});

test('a steward sees Schedule a reading, New list and Add a book linking to existing forms', async t => {
  const { html } = await page(t, { canScheduleReading: true, canSeedRehearsal: true, clubSpaceVerifiedAt: '2026-12-01', canAddLink: true });
  assert.match(html, new RegExp(`href="${hub}/club\\?schedule=1#schedule-reading">Schedule a reading<`));
  assert.match(html, new RegExp(`href="${hub}#club-space">.*New list<`));
  assert.match(html, new RegExp(`href="${hub}/lists#list-${rehearsalList}">Add a book<`));
  assert.doesNotMatch(html, /Suggest a book/);
});

test('list managers get New list pointing at the existing settings form', async t => {
  const { html } = await page(t, { canManageLists: true });
  assert.match(html, new RegExp(`href="${hub}/settings">.*New list<`));
});

test('a non-member gets no group page', async t => {
  assert.equal((await page(t, {}, 404)).status, 404);
});

test('hub suggestion preview: top three from the member read, omitted on failure, none for non-members', async t => {
  const rows = ['One', 'Two', 'Three', 'Four'].map(title => ({ book: { title, hiveId: 'bk_' + title }, item: { kind: 'book' } }));
  const ok = await (await hubData(t, { suggestions: async () => ({ suggestions: rows }) })).json();
  assert.deepEqual(ok.suggestionPreview.map(row => row.title), ['One', 'Two', 'Three']);
  const failed = await hubData(t, { suggestions: async () => { throw new Error('host down'); } });
  assert.equal(failed.status, 200);
  assert.equal((await failed.json()).suggestionPreview, undefined);
  assert.equal((await hubData(t, { member: false, suggestions: async () => ({ suggestions: rows }) })).status, 404);
});

test('hub renders the suggestion preview with a link to the full page', async t => {
  const { html } = await page(t, { suggestionPreview: [{ title: 'Kindred' }, { title: 'Piranesi' }] });
  assert.match(html, /<ul class="group-hub-suggestions"[^>]*>.*Kindred.*Piranesi/s);
  assert.match(html, new RegExp(`href="${hub}/suggestions">See suggestions<`));
  assert.doesNotMatch((await page(t, {})).html, /group-hub-suggestions/);
});

test('Schedule a reading arrives on the open steward form; closed without the param; no form for non-stewards', async t => {
  const club = async (query, steward) => {
    t.mock.method(globalThis, 'fetch', async () => Response.json({ viewer: { id: actor, name: 'Me' }, groups: [],
      ...(steward && { canScheduleFirstMeeting: true }), group: { id: group, name: 'Overcommitted', initials: 'O', list: [], reading: [] } }));
    return (await worker.fetch(new Request(origin + hub + '/club' + query, { headers: { cookie: 'session=fixture' } }), env)).text();
  };
  assert.match(await club('?schedule=1', true), /<details class="panel" id="schedule-reading" open>/);
  assert.match(await club('', true), /<details class="panel" id="schedule-reading">/);
  assert.doesNotMatch(await club('?schedule=1', false), /schedule-reading|Schedule the first meetup/);
});
