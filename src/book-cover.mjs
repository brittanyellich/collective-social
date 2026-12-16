// Serves BookHive catalog cover images from our own origin, so the page CSP can
// keep img-src 'self'. Only the BookHive catalog repo is read, and only image blobs.
const catalogDid = 'did:plc:enu2j5xjlqsjaylv3du4myh4';
const coverPath = /^\/covers\/(bk_[A-Za-z0-9_-]{1,128})$/;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const blank = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const maxBytes = 2_000_000;
let catalogPds;

export const coverUrl = hiveId => typeof hiveId === 'string' && coverPath.test('/covers/' + hiveId) ? '/covers/' + hiveId : undefined;

async function pds(fetch) {
  if (catalogPds && catalogPds.until > Date.now()) return catalogPds.origin;
  const doc = await (await fetch('https://plc.directory/' + catalogDid, { signal: AbortSignal.timeout(5000) })).json();
  const endpoint = doc.service?.find(s => s.id === '#atproto_pds')?.serviceEndpoint;
  const origin = URL.parse(endpoint)?.protocol === 'https:' ? new URL(endpoint).origin : undefined;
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
    const record = await fetch(`${origin}/xrpc/com.atproto.repo.getRecord?` + new URLSearchParams({
      repo: catalogDid, collection: 'buzz.bookhive.catalogBook', rkey: match[1] }), { signal: AbortSignal.timeout(5000) });
    if (!record.ok) return missing();
    const blob = (await record.json()).value?.coverBlob;
    const cid = blob?.ref?.$link;
    if (!imageTypes.has(blob?.mimeType) || typeof cid !== 'string' || !/^[a-z0-9]{20,100}$/.test(cid) || !(blob.size <= maxBytes)) return missing();
    const image = await fetch(`${origin}/xrpc/com.atproto.sync.getBlob?` + new URLSearchParams({ did: catalogDid, cid }), { signal: AbortSignal.timeout(5000) });
    if (!image.ok) return missing();
    const body = await image.arrayBuffer();
    if (body.byteLength > maxBytes) return missing();
    const response = new Response(body, { headers: { 'content-type': blob.mimeType, 'cache-control': 'public, max-age=86400',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    await cache?.put(request, response.clone());
    return response;
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
