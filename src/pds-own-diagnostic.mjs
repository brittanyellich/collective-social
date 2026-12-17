import { randomBytes } from 'node:crypto';
import { clubSpaceTarget } from './club-space.mjs';
import { scopeList } from './scope-list.mjs';

// One-time, owner-only check that the owner's own discussion responses exist on her PDS.
// Nothing here is persisted: attempts, OAuth state and the session live in memory for
// one flow, and the token is revoked as soon as the listing is read.
export const diagnosticOwner = 'did:plc:4hodhjl2kposuchzvpiviwps';
export const diagnosticPds = 'https://pds.crate.social';
export const diagnosticGroup = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
export const diagnosticCollection = 'app.collectivesocial.group.response';
const maxWindow = 30 * 60 * 1000;
const attemptLifetime = 10 * 60 * 1000;
const pageLimit = 100;
const maxPages = 10;
const listDeadline = 15_000;
const defaults = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };
const csp = `default-src 'none'; form-action 'self' ${diagnosticPds}; frame-ancestors 'none'; base-uri 'none'`;
const validState = /^[a-zA-Z0-9_-]{16,128}$/;
const rkeyPattern = /^[a-zA-Z0-9._:~-]{1,512}$/;
const cidPattern = /^[a-z2-7]{8,128}$/;

const target = () => clubSpaceTarget(diagnosticGroup, { discussion: true });

// Explicit collection keeps the grant off the Space declaration lookup; the PDS read
// check (read_self) ignores collection, so the grant still covers all of her own
// records in this one Space.
export function pdsDiagnosticScope() {
  const { spaceType, skey } = target();
  // Normalized scope syntax: ':' stays unencoded, as the reference serializer writes it.
  return `space:${spaceType}?authority=${diagnosticGroup}&skey=${skey}&collection=${diagnosticCollection}&action=read_self`;
}

export function pdsDiagnosticActive(config, now = Date.now()) {
  if (!config || typeof config !== 'object') return false;
  const until = Date.parse(config.until);
  return config.enabled === true && config.actor === diagnosticOwner && config.pds === diagnosticPds
    && Number.isFinite(until) && until > now && until <= now + maxWindow;
}

function sanitize(record, repo) {
  if (!record || typeof record !== 'object' || record.collection !== diagnosticCollection
    || typeof record.rkey !== 'string' || !rkeyPattern.test(record.rkey)
    || typeof record.cid !== 'string' || !cidPattern.test(record.cid)) return;
  const value = record.value && typeof record.value === 'object' ? record.value : {};
  const createdAt = typeof value.createdAt === 'string' && value.createdAt.length <= 64 && Number.isFinite(Date.parse(value.createdAt))
    ? value.createdAt : undefined;
  const section = typeof value.section === 'string' && value.section.length <= 128 ? value.section : undefined;
  // The same Space record URI the discussion writer and Group Host index use.
  return { uri: `${target().space}/${repo}/${diagnosticCollection}/${record.rkey}`, cid: record.cid, createdAt, section };
}

// Four outcomes, never conflated: complete (all pages, no cursor), partial (bound or
// deadline hit), malformed (unexpected shape), upstream (status class only).
export async function listOwnResponses({ fetchHandler, repo, now = Date.now, limit = pageLimit, pages = maxPages, deadline = listDeadline }) {
  const { space } = target();
  const stop = now() + deadline;
  const records = [];
  let cursor;
  for (let page = 0; page < pages; page++) {
    if (now() >= stop) return { outcome: 'partial', reason: 'deadline', count: records.length, records };
    const params = new URLSearchParams({ space, repo, collection: diagnosticCollection, limit: String(limit), excludeValues: 'false' });
    if (cursor) params.set('cursor', cursor);
    let response;
    try {
      response = await fetchHandler('/xrpc/com.atproto.space.listRecords?' + params, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(Math.max(1, stop - now())),
      });
    } catch (error) {
      // Our own deadline aborting a page is a bounded listing, not an upstream failure.
      if (error?.name === 'TimeoutError' || now() >= stop) return { outcome: 'partial', reason: 'deadline', count: records.length, records };
      return { outcome: 'upstream', status: 'network' };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      return { outcome: 'upstream', status: response.status >= 500 ? '5xx' : '4xx' };
    }
    const body = await response.json().catch(() => undefined);
    if (!body || typeof body !== 'object' || !Array.isArray(body.records) || body.records.length > limit
      || (body.cursor !== undefined && (typeof body.cursor !== 'string' || !body.cursor || body.cursor === cursor))) {
      return { outcome: 'malformed' };
    }
    for (const record of body.records) {
      const clean = sanitize(record, repo);
      if (!clean) return { outcome: 'malformed' };
      records.push(clean);
    }
    // A full page always carries a cursor, so the next page may come back empty.
    if (body.cursor === undefined) return { outcome: 'complete', exists: records.length > 0, count: records.length, records };
    cursor = body.cursor;
  }
  return { outcome: 'partial', reason: 'page-limit', count: records.length, records };
}

