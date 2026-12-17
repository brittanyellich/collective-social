// Serves BookHive catalog cover images from our own origin, so the page CSP can
// keep img-src 'self'. Only the BookHive catalog repo is read, and only image blobs.
import { publicHttpsOrigin, readJson, readLimited, upstreamFetch } from './upstream.mjs';

export const catalogDid = 'did:plc:enu2j5xjlqsjaylv3du4myh4';
const coverPath = /^\/covers\/(bk_[A-Za-z0-9_-]{1,128})$/;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const blank = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const maxBytes = 2_000_000;
let catalogPds;
export const resetCatalogOrigin = () => { catalogPds = undefined; };

export const coverUrl = hiveId => typeof hiveId === 'string' && coverPath.test('/covers/' + hiveId) ? '/covers/' + hiveId : undefined;

async function pds(fetch) {
  if (catalogPds && catalogPds.until > Date.now()) return catalogPds.origin;
  const doc = await readJson(await upstreamFetch(fetch, 'https://plc.directory/' + catalogDid));
  const origin = doc?.id === catalogDid ? publicHttpsOrigin(doc.service?.find(s => s.id === '#atproto_pds')?.serviceEndpoint) : undefined;
  if (!origin) throw new Error('BookHive catalog unavailable');
  catalogPds = { origin, until: Date.now() + 3_600_000 };
  return origin;
}

export async function bookCover(request, { fetch = globalThis.fetch, cache } = {}) {
  const match = coverPath.exec(new URL(request.url).pathname);
  if (!match || request.method !== 'GET') return;
  const hit = await cache?.match(request);
  if (hit) return hit;
  // No cover: a transparent pixel, so the generated cover underneath shows instead of a broken icon.
  const missing = () => new Response(blank, { headers: { 'content-type': 'image/gif', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' } });
  try {
    const origin = await pds(fetch);
    const record = await upstreamFetch(fetch, `${origin}/xrpc/com.atproto.repo.getRecord?` + new URLSearchParams({
      repo: catalogDid, collection: 'buzz.bookhive.catalogBook', rkey: match[1] }));
    const blob = (await readJson(record))?.value?.coverBlob;
    const cid = blob?.ref?.$link;
    if (!imageTypes.has(blob?.mimeType) || typeof cid !== 'string' || !/^[a-z0-9]{20,100}$/.test(cid) || !(blob.size <= maxBytes)) return missing();
    const image = await upstreamFetch(fetch, `${origin}/xrpc/com.atproto.sync.getBlob?` + new URLSearchParams({ did: catalogDid, cid }));
    const body = await readLimited(image, maxBytes);
    if (!body) return missing();
    const response = new Response(body, { headers: { 'content-type': blob.mimeType, 'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    await cache?.put(request, response.clone());
    return response;
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}

const catalogUriPattern = /^at:\/\/did:plc:enu2j5xjlqsjaylv3du4myh4\/buzz\.bookhive\.catalogBook\/(bk_[A-Za-z0-9_-]{1,128})$/;
export const catalogBookUri = hiveId => coverUrl(hiveId) && `at://${catalogDid}/buzz.bookhive.catalogBook/${hiveId}`;
export const catalogHiveId = uri => catalogUriPattern.exec(typeof uri === 'string' ? uri : '')?.[1];

// The canonical title and authors for a hiveId, read from the BookHive catalog repo
// itself. Callers use this instead of any title the browser sent.
export async function catalogBook(hiveId, { fetch = globalThis.fetch } = {}) {
  const uri = catalogBookUri(hiveId);
  if (!uri) return;
  const origin = await pds(fetch);
  const record = await readJson(await upstreamFetch(fetch, `${origin}/xrpc/com.atproto.repo.getRecord?` + new URLSearchParams({
    repo: catalogDid, collection: 'buzz.bookhive.catalogBook', rkey: hiveId })), 512_000);
  const value = record?.value;
  const title = typeof value?.title === 'string' ? value.title.trim().slice(0, 512) : '';
  const authors = typeof value?.authors === 'string' ? value.authors.trim().slice(0, 2048) : '';
  if (record?.uri !== uri || value.$type !== 'buzz.bookhive.catalogBook' || value.id !== hiveId || !title || !authors) return;
  return { hiveId, uri, title, authors };
}

// Catalog entries change rarely; keep recent lookups for an hour, bounded.
export function catalogReader({ fetch = globalThis.fetch, ttl = 3_600_000, max = 500 } = {}) {
  const cache = new Map();
  return async hiveId => {
    const hit = cache.get(hiveId);
    if (hit && hit.until > Date.now()) return hit.book;
    const book = await catalogBook(hiveId, { fetch });
    if (book) {
      if (cache.size >= max) cache.delete(cache.keys().next().value);
      cache.set(hiveId, { book, until: Date.now() + ttl });
    }
    return book;
  };
}
