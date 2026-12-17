import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';

const origin = 'https://collective.test';
const group = 'did:plc:club';
const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
const book = 'at://did:plc:catalog/buzz.bookhive.book/edition';

test('the Suggestions page shows the merged view, withdraw for own picks and promote for stewards', async t => {
  t.mock.method(globalThis, 'fetch', async target => {
    assert.equal(target.pathname, '/browser/read');
    assert.equal(target.searchParams.get('view'), 'club-suggestions');
    return Response.json({ viewer: { id: 'did:plc:steward', name: 'Steward' }, group: { id: group, name: 'Club' }, canPromote: true, spaceWrites: { suggest: { canAsk: true }, withdraw: { canAsk: true } },
      suggestions: [
        { ref: 'at:space/mine', actor: 'did:plc:steward', mine: true, item: { kind: 'link', url: 'https://example.org/', title: '<b>Mine</b>' }, createdAt: '2026-12-15T00:00:00Z' },
        { ref: 'at:space/theirs', actor: 'did:plc:other', mine: false, item: { kind: 'book', uri: book }, note: 'Great', createdAt: '2026-12-14T00:00:00Z' },
      ] });
  });
  const page = await worker.fetch(new Request(origin + '/groups/' + encodeURIComponent(group) + '/suggestions'), env);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /&lt;b&gt;Mine&lt;\/b&gt;/);
  assert.equal(html.match(/Withdraw/g).length, 1);
  assert.equal(html.match(/Add to group list/g).length, 1);
  assert.match(html, /action="\/browser\/club-space\/edit\/begin"/);
});

test('suggest and withdraw forms are validated and forwarded to the issuer', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (target, options) => {
    calls.push([target.pathname + target.search, Object.fromEntries(new URLSearchParams(options.body))]);
    return new Response(null, { status: 303, headers: { location: '/groups/x/suggestions?suggestion=saved' } });
  });
  const post = (path, body) => worker.fetch(new Request(origin + '/groups/' + encodeURIComponent(group) + path,
    { method: 'POST', headers: { origin }, body: new URLSearchParams(body) }), env);
  assert.equal((await post('/suggestions', { kind: 'book', uri: book, requestId: 'suggest-0001' })).status, 303);
  assert.equal((await post('/suggestions/withdraw', { ref: 'at:space/mine' })).status, 303);
  assert.equal((await post('/suggestions', { kind: 'podcast', requestId: 'suggest-0001' })).status, 400);
  assert.equal((await post('/suggestions', { kind: 'book', uri: book, requestId: 'x' })).status, 400);
  assert.deepEqual(calls.map(([path]) => path), [
    '/browser/suggestions?group=did%3Aplc%3Aclub&action=suggest', '/browser/suggestions?group=did%3Aplc%3Aclub&action=withdraw']);
  assert.deepEqual(calls[1][1], { ref: 'at:space/mine' });
});