const escape = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

function page(title, body, status = 200) {
  return new Response(`<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><h1>${escape(title)}</h1>${body}`,
    { status, headers: { ...defaults, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp } });
}

export function renderResult(result) {
  if (result.outcome === 'upstream') return page('PDS diagnostic: upstream error', `<p>The PDS refused or failed the listing (${escape(result.status)}). This is not a count of zero.</p>`);
  if (result.outcome === 'malformed') return page('PDS diagnostic: malformed result', '<p>The PDS answered with an unexpected shape. This is not a count of zero.</p>');
  const rows = result.records.map(record => `<tr><td>${escape(record.uri)}</td><td>${escape(record.cid)}</td><td>${escape(record.createdAt ?? '')}</td><td>${escape(record.section ?? '')}</td></tr>`).join('');
  const summary = result.outcome === 'complete'
    ? `<p>Complete listing. exists: ${result.exists}. count: ${result.count}.</p>`
    : `<p>Partial listing (${escape(result.reason)}): at least ${result.count} found so far. Not a complete count.</p>`;
  return page(result.outcome === 'complete' ? 'PDS diagnostic: complete' : 'PDS diagnostic: partial',
    summary + `<table><tr><th>uri</th><th>cid</th><th>createdAt</th><th>section</th></tr>${rows}</table>`);
}

function introPage() {
  const { space } = target();
  return page('Check your own discussion responses', `<p>This one-time check asks your PDS (${escape(diagnosticPds)}) for a short-lived read grant.</p>
<p>The grant lets Collective read <strong>your own records</strong> in the Overcommitted <code>book-club-discussion</code> Space (${escape(space)}), not only responses: the PDS read permission does not limit by collection.</p>
<p>This diagnostic asks only for your responses (<code>${escape(diagnosticCollection)}</code>) and shows only whether any exist, their URI, CID, createdAt and section. It never shows post text, stores nothing, and discards the token right after the listing, asking your PDS to revoke it.</p>
<form method="post" action="/browser/space-diagnostic/begin"><button>Continue to your PDS</button></form>`);
}

const notFound = () => new Response(null, { status: 404, headers: defaults });

