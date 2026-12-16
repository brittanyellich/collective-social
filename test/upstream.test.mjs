import assert from 'node:assert/strict';
import test from 'node:test';
import { publicHttpsOrigin, readJson, readLimited, upstreamFetch } from '../src/upstream.mjs';

test('only public-looking https origins are allowed upstream', () => {
  assert.equal(publicHttpsOrigin('https://pds.crate.social/x'), 'https://pds.crate.social');
  assert.equal(publicHttpsOrigin('https://groups.grain.social:443'), 'https://groups.grain.social');
  for (const bad of ['http://pds.example.com', 'https://127.0.0.1', 'https://[::1]', 'https://10.0.0.1', 'https://0x7f.1', 'https://localhost',
    'https://foo.localhost', 'https://metadata.google.internal', 'https://nas.local', 'https://pds.example.com:8443', 'https://u:p@pds.example.com',
    'https://intranet', 'file:///etc/passwd', undefined, 'not a url']) {
    assert.equal(publicHttpsOrigin(bad), undefined, String(bad));
  }
});

test('upstream fetches never follow redirects', async () => {
  let init;
  await upstreamFetch(async (url, options) => { init = options; return new Response(null); }, 'https://pds.example.com');
  assert.equal(init.redirect, 'manual');
  assert.equal(await readLimited(new Response(null, { status: 302, headers: { location: 'https://127.0.0.1/' } }), 10), undefined);
});

test('bodies are read with a streamed byte limit', async () => {
  const stream = (n, chunk = 4) => new ReadableStream({ start(c) { for (let i = 0; i < n; i += chunk) c.enqueue(new Uint8Array(Math.min(chunk, n - i))); c.close(); } });
  assert.equal((await readLimited(new Response(stream(8)), 8)).byteLength, 8);
  let pulled = 0;
  const endless = new ReadableStream({ pull(c) { pulled++; c.enqueue(new Uint8Array(1024)); } });
  assert.equal(await readLimited(new Response(endless), 4096), undefined);
  assert.ok(pulled < 10);
  assert.equal(await readLimited(new Response('x', { headers: { 'content-length': '999999' } }), 10), undefined);
  assert.deepEqual(await readJson(Response.json({ a: 1 })), { a: 1 });
  assert.equal(await readJson(new Response('{"a":"' + 'x'.repeat(100) + '"}'), 50), undefined);
  assert.equal(await readJson(new Response('nope')), undefined);
});
