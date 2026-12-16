import assert from 'node:assert/strict';
import test from 'node:test';
import { timedFetch, upstreamCategory, withTimings } from '../src/server-timing.mjs';
import worker from '../src/worker.mjs';

test('upstream calls are summed by category with no identifiers', async () => {
  const grainOrigins = ['https://groups.test'];
  assert.equal(upstreamCategory('https://groups.test/xrpc/org.atgrp.internal.listMembers?group=did:plc:x', { grainOrigins }), 'grain');
  assert.equal(upstreamCategory('https://pds.test/xrpc/com.atproto.server.getServiceAuth?aud=x', { grainOrigins }), 'svcauth');
  assert.equal(upstreamCategory('https://plc.directory/did:plc:abc'), 'plc');
  assert.equal(upstreamCategory('https://pds.test/xrpc/com.atproto.repo.listRecords?repo=did:plc:abc'), 'pds');
  const fetch = timedFetch(async () => new Response('ok'), { grainOrigins });
  const { header } = await withTimings(async () => {
    await Promise.all([fetch('https://groups.test/xrpc/a'), fetch('https://groups.test/xrpc/b'), fetch('https://plc.directory/did:plc:secret')]);
    return new Response('page');
  });
  assert.match(header, /^grain;dur=\d+;desc="2 calls", plc;dur=\d+;desc="1 call", read;dur=\d+$/);
  assert.doesNotMatch(header, /did:|groups\.test|secret/);
  assert.equal(await (await fetch('https://groups.test/xrpc/a')).text(), 'ok');
});

test('signed-in pages carry the issuer round trip and its breakdown', async (t) => {
  const origin = 'https://preview.test';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ viewer: { id: 'did:plc:reader', name: 'reader' }, groups: [] },
    { headers: { 'server-timing': 'grain;dur=580;desc="1 call", read;dur=600' } }));
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
  const response = await worker.fetch(new Request(origin + '/groups', { headers: { cookie: 'session=fixture' } }), env);
  assert.match(response.headers.get('server-timing'), /^issuer;dur=\d+, grain;dur=580;desc="1 call", read;dur=600$/);
});

test('the Worker forwards only known timing categories with numeric values', async (t) => {
  const origin = 'https://preview.test';
  t.mock.method(globalThis, 'fetch', async () => Response.json({ viewer: { id: 'did:plc:reader', name: 'reader' }, groups: [] },
    { headers: { 'server-timing': 'grain;dur=580;desc="2 calls", did:plc:abc;dur=1, pds;dur=12;desc="did:plc:abc", plc;dur=x, '
      + 'other;dur=3;desc="1 call";extra=1, evil;dur=5, read;dur=600' } }));
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
  const header = (await worker.fetch(new Request(origin + '/groups', { headers: { cookie: 'session=fixture' } }), env)).headers.get('server-timing');
  assert.match(header, /^issuer;dur=\d+, grain;dur=580;desc="2 calls", read;dur=600$/);
  for (const entry of header.split(', ')) {
    assert.match(entry, /^(issuer|grain|svcauth|pds|plc|oauth|other|read);dur=\d+(;desc="\d+ calls?")?$/);
  }
});
