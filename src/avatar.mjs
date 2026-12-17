// Serves a did:plc account's profile avatar (app.bsky.actor.profile) from our own
// origin, for members and Grain groups alike, so img-src stays 'self'.
import { publicHttpsOrigin, readJson, readLimited, upstreamFetch } from './upstream.mjs';

const avatarPath = /^\/avatars\/(did:plc:[a-z2-7]{24})$/;
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const blank = Uint8Array.from(atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'), c => c.charCodeAt(0));
const maxBytes = 1_000_000;
const bskyCdn = 'https://cdn.bsky.app/img/avatar/plain';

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
    const doc = await readJson(await upstreamFetch(fetch, 'https://plc.directory/' + did));
    // The DID document picks this server, so only public https hostnames are fetched.
    const origin = publicHttpsOrigin(doc?.service?.find(s => s.id === '#atproto_pds' && s.type === 'AtprotoPersonalDataServer')?.serviceEndpoint);
    if (doc?.id !== did || !origin) return missing();
    const record = await upstreamFetch(fetch, `${origin}/xrpc/com.atproto.repo.getRecord?` + new URLSearchParams({
      repo: did, collection: 'app.bsky.actor.profile', rkey: 'self' }));
    const blob = (await readJson(record))?.value?.avatar;
    const cid = blob?.ref?.$link;
    if (!imageTypes.has(blob?.mimeType) || typeof cid !== 'string' || !/^b[a-z2-7]{20,100}$/.test(cid) || !(blob.size <= maxBytes)) return missing();
    let type = blob.mimeType;
    let body = await readLimited(await upstreamFetch(fetch, `${origin}/xrpc/com.atproto.sync.getBlob?` + new URLSearchParams({ did, cid })), maxBytes);
    if (!body) {
      // Bluesky-hosted PDSes answer getBlob with a redirect to signed storage, which we
      // never follow. Bluesky's CDN serves the same DID and CID from one fixed origin.
      const cdn = await upstreamFetch(fetch, `${bskyCdn}/${did}/${cid}@jpeg`);
      body = cdn.headers.get('content-type')?.split(';')[0] === 'image/jpeg' ? await readLimited(cdn, maxBytes) : await cdn.body?.cancel();
      type = 'image/jpeg';
    }
    if (!body) return missing();
    const response = new Response(body, { headers: { 'content-type': type, 'cache-control': 'public, max-age=3600',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'" } });
    await cache?.put(request, response.clone());
    return response;
  } catch {
    return new Response(null, { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