// makeClient({ stateStore, sessionStore }) returns an OAuth client (authorize, callback).
export function pdsOwnDiagnostic({ config, origin, makeClient, now = Date.now }) {
  const redirectUri = new URL('/browser/space-diagnostic/callback', origin).href;
  const scope = 'atproto ' + pdsDiagnosticScope();
  const attempts = new Map();
  const oauthStates = new Map();
  const memory = map => ({
    get: async key => map.get(key), set: async (key, value) => { map.set(key, value); }, del: async key => { map.delete(key); },
  });
  const prune = () => {
    for (const [key, value] of attempts) {
      if (value.expires <= now()) {
        attempts.delete(key);
        oauthStates.delete(key);
      }
    }
  };
  const active = () => pdsDiagnosticActive(config(), now());

  async function begin(viewer) {
    const appState = randomBytes(32).toString('base64url');
    let callbackState;
    const stateStore = memory(oauthStates);
    const client = makeClient({ stateStore: { ...stateStore, set: (key, value) => { callbackState = key; return stateStore.set(key, value); } },
      sessionStore: memory(new Map()) });
    const url = new URL(await client.authorize(viewer.actor, { scope, state: appState, redirect_uri: redirectUri }));
    if (url.origin !== diagnosticPds || !validState.test(callbackState ?? '')) {
      oauthStates.delete(callbackState);
      throw new Error('unexpected authorization server');
    }
    attempts.set(callbackState, { actor: viewer.actor, browserSession: viewer.browserSession, appState, expires: now() + attemptLifetime });
    return url;
  }

  async function complete(viewer, params) {
    const state = params.get('state');
    const saved = validState.test(state ?? '') ? attempts.get(state) : undefined;
    if (!saved || saved.expires <= now() || saved.actor !== viewer.actor || saved.browserSession !== viewer.browserSession) {
      return page('PDS diagnostic: approval rejected', '<p>This approval expired, was already used, or belongs to another browser.</p>', 403);
    }
    attempts.delete(state);
    if (params.get('iss') !== diagnosticPds) {
      oauthStates.delete(state);
      return page('PDS diagnostic: approval rejected', '<p>The approval came from an unexpected server.</p>', 403);
    }
    const sessions = new Map();
    let session;
    let response;
    try {
      const result = await makeClient({ stateStore: memory(oauthStates), sessionStore: memory(sessions) })
        .callback(params, { redirect_uri: redirectUri });
      session = result.session;
      const token = await session.getTokenInfo();
      const pdsAudience = typeof token.aud === 'string' ? URL.parse(token.aud) : null;
      if (result.state !== saved.appState || session.did !== diagnosticOwner || token.sub !== diagnosticOwner
        || token.iss !== diagnosticPds || pdsAudience?.origin !== diagnosticPds || pdsAudience.pathname !== '/'
        || !scope.split(' ').every(value => scopeList(token.scope).map(granted => decodeURIComponent(granted)).includes(value))) {
        response = page('PDS diagnostic: approval rejected', '<p>The approval did not match this account, PDS or permission.</p>', 403);
      }
      // The window can close during the token exchange; then the token is revoked unread.
      else if (!active()) response = page('PDS diagnostic: window ended', '<p>The diagnostic window ended before the listing. Nothing was read.</p>', 404);
      else response = renderResult(await listOwnResponses({ fetchHandler: (path, init) => session.fetchHandler(path, init), repo: diagnosticOwner, now }));
    } catch {
      response = page('PDS diagnostic: approval failed', '<p>The approval could not be completed.</p>', 502);
    }
    // The OAuth client asks the PDS to revoke but does not report whether it did, so the
    // page says only what is known: the request was sent, or signing out failed here.
    const signedOut = session ? await session.signOut().then(() => true, () => false) : true;
    sessions.clear();
    oauthStates.delete(state);
    if (!session) return response;
    const note = signedOut
      ? '<p>Collective discarded its copy of the token and asked your PDS to revoke it. It is a short-lived access token with no refresh grant.</p>'
      : '<p role="alert">Collective discarded its copy of the token, but could not confirm the revocation request. The short-lived access token expires on its own; you can also revoke the app from your PDS account settings.</p>';
    return new Response(await response.text() + note, { status: response.status, headers: response.headers });
  }

  return {
    active,
    scope,
    redirectUri,
    async handle(request, viewer) {
      prune();
      const url = new URL(request.url);
      if (!active() || viewer?.actor !== diagnosticOwner || !viewer.browserSession) return notFound();
      if (request.method === 'GET' && url.pathname === '/browser/space-diagnostic') return introPage();
      if (request.method === 'POST' && url.pathname === '/browser/space-diagnostic/begin') {
        if (request.headers.get('origin') !== new URL(origin).origin) return notFound();
        try {
          const location = await begin(viewer);
          return new Response(null, { status: 303, headers: { ...defaults, location: location.href } });
        } catch {
          return page('PDS diagnostic: could not start', '<p>The PDS approval could not be started.</p>', 502);
        }
      }
      if (request.method === 'GET' && url.pathname === '/browser/space-diagnostic/callback') return complete(viewer, url.searchParams);
      return notFound();
    },
  };
}
