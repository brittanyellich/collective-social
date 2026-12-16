// Bounded, redirect-free reads from third-party servers for the public image proxies.
// Runs in workerd, so there's no DNS-level check: accept only public-looking HTTPS hostnames.
const privateSuffixes = ['localhost', 'local', 'internal', 'lan', 'home.arpa', 'intranet', 'corp', 'private'];

export function publicHttpsOrigin(value) {
  const url = URL.parse(value ?? '');
  if (url?.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.startsWith('[') || /^[\d.]+$/.test(host) || /^0x/i.test(host.split('.')[0])) return;
  if (privateSuffixes.some(suffix => host === suffix || host.endsWith('.' + suffix))) return;
  return url.origin;
}

export const upstreamFetch = (fetch, url) => fetch(url, { signal: AbortSignal.timeout(5000), redirect: 'manual' });

export async function readLimited(response, maxBytes) {
  if (!response.ok || !response.body) return;
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel();
    return;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

export async function readJson(response, maxBytes = 64_000) {
  const body = await readLimited(response, maxBytes);
  if (!body) return;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return;
  }
}
