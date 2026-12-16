import assert from 'node:assert/strict';
import test from 'node:test';
import { bookCover, coverUrl } from '../src/book-cover.mjs';

const cid = 'bafkreicvlxserlgdjlebazg24xxwiugajc7oq3qtc5wvn2rmlwtb3ifr3m';
function fixture(blob) {
  const calls = [];
  const fetch = async url => {
    calls.push(String(url));
    if (String(url).startsWith('https://plc.directory/')) return Response.json({ service: [{ id: '#atproto_pds', serviceEndpoint: 'https://catalog.test' }] });
    if (String(url).includes('getRecord')) return blob ? Response.json({ value: { coverBlob: blob } }) : new Response(null, { status: 404 });
    return new Response(new Uint8Array([0xff, 0xd8, 0xff]));
  };
  return { calls, fetch };
}

test('covers come only from the BookHive catalog and only as images', async () => {
  const { calls, fetch } = fixture({ $type: 'blob', ref: { $link: cid }, mimeType: 'image/jpeg', size: 3 });
  const response = await bookCover(new Request('https://app.test/covers/bk_abc'), { fetch });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/jpeg');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.ok(calls.every(url => decodeURIComponent(url).includes('did:plc:enu2j5xjlqsjaylv3du4myh4')), calls.join(' '));
  for (const bad of [{ ref: { $link: cid }, mimeType: 'image/svg+xml', size: 3 }, { ref: { $link: cid }, mimeType: 'image/png', size: 9_000_000 },
    { ref: { $link: '../x' }, mimeType: 'image/png', size: 3 }, undefined]) {
    assert.equal((await bookCover(new Request('https://app.test/covers/bk_abc'), fixture(bad))).headers.get('content-type'), 'image/gif');
  }
  assert.equal(await bookCover(new Request('https://app.test/covers/../etc'), { fetch }), undefined);
  assert.equal(coverUrl('bk_abc'), '/covers/bk_abc');
  assert.equal(coverUrl('x/../y'), undefined);
});
