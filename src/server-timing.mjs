import { AsyncLocalStorage } from 'node:async_hooks';

// Per-request upstream timings for the Server-Timing header. Only category names,
// call counts and durations are recorded: no URLs, DIDs or other identifiers.
const storage = new AsyncLocalStorage();

export function withTimings(run) {
  const timings = new Map();
  const started = performance.now();
  return storage.run(timings, async () => {
    const response = await run();
    return { response, header: timingHeader(timings, performance.now() - started) };
  });
}

export function timingHeader(timings, total) {
  const parts = [...timings].map(([name, { count, ms }]) => `${name};dur=${Math.round(ms)};desc="${count} ${count === 1 ? 'call' : 'calls'}"`);
  return [...parts, `read;dur=${Math.round(total)}`].join(', ');
}

export function upstreamCategory(url, { grainOrigins = [] } = {}) {
  const parsed = URL.parse(String(url));
  if (!parsed) return 'other';
  if (parsed.pathname.endsWith('/com.atproto.server.getServiceAuth')) return 'svcauth';
  if (parsed.pathname === '/token/introspection') return 'introspect';
  if (parsed.hostname === 'api.cloudflare.com' && parsed.pathname.includes('/d1/')) return 'store';
  if (grainOrigins.includes(parsed.origin)) return 'grain';
  if (parsed.hostname === 'plc.directory') return 'plc';
  if (parsed.pathname.startsWith('/.well-known/') || parsed.pathname.endsWith('/oauth/token')) return 'oauth';
  if (parsed.pathname.startsWith('/xrpc/')) return 'pds';
  return 'other';
}

// Wraps a fetch so calls made during withTimings are summed by category. Parallel
// calls overlap, so category durations can add up to more than the read itself.
export function timedFetch(fetch, options) {
  return async (input, init) => {
    const timings = storage.getStore();
    if (!timings) return fetch(input, init);
    const name = upstreamCategory(input instanceof Request ? input.url : input, options);
    const started = performance.now();
    try {
      return await fetch(input, init);
    } finally {
      const entry = timings.get(name) ?? { count: 0, ms: 0 };
      entry.count += 1;
      entry.ms += performance.now() - started;
      timings.set(name, entry);
    }
  };
}
