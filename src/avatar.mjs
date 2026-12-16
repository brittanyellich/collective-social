// Serves a did:plc account's profile avatar (app.bsky.actor.profile) from our own
// origin, for members and Grain groups alike, so img-src stays 'self'.
const avatarPath = /^\/avatars\/(did:plc:[a-z2-7]{24})$/;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const blank = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const maxBytes = 1_000_000;

export const avatarUrl = did => typeof did === 'string' && avatarPath.test('/avatars/' + did) ? '/avatars/' + did : undefined;

export async function avatar(request, { fetch = globalThis.fetch, cache } = {}) {
  const match = avatarPath.exec(new URL(request.url).pathname);
  if (!match || request.method !== 'GET') return;
  const hit = await cache?.match(request);
  if (hit) return hit;
  const did = match[1];
  // No image: a transparent pixel, so the initials underneath show instead of a broken icon.
  const missing = () => new Response(blank, { headers: { 'content-type': 'image/gif', 'cache-control': 'public, max-age=600', 'x-content-type-options': 'nosniff' } });
  try {
    const timeout = { signal: AbortSignal.timeout(5000), redirect: 'manual' };
    const doc = await (await fetch('https://plc.directory/' + did, timeout)).json();
    const endpoint = URL.parse(doc.service?.find(s => s.id === '#atproto_pds' && s.type === 'AtprotoPersonalDataServer')?.serviceEndpoint ?? '');
    if (doc.id !== did || endpoint?.protocol !== 'https:') return missing();
    const record = await fetch(`${endpoint.origin}/xrpc/com.atproto.repo.getRecord?` + new URLSearchParams({
      repo: did, collection: 'app.bsky.actor.profile', rkey: 'self' }), timeout);
    if (!record.ok) return missing();
    const blob = (await record.json()).value?.avatar;
    const cid = blob?.ref?.$link;
    if (!imageTypes.has(blob?.mimeType) || typeof cid !== 'string' || !/^b[a-z2-7]{20,100}$/.test(cid) || !(blob.size <= maxBytes)) return missing();
    const image = await fetch(`${endpoint.origin}/xrpc/com.atproto.sync.getBlob?` + new URLSearchParams({ did, cid }), timeout);
    if (!image.ok) return missing();
    const body = await image.arrayBuffer();
    if (body.byteLength > maxBytes) return missing();
    const response = new Response(body, { headers: { 'content-type': blob.mimeType, 'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    await cache?.put(request, response.clone());
    return response;
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
