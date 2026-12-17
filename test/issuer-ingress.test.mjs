import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';

// The ingress imports cloudflare:workers; stand in a bare DurableObject so the real routing table loads.
register('data:text/javascript,' + encodeURIComponent(`
export async function resolve(specifier, context, next) {
  if (specifier === 'cloudflare:workers') return { url: 'data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', shortCircuit: true };
  return next(specifier, context);
}`));
const { default: ingress } = await import('../src/issuer-container-worker.mjs');

const origin = 'https://auth.collectivesocial.app';
function fakeIssuer() {
  const seen = [];
  return { seen, env: { ISSUER: { getByName: () => ({ fetch: async request => { seen.push(new URL(request.url).pathname); return new Response('ok'); } }) } } };
}

test('issuer ingress forwards the browser routes the website calls', async () => {
  const { seen, env } = fakeIssuer();
  for (const path of ['/browser/group-suggest?q=over', '/browser/group-join', '/browser/suggestions', '/browser/session']) {
    const response = await ingress.fetch(new Request(origin + path), env);
    assert.equal(response.status, 200, path);
  }
  assert.deepEqual(seen, ['/browser/group-suggest', '/browser/group-join', '/browser/suggestions', '/browser/session']);
});

test('issuer ingress still 404s unknown paths and other origins', async () => {
  const { seen, env } = fakeIssuer();
  for (const url of [origin + '/browser/group-suggestx', origin + '/browser/anything', 'https://evil.test/browser/group-suggest']) {
    assert.equal((await ingress.fetch(new Request(url), env)).status, 404, url);
  }
  assert.equal(seen.length, 0);
});

test('every Node dispatcher browser route is also allowed by the ingress', async () => {
  const { browserServiceRoute } = await import('../src/issuer-routes.mjs');
  const { seen, env } = fakeIssuer();
  for (const path of ['/browser/group-suggest', '/browser/group-join', '/browser/suggestions', '/browser/club-space/meeting/begin']) {
    assert.ok(browserServiceRoute.test(path), 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 200, 'ingress ' + path);
  }
  assert.equal(seen.length, 4);
});

test('the shelf write routes reach the issuer through both the ingress and the dispatcher', async () => {
  const { browserServiceRoute } = await import('../src/issuer-routes.mjs');
  const { seen, env } = fakeIssuer();
  for (const path of ['/browser/shelves/add', '/browser/shelves/consent']) {
    assert.ok(browserServiceRoute.test(path), 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path, { method: 'POST' }), env)).status, 200, 'ingress ' + path);
  }
  for (const path of ['/browser/shelves', '/browser/shelves/approve', '/browser/shelves/addx']) {
    assert.equal(browserServiceRoute.test(path), false, 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 404, 'ingress ' + path);
  }
  assert.deepEqual(seen, ['/browser/shelves/add', '/browser/shelves/consent']);
});

test('the per-group club write consent routes reach the issuer exactly', async () => {
  const { browserServiceRoute } = await import('../src/issuer-routes.mjs');
  const { seen, env } = fakeIssuer();
  for (const path of ['/browser/space-consent', '/browser/space-consent/callback']) {
    assert.ok(browserServiceRoute.test(path), 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 200, 'ingress ' + path);
  }
  assert.equal((await ingress.fetch(new Request(origin + '/browser/space-consent/client.json'), env)).status, 200);
  assert.equal(browserServiceRoute.test('/browser/space-consent/client.json'), false, 'client.json is served by the dispatcher itself');
  for (const path of ['/browser/space-consentx', '/browser/space-consent/', '/browser/space-consent/callbackx',
    '/browser/space-consent/begin', '/browser/space-consent/client.jsonx', '/browser/club-space/member/callback']) {
    assert.equal(browserServiceRoute.test(path), false, 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 404, 'ingress ' + path);
  }
  assert.ok(seen.every(path => path.startsWith('/browser/space-consent')));
});

test('issuer ingress sets the client address header only from CF-Connecting-IP', async () => {
  const headers = [];
  const env = { ISSUER: { getByName: () => ({ fetch: async request => { headers.push(request.headers); return new Response('ok'); } }) } };
  const spoofed = { 'x-collective-client-ip': '6.6.6.6', 'x-forwarded-for': '7.7.7.7', 'content-type': 'application/json' };
  await ingress.fetch(new Request(origin + '/reg', { method: 'POST', body: '{}', headers: { ...spoofed, 'cf-connecting-ip': '203.0.113.9' } }), env);
  await ingress.fetch(new Request(origin + '/reg', { method: 'POST', body: '{}', headers: spoofed }), env);
  assert.equal(headers[0].get('x-collective-client-ip'), '203.0.113.9');
  assert.equal(headers[1].get('x-collective-client-ip'), null);
  assert.equal(headers[0].get('content-type'), 'application/json');
});
