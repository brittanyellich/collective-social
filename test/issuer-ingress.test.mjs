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

test('the owner PDS diagnostic routes reach the issuer exactly', async () => {
  const { browserServiceRoute } = await import('../src/issuer-routes.mjs');
  const { seen, env } = fakeIssuer();
  for (const path of ['/browser/space-diagnostic', '/browser/space-diagnostic/begin', '/browser/space-diagnostic/callback']) {
    assert.ok(browserServiceRoute.test(path), 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 200, 'ingress ' + path);
  }
  assert.equal((await ingress.fetch(new Request(origin + '/browser/space-diagnostic/client.json'), env)).status, 200);
  assert.equal(browserServiceRoute.test('/browser/space-diagnostic/client.json'), false, 'client.json is served by the dispatcher itself');
  for (const path of ['/browser/space-diagnosticx', '/browser/space-diagnostic/', '/browser/space-diagnostic/callbackx',
    '/browser/space-diagnostic/jwks.json', '/browser/space-diagnostic/client.jsonx']) {
    assert.equal(browserServiceRoute.test(path), false, 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 404, 'ingress ' + path);
  }
  assert.ok(seen.every(path => path.startsWith('/browser/space-diagnostic')));
});

test('the PDS diagnostic is off or a pinned owner window ending within 30 minutes', async () => {
  const { readFile } = await import('node:fs/promises');
  const { diagnosticOwner, diagnosticPds } = await import('../src/pds-own-diagnostic.mjs');
  const config = JSON.parse(await readFile(new URL('../config/issuer.json', import.meta.url), 'utf8'));
  const window = config.clubSpace.pdsDiagnostic;
  if (window === undefined) return;
  assert.deepEqual(Object.keys(window).sort(), ['actor', 'enabled', 'pds', 'until']);
  assert.equal(window.enabled, true);
  assert.equal(window.actor, diagnosticOwner);
  assert.equal(window.pds, diagnosticPds);
  assert.match(window.until, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  // A committed window may already have ended, but never ends more than 30 minutes from now.
  const until = Date.parse(window.until);
  assert.equal(new Date(until).toISOString().replace('.000Z', 'Z'), window.until, 'a real calendar time');
  assert.ok(until <= Date.now() + 30 * 60 * 1000);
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

test('the issuer ingress logs only a validated discussion diagnostic and never forwards the header', async t => {
  const { CollectiveIssuer } = await import('../src/issuer-container-worker.mjs');
  const { diagnosticHeader } = await import('../src/discussion-diagnostic.mjs');
  const zero = () => Object.fromEntries(['accepted', 'badRow', 'missingRepo', 'badRepo', 'uriPrefix', 'badRkey', 'uriShape', 'schema',
    'sectionMismatch', 'diagError'].map(reason => [reason, 0]));
  const valid = { phase: 'discussion-read', rowsTotal: 2, all: { ...zero(), accepted: 1, uriPrefix: 1 }, own: { ...zero(), uriPrefix: 1 },
    ownVisible: 0, finished: false };
  let header;
  const ctx = { blockConcurrencyWhile: fn => fn(), container: { running: true, setInactivityTimeout: async () => {},
    getTcpPort: () => ({ fetch: async request => new URL(request.url ?? request).pathname === '/atproto/client.json' ? new Response('{}')
      : new Response('{"thread":{}}', { headers: { 'content-type': 'application/json', 'set-cookie': 'a=1', ...(header !== undefined && { [diagnosticHeader]: header }) } }) }) } };
  const issuer = new CollectiveIssuer(ctx, {});
  const logs = t.mock.method(console, 'log', () => {});
  const visit = () => issuer.fetch(new Request(origin + '/browser/read?view=club-thread'));

  header = JSON.stringify(valid);
  let response = await visit();
  assert.equal(response.headers.get(diagnosticHeader), null);
  assert.equal(response.headers.get('set-cookie'), 'a=1');
  assert.equal(await response.text(), '{"thread":{}}');
  assert.deepEqual(logs.mock.calls.at(-1).arguments, ['club discussion diagnostic', JSON.stringify(valid)]);

  for (const bad of [JSON.stringify({ ...valid, uri: 'at:space/x' }), JSON.stringify({ ...valid, own: { ...zero(), did: 1 } }),
    JSON.stringify({ ...valid, rowsTotal: 'did:plc:x' }), 'not json']) {
    header = bad;
    response = await visit();
    assert.equal(response.headers.get(diagnosticHeader), null);
    assert.deepEqual(logs.mock.calls.at(-1).arguments, ['club discussion diagnostic', 'rejected']);
  }
  const before = logs.mock.calls.length;
  header = undefined;
  response = await visit();
  assert.equal(response.headers.get(diagnosticHeader), null);
  assert.equal(logs.mock.calls.length, before);
});

test('the issuer page assets reach the issuer exactly and are not service-key browser routes', async () => {
  const { browserServiceRoute } = await import('../src/issuer-routes.mjs');
  const { issuerAssetPath } = await import('../src/issuer-pages.mjs');
  const { seen, env } = fakeIssuer();
  for (const path of ['/issuer-assets/issuer.css', '/issuer-assets/logo.png']) {
    assert.ok(issuerAssetPath.test(path), 'issuer ' + path);
    assert.equal(browserServiceRoute.test(path), false, 'dispatcher ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 200, 'ingress ' + path);
  }
  for (const path of ['/issuer-assets/', '/issuer-assets/issuer.cssx', '/issuer-assets/other.css', '/issuer-assets/logo.png/x']) {
    assert.equal(issuerAssetPath.test(path), false, 'issuer ' + path);
    assert.equal((await ingress.fetch(new Request(origin + path), env)).status, 404, 'ingress ' + path);
  }
  assert.deepEqual(seen, ['/issuer-assets/issuer.css', '/issuer-assets/logo.png']);
});

test('security.txt on both hosts uses the local canonical URL and bypasses the issuer', async () => {
  const { default: site } = await import('../src/worker.mjs');
  for (const [worker, host] of [[site, 'https://collectivesocial.app'], [ingress, origin]]) {
    for (const path of ['/security.txt', '/.well-known/security.txt']) {
      const url = host + path;
      const response = await worker.fetch(new Request(url), {});
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('content-type'), 'text/plain; charset=utf-8');
      assert.equal(await response.text(), `Contact: https://github.com/brittanyellich/collective-social/security/advisories/new
Expires: 2027-12-18T00:00:00.000Z
Preferred-Languages: en
Canonical: ${host}/.well-known/security.txt
`);
      assert.equal((await worker.fetch(new Request(url, { method: 'HEAD' }), {})).body, null);
      assert.equal((await worker.fetch(new Request(url, { method: 'POST' }), {})).status, 405);
    }
  }
});
