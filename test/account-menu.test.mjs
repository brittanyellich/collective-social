import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import worker from '../src/worker.mjs';

const origin = 'http://127.0.0.1:8787';
import { DemoState } from '../src/worker.mjs';

const store = new Map();
const state = new DemoState({ storage: {
  list: async ({ prefix }) => new Map([...store].filter(([key]) => key.startsWith(prefix))),
  transaction: callback => callback({ get: async key => store.get(key), put: async (key, row) => store.set(key, row) }),
} });
const env = { COLLECTIVE_DEMO: 'true', ASSETS: { fetch: () => new Response('asset') },
  DISCUSSIONS: { idFromName: value => value, get: () => ({ fetch: (url, init) => state.fetch(new Request(url, init)) }) } };
const request = (path, init = {}) => worker.fetch(new Request(new URL(path, origin), init), env);
const maya = { cookie: 'collective_demo=maya' };

test('header has an accessible account menu with profile, connect and sign out', async () => {
  const page = await request('/profile', { headers: maya });
  const body = await page.text();
  assert.match(body, /<details class="account-menu"><summary class="account" aria-label="Account menu" aria-controls="account-menu-items"/);
  assert.match(body, /id="account-menu-items">/);
  assert.match(body, /<a data-menu-item href="\/profile" aria-current="page">Profile<\/a>/);
  assert.match(body, /<a data-menu-item href="\/connect" data-connect-agent>Connect your agent<\/a>/);
  assert.match(body, /<form method="post" action="\/sign-out"><button data-menu-item>Switch reader<\/button><\/form>/);
  // No menu roles until the script binds arrow keys.
  assert.doesNotMatch(body, /role="menu(item)?"|aria-haspopup/);
  assert.match(body, /<dialog class="connect-dialog" id="connect-agent" aria-labelledby="connect-agent-title">/);
  assert.match(body, /<script src="\/account-menu.js" defer><\/script>/);
});

test('profile no longer has the connect panel or loose sign-out forms', async () => {
  const main = (await (await request('/profile', { headers: maya })).text()).split('<main')[1];
  assert.doesNotMatch(main, /connect-agent|Connect your agent|action="\/sign-out"|action="\/browser\/logout"/);
  const shelves = (await (await request('/shelves', { headers: maya })).text()).split('<main')[1];
  assert.doesNotMatch(shelves, /action="\/sign-out"/);
});

test('/connect page shows the MCP URL and Claude Code command without scripts', async () => {
  const page = await request('/connect');
  assert.equal(page.status, 200);
  const body = await page.text();
  assert.match(body, /<h1 id="connect-page-title">Connect your agent<\/h1>/);
  assert.match(body, /<code id="connect-page-title-url"[^>]*>http:\/\/127.0.0.1:8787\/mcp<\/code>/);
  assert.match(body, /claude mcp add --transport http collective http:\/\/127.0.0.1:8787\/mcp<\/code>/);
  assert.match(body, /data-copy="connect-page-title-url" hidden>Copy/);
  assert.match(body, /role="status"/);
});

test('signed-in pages allow same-origin scripts and nothing else new', async () => {
  for (const path of ['/', '/profile', '/shelves', '/groups']) {
    const policy = (await request(path, { headers: maya })).headers.get('content-security-policy');
    assert.equal(policy.match(/script-src/g)?.length, 1, path);
    assert.match(policy, /; script-src 'self'$/, path);
  }
  const signedOut = (await request('/')).headers.get('content-security-policy');
  assert.doesNotMatch(signedOut, /script-src/);
  assert.equal((await request('/account-menu.js')).status, 200);
});

test('sign out stays a same-origin POST', async () => {
  assert.equal((await request('/sign-out', { headers: maya })).status, 404);
  assert.equal((await request('/sign-out', { method: 'POST', headers: { ...maya, origin: 'https://evil.example' } })).status, 403);
  const out = await request('/sign-out', { method: 'POST', headers: { ...maya, origin } });
  assert.equal(out.status, 303);
  assert.match(out.headers.get('set-cookie'), /collective_demo=;.*Max-Age=0/);
  const live = await worker.fetch(new Request('https://collective.example/browser/logout', { method: 'POST', headers: { origin: 'https://evil.example' } }), {});
  assert.equal(live.status, 403);
});

test('menu script uses text nodes, not innerHTML', () => {
  const script = readFileSync(new URL('../public/account-menu.js', import.meta.url), 'utf8');
  assert.doesNotMatch(script, /innerHTML|insertAdjacentHTML/);
  assert.match(script, /navigator\.clipboard\.writeText/);
});

test('setup page and account dialog share a read-first onboarding and reconnect path', async () => {
  for (const [path, options] of [['/connect', {}], ['/profile', { headers: maya }]]) {
    const body = await (await request(path, options)).text();
    assert.ok(body.includes('codex mcp add collective --url http://127.0.0.1:8787/mcp'));
    assert.ok(body.includes('codex mcp login collective'));
    assert.ok(body.includes('collective_discover_groups'));
    assert.ok(body.includes('avoid submitting a duplicate'));
    assert.doesNotMatch(body, /read your groups and shelves/);
  }
});
