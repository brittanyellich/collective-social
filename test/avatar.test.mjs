import assert from 'node:assert/strict';
import test from 'node:test';
import { avatar, avatarUrl } from '../src/avatar.mjs';
import { layout } from '../src/view.mjs';

const did = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
const cid = 'bafkreihuig5k3auph2aaoqzvtcn5do4hky3hv44pzlgdc6p2q2oqahojpu';
const fixture = (blob, endpoint = 'https://groups.test') => async url => {
  url = String(url);
  if (url.startsWith('https://plc.directory/')) return Response.json({ id: did, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: endpoint }] });
  if (url.includes('getRecord')) return Response.json({ value: { avatar: blob } });
  return new Response(new Uint8Array([0xff, 0xd8]));
};

test('avatars are served from the profile record as images only', async () => {
  const good = { $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: 2 };
  const response = await avatar(new Request(`https://app.test/avatars/${did}`), { fetch: fixture(good) });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  for (const [blob, endpoint] of [[{ ...good, mimeType: 'image/svg+xml' }], [{ ...good, size: 5_000_000 }], [undefined], [good, 'http://internal.test']]) {
    assert.equal((await avatar(new Request(`https://app.test/avatars/${did}`), { fetch: fixture(blob, endpoint) })).headers.get('content-type'), 'image/gif');
  }
  assert.equal(await avatar(new Request('https://app.test/avatars/did:web:evil.test'), { fetch: fixture(good) }), undefined);
  assert.equal(avatarUrl('did:web:x'), undefined);
});

test('avatars only reach public https servers, never follow redirects and stream-limit bodies', async () => {
  const good = { $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: 2 };
  const request = () => new Request(`https://app.test/avatars/${did}`);
  for (const endpoint of ['https://127.0.0.1', 'https://[::1]', 'https://169.254.169.254', 'https://localhost', 'https://pds.internal', 'https://pds.test:8443']) {
    const calls = [];
    const fetch = async (url, init) => { calls.push(String(url)); return fixture(good, endpoint)(url, init); };
    assert.equal((await avatar(request(), { fetch })).headers.get('content-type'), 'image/gif', endpoint);
    assert.deepEqual(calls, [`https://plc.directory/${did}`], endpoint);
  }
  const redirects = [];
  const redirecting = async (url, init) => {
    redirects.push(init?.redirect);
    return String(url).includes('getBlob') ? new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }) : fixture(good)(url);
  };
  assert.equal((await avatar(request(), { fetch: redirecting })).headers.get('content-type'), 'image/gif');
  assert.deepEqual(redirects, ['manual', 'manual', 'manual']);
  const huge = async url => String(url).includes('getBlob') ? new Response(new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(65536)); } })) : fixture(good)(url);
  assert.equal((await avatar(request(), { fetch: huge })).headers.get('content-type'), 'image/gif');
  const bigJson = async url => String(url).includes('getRecord') ? new Response('{"value":{"pad":"' + 'x'.repeat(100_000) + '"}}') : fixture(good)(url);
  assert.equal((await avatar(request(), { fetch: bigJson })).headers.get('content-type'), 'image/gif');
});

test('the profile button shows the signed-in reader’s avatar over their initial', () => {
  const page = layout('Home', '', { id: did, name: 'brittany' }, '/');
  assert.match(page, new RegExp(`aria-label="Your profile">b<img src="/avatars/${did}" alt=""`));
});
