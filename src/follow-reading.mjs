// "What people you follow are reading" for Home: the viewer's public Bluesky follows
// (public AppView), then each followed account's public BookHive records. Public data only.
import { bookType, reading } from './bookhive.mjs';
import { publicHttpsOrigin, readJson, upstreamFetch } from './upstream.mjs';

export const appView = 'https://public.api.bsky.app';
export const maxFollows = 100;
// Each followed reader costs two subrequests (PLC, then their PDS), so only the first few are read.
export const maxReaders = 12;
export const concurrency = 4;
// Home never waits longer than this for public reading; whatever finished by then is shown.
export const feedDeadline = 1500;
// Worst case per Home view: getProfile + getFollows + 2 per reader + 2 for the viewer's own shelf.
export const maxSubrequests = 2 + 2 * maxReaders + 2;
export const recentDays = 30;
const followTtl = 300;
const readerTtl = 600;
const plcDid = /^did:plc:[a-z2-7]{24}$/;
const cacheOrigin = 'https://home-cache.collective.invalid';

export const followCacheKey = did => `${cacheOrigin}/follows/${encodeURIComponent(did)}`;
const readerCacheKey = did => `${cacheOrigin}/reading/${encodeURIComponent(did)}`;

// Recent means status reading and updatedAt (or createdAt when never updated) within the last 30 days.
export function isRecentReading(value, now = Date.now()) {
  if (value?.$type !== bookType || value.status !== reading) return false;
  const at = Date.parse(value.updatedAt ?? value.createdAt);
  return Number.isFinite(at) && at <= now + 86_400_000 && now - at <= recentDays * 86_400_000;
}

async function cached(cache, key, ttl, load) {
  const hit = await cache?.match(key).catch(() => undefined);
  if (hit) return hit.json();
  const value = await load();
  if (value !== undefined) await cache?.put(key, Response.json(value, { headers: { 'cache-control': `max-age=${ttl}` } })).catch(() => {});
  return value;
}

const text = (value, max) => typeof value === 'string' ? value.slice(0, max).trim() : '';

export async function viewerProfile(did, { fetch = globalThis.fetch } = {}) {
  const url = `${appView}/xrpc/app.bsky.actor.getProfile?` + new URLSearchParams({ actor: did });
  const profile = await readJson(await upstreamFetch(fetch, url), 64_000).catch(() => undefined);
  if (profile?.did !== did) return;
  return { displayName: text(profile.displayName, 640), handle: text(profile.handle, 253) };
}

// The first page of follows only, cached briefly per viewer DID.
export function follows(did, { fetch = globalThis.fetch, cache } = {}) {
  return cached(cache, followCacheKey(did), followTtl, async () => {
    const url = `${appView}/xrpc/app.bsky.graph.getFollows?` + new URLSearchParams({ actor: did, limit: String(maxFollows) });
    const body = await readJson(await upstreamFetch(fetch, url), 400_000).catch(() => undefined);
    if (body?.subject?.did !== did || !Array.isArray(body.follows)) return;
    return body.follows.filter(actor => plcDid.test(actor?.did)).slice(0, maxFollows)
      .map(actor => ({ did: actor.did, handle: text(actor.handle, 253), displayName: text(actor.displayName, 640) }));
  });
}

// One page of an account's public BookHive records, newest first.
function readerBooks(did, { fetch, cache }) {
  return cached(cache, readerCacheKey(did), readerTtl, async () => {
    const doc = await readJson(await upstreamFetch(fetch, 'https://plc.directory/' + did));
    const origin = publicHttpsOrigin(doc?.service?.find(s => s.id === '#atproto_pds' && s.type === 'AtprotoPersonalDataServer')?.serviceEndpoint);
    if (doc?.id !== did || !origin) return [];
    const url = `${origin}/xrpc/com.atproto.repo.listRecords?` + new URLSearchParams({ repo: did, collection: bookType, limit: '25' });
    const body = await readJson(await upstreamFetch(fetch, url), 300_000);
    if (!Array.isArray(body?.records)) return;
    return body.records.filter(({ uri, value }) => typeof uri === 'string' && uri.startsWith(`at://${did}/${bookType}/`) && value?.$type === bookType)
      .map(({ uri, value }) => ({ uri, value: { $type: value.$type, status: value.status, title: text(value.title, 300),
        authors: text(value.authors, 300), hiveId: value.hiveId, createdAt: value.createdAt, updatedAt: value.updatedAt } }));
  });
}

// The viewer's own public BookHive books marked reading, for the Home shelf.
export async function readingShelf(did, { fetch = globalThis.fetch, cache } = {}) {
  if (!plcDid.test(did)) return [];
  const books = await readerBooks(did, { fetch, cache }).catch(() => undefined);
  return (books ?? []).filter(book => book.value.status === reading);
}

// Resolves to fallback once the deadline passes, so slow upstreams can't hold the page.
export function within(promise, deadline, fallback) {
  return Promise.race([Promise.resolve(promise).catch(() => fallback), deadline.then(() => fallback)]);
}
export const timer = ms => new Promise(resolve => setTimeout(resolve, ms).unref?.());

// Results fill in as reads finish; no new reads start after the deadline.
async function pool(items, size, run, deadline) {
  const results = new Array(items.length);
  let next = 0;
  let expired = false;
  deadline.then(() => { expired = true; });
  const work = Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length && !expired) {
      const index = next++;
      results[index] = await run(items[index]).catch(() => undefined);
    }
  }));
  await within(work, deadline);
  return results;
}

// verified: Map of member DID -> group name, only from the viewer's own authorized group view.
export async function followReading(viewerDid, { fetch = globalThis.fetch, cache, verified = new Map(), now = Date.now(), deadline = timer(feedDeadline) } = {}) {
  const people = ((await within(follows(viewerDid, { fetch, cache }), deadline)) ?? [])
    .filter(actor => actor.did !== viewerDid).slice(0, maxReaders);
  const shelves = await pool(people, concurrency, actor => readerBooks(actor.did, { fetch, cache }), deadline);
  return people.flatMap((actor, index) => (shelves[index] ?? []).filter(book => isRecentReading(book.value, now))
    .slice(0, 2).map(book => ({ name: actor.displayName || actor.handle || actor.did, handle: actor.handle, did: actor.did, book,
      at: Date.parse(book.value.updatedAt ?? book.value.createdAt), ...(verified.has(actor.did) && { group: verified.get(actor.did) }) })))
    .sort((a, b) => b.at - a.at);
}

// Members of the viewer's own group, already returned by their authorized group view.
export function memberReading(viewerDid, group) {
  return (group?.reading ?? []).filter(item => item.memberDid !== viewerDid)
    .map(item => ({ name: item.member, ...(item.memberHandle && { handle: item.memberHandle }), did: item.memberDid, book: item.book, group: group.name }));
}

export const verifiedMembers = group => new Map((group?.reading ?? []).filter(item => item.memberDid).map(item => [item.memberDid, group.name]));

export async function homeReading(viewerDid, group, options = {}) {
  const followed = await followReading(viewerDid, { ...options, verified: verifiedMembers(group) });
  if (followed.length) return { source: 'follows', items: followed };
  return { source: 'members', items: memberReading(viewerDid, group) };
}
