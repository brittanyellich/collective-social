import { createHash, randomBytes } from 'node:crypto';

const sessionName = '__Host-collective-browser';
const attemptName = '__Host-collective-browser-attempt';
const cookieAge = 400 * 86400;
const opaqueId = /^[a-zA-Z0-9_-]{43}$/;
const newId = () => randomBytes(32).toString('base64url');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const defaults = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function cookie(request, name) {
  const match = (request.headers.get('cookie') ?? '').split(';').map(value => value.trim())
    .find(value => value.startsWith(name + '='))?.slice(name.length + 1);
  return opaqueId.test(match ?? '') ? match : undefined;
}

function setCookie(name, value, seconds) {
  return `${name}=${value}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${seconds}`;
}

function redirect(location, ...cookies) {
  const headers = new Headers({ ...defaults, location });
  for (const value of cookies) headers.append('set-cookie', value);
  return new Response(null, { status: 303, headers });
}

export function browserSessions({ origin, attempts, sessions, resolveAccountId, clientFor, client }) {
  const callback = new URL('/browser/callback', origin);
  const failure = () => redirect('/?signin=failed', setCookie(attemptName, '', 0));
  const denied = () => new Response(null, { status: 401, headers: defaults });

  async function current(request) {
    const id = cookie(request, sessionName);
    if (!id) return;
    const saved = await sessions.get(hash(id));
    if (!saved) return;
    try {
      const pds = await client.restore(saved.actor);
      if (pds.did !== saved.actor) return;
      const response = await pds.fetchHandler('/xrpc/com.atproto.server.getSession', { method: 'GET', redirect: 'error' });
      if (response.ok && (await response.json()).did === saved.actor) return saved;
    } catch {
      // A temporary PDS outage should not erase the durable session.
    }
  }

  return async function handle(request) {
    const url = new URL(request.url);
    if (url.origin !== callback.origin) return new Response(null, { status: 404, headers: defaults });
    if (request.method === 'POST' && request.headers.get('origin') !== origin) {
      return new Response(null, { status: 403, headers: defaults });
    }
    if (request.method === 'POST' && url.pathname === '/browser/login') {
      const value = await request.text();
      if (value.length > 4096 || request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
        return failure();
      }
      try {
        const actor = await resolveAccountId(new URLSearchParams(value).get('account'));
        if (!actor) return failure();
        const attempt = newId();
        const authorization = await clientFor({ actor, attempt }).authorize(actor, {
          scope: 'atproto', state: attempt, redirect_uri: callback.href,
        });
        await attempts.set(hash(attempt), { actor });
        return redirect(authorization.href, setCookie(attemptName, attempt, 600));
      } catch {
        return failure();
      }
    }
    if (request.method === 'GET' && url.pathname === callback.pathname) {
      const attempt = cookie(request, attemptName);
      if (!attempt || !url.searchParams.has('state')) return failure();
      const saved = await attempts.take(hash(attempt));
      if (!saved) return failure();
      try {
        const { session, state } = await clientFor({ actor: saved.actor, attempt })
          .callback(url.searchParams, { redirect_uri: callback.href });
        if (state !== attempt || session.did !== saved.actor || (await session.getTokenInfo()).sub !== saved.actor) return failure();
        const previous = cookie(request, sessionName);
        if (previous) await sessions.del(hash(previous));
        const id = newId();
        await sessions.set(hash(id), saved);
        return redirect('/', setCookie(sessionName, id, cookieAge), setCookie(attemptName, '', 0));
      } catch {
        return failure();
      }
    }
    if (request.method === 'GET' && url.pathname === '/browser/session') {
      const saved = await current(request);
      return saved ? Response.json({ id: saved.actor }, { headers: defaults }) : denied();
    }
    if (request.method === 'POST' && url.pathname === '/browser/logout') {
      const id = cookie(request, sessionName);
      if (id) {
        const saved = await sessions.take(hash(id));
        if (saved) {
          try { await client.revoke(saved.actor); } catch {}
        }
      }
      return redirect('/', setCookie(sessionName, '', 0), setCookie(attemptName, '', 0));
    }
    return new Response(null, { status: 404, headers: defaults });
  };
}
