import { readJson, upstreamFetch } from './upstream.mjs';
import { avatarUrl } from './avatar.mjs';

// Sign-in handle suggestions from the public Bluesky AppView. The request goes
// through our origin, so the browser's IP and cookies never reach the AppView and
// the sign-in page CSP stays 'self'. Only the typed prefix is sent upstream.
const appView = 'https://public.api.bsky.app/xrpc/app.bsky.actor.searchActorsTypeahead';
const handle = /^(?=.{3,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export function typeaheadQuery(value) {
  const query = String(value ?? '').trim().replace(/^@/, '');
  return query.length >= 2 && query.length <= 64 && !/[\u0000-\u001f]/.test(query) ? query : undefined;
}

export async function handleTypeahead(request, { fetch = globalThis.fetch, cache } = {}) {
  const url = new URL(request.url);
  if (url.pathname !== '/typeahead' || request.method !== 'GET') return;
  const query = typeaheadQuery(url.searchParams.get('q'));
  if (!query) return Response.json({ actors: [] }, { headers: { 'cache-control': 'no-store' } });
  // One cache entry per normalized query, never keyed on the caller.
  const key = new Request(`${url.origin}/typeahead?q=${encodeURIComponent(query.toLowerCase())}`);
  const hit = await cache?.match(key);
  if (hit) return hit;
  try {
    const upstream = await upstreamFetch(fetch, `${appView}?${new URLSearchParams({ q: query, limit: '6' })}`);
    const body = await readJson(upstream, 128_000);
    if (!Array.isArray(body?.actors)) throw new Error('Typeahead unavailable');
    const actors = body.actors.flatMap(actor => {
      const name = String(actor?.handle ?? '').toLowerCase();
      if (typeof actor?.did !== 'string' || !handle.test(name) || name === 'handle.invalid') return [];
      return [{ did: actor.did, handle: name,
        displayName: typeof actor.displayName === 'string' ? actor.displayName.trim().slice(0, 64) : '',
        avatar: actor.avatar ? avatarUrl(actor.did) ?? '' : '' }];
    }).slice(0, 6);
    const response = Response.json({ actors }, { headers: { 'cache-control': 'public, max-age=60' } });
    await cache?.put(key, response.clone());
    return response;
  } catch {
    return Response.json({ actors: [] }, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
