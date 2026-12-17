import assert from 'node:assert/strict';
import test from 'node:test';
import { handleTypeahead, typeaheadQuery } from '../src/handle-typeahead.mjs';
import { signInView } from '../src/view.mjs';

const did = 'did:plc:4hodhjl2kposuchzvpiviwps';
const appView = actors => {
  const calls = [];
  const fetch = async (url, init) => { calls.push({ url: new URL(url), init }); return Response.json({ actors }); };
  return { calls, fetch };
};

test('typeahead sends only the typed prefix to the public AppView, without cookies or redirects', async () => {
  const { calls, fetch } = appView([{ did, handle: 'Brittanyellich.com', displayName: 'Brittany <b>', avatar: 'https://cdn.bsky.app/x' },
    { did: 'did:web:example.com', handle: 'example.com', avatar: 'https://cdn.bsky.app/y' },
    { did: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa', handle: 'handle.invalid' }, { handle: 'nodid.test' }]);
  const request = new Request('https://app.test/typeahead?q=%40britt', { headers: { cookie: 'collective_session=secret' } });
  const body = await (await handleTypeahead(request, { fetch })).json();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead');
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { q: 'britt', limit: '6' });
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers, undefined);
  assert.deepEqual(body.actors, [
    { did, handle: 'brittanyellich.com', displayName: 'Brittany <b>', avatar: `/avatars/${did}` },
    { did: 'did:web:example.com', handle: 'example.com', displayName: '', avatar: '' },
  ]);
});

test('short, long or failed lookups return no suggestions and never block sign-in', async () => {
  assert.equal(typeaheadQuery('a'), undefined);
  assert.equal(typeaheadQuery('x'.repeat(65)), undefined);
  let called = false;
  const none = await handleTypeahead(new Request('https://app.test/typeahead?q=a'), { fetch: async () => { called = true; } });
  assert.deepEqual(await none.json(), { actors: [] });
  assert.equal(called, false);
  const failed = await handleTypeahead(new Request('https://app.test/typeahead?q=brit'), { fetch: async () => { throw new Error('down'); } });
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { actors: [] });
  const redirected = await handleTypeahead(new Request('https://app.test/typeahead?q=brit'),
    { fetch: async () => new Response(null, { status: 302, headers: { location: 'https://evil.test' } }) });
  assert.equal(redirected.status, 502);
});

test('the sign-in form still posts the typed handle and exposes an accessible listbox', () => {
  const page = signInView();
  assert.match(page, /<form method="post" action="\/browser\/login">/);
  assert.match(page, /<input id="account" name="account" required/);
  assert.match(page, /<ul id="account-suggestions" class="sign-in-suggestions" role="listbox" aria-label="Matching accounts" hidden>/);
  assert.match(page, /id="account-status" class="visually-hidden" role="status"/);
  assert.match(page, /<script src="\/sign-in.js" defer><\/script>/);
});
