import { securityTxt } from './security-txt.mjs';
import { DurableObject } from 'cloudflare:workers';
import { clientAddressHeader, containerEnv } from './issuer-config.mjs';
import { diagnosticHeader, parseDiagnostic } from './discussion-diagnostic.mjs';

const port = 4400;
const origin = 'https://auth.collectivesocial.app';
const containerOrigin = 'http://container';
const issuerPath = /^\/(?:\.well-known\/(?:openid-configuration|oauth-authorization-server)|reg|auth|token(?:\/(?:introspection|revocation))?|jwks|interaction\/[^/]+|auth\/[^/]+|atproto\/(?:client\.json|jwks\.json|callback)|browser\/(?:atproto\/(?:client\.json|jwks\.json)|login|callback|logout|session|read|discussion|suggestions|group-join|group-suggest|shelves\/(?:add|consent)|space-consent(?:\/(?:callback|client\.json))?|space-diagnostic(?:\/(?:begin|callback|client\.json))?|club-space\/(?:client\.json|(?:(?:item|write|edit|meeting|discussion)\/)?(?:begin|callback|client\.json)))|collective|issuer-assets\/(?:issuer\.css|logo\.png))$/;

// Without an inactivity timeout, Cloudflare stops a raw ctx.container seconds after
// its Durable Object goes idle, so every request (and every keep-warm ping) cold-starts it.
const inactivityTimeout = 15 * 60 * 1000;

// Container stdout is not in this Worker's tail (no container observability is
// configured), so the container hands redacted diagnostics here. Only the allowlisted
// shape is logged, and the header never reaches the client.
export function stripDiagnostic(response) {
  const raw = response.headers.get(diagnosticHeader);
  if (raw === null) return response;
  const diagnostic = parseDiagnostic(raw);
  console.log('club discussion diagnostic', diagnostic ? JSON.stringify(diagnostic) : 'rejected');
  const headers = new Headers(response.headers);
  headers.delete(diagnosticHeader);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export class CollectiveIssuer extends DurableObject {
  ready;

  constructor(ctx, env) {
    super(ctx, env);
    // A restarted Durable Object (for example after a deploy) starts without a timeout.
    if (ctx.container?.running) {
      ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(inactivityTimeout).catch(error => {
        console.error('Issuer inactivity timeout not set', error instanceof Error ? error.message : 'unknown');
      }));
    }
  }

  async start() {
    const container = this.ctx.container;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        if (!container.running) {
          container.start({ enableInternet: true, env: containerEnv(this.env) });
        }
        const response = await container.getTcpPort(port).fetch(containerOrigin + '/atproto/client.json', {
          signal: AbortSignal.timeout(2500),
        });
        await response.body?.cancel();
        if (response.ok) {
          await container.setInactivityTimeout(inactivityTimeout).catch(error => {
            console.error('Issuer inactivity timeout not set', error instanceof Error ? error.message : 'unknown');
          });
          return;
        }
      } catch {
        // Cloudflare can take several seconds to assign and boot an instance.
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error('Issuer container failed its readiness check');
  }

  async fetch(request) {
    const container = this.ctx.container;
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', new URL(origin).host);
    headers.set('x-forwarded-proto', 'https');
    headers.delete('forwarded');
    try {
      if (!container.running) this.ready = undefined;
      this.ready ??= this.start();
      await this.ready;
      const { pathname, search } = new URL(request.url);
      const url = new URL(pathname + search, containerOrigin);
      return stripDiagnostic(await container.getTcpPort(port).fetch(new Request(url, new Request(request, { headers }))));
    } catch (error) {
      this.ready = undefined;
      console.error('Issuer container request failed', error instanceof Error ? error.message : 'unknown');
      return new Response('Issuer temporarily unavailable', { status: 503 });
    }
  }
}

export default {
  fetch(request, env) {
    const url = new URL(request.url);
    const policy = url.origin === origin && securityTxt(request, url);
    if (policy) return policy;
    if (url.origin !== origin || !issuerPath.test(url.pathname)) return new Response('Not found', { status: 404 });
    const headers = new Headers(request.headers);
    headers.delete(clientAddressHeader);
    const address = request.headers.get('cf-connecting-ip');
    if (address) headers.set(clientAddressHeader, address);
    return env.ISSUER.getByName('production').fetch(new Request(request, { headers }));
  },
  // With the 15-minute inactivity timeout, a one-minute ping keeps the container running,
  // so pages never wait the ~4.6 s boot.
  async scheduled(_controller, env, ctx) {
    const started = Date.now();
    ctx.waitUntil(env.ISSUER.getByName('production').fetch(origin + '/atproto/client.json')
      .then(async response => {
        await response.body?.cancel();
        // Visible in Workers logs: a slow or failed ping means the container wasn't warm.
        console.log('Issuer keep-warm', response.status, Date.now() - started + 'ms');
      })
      .catch(error => console.error('Issuer keep-warm failed', error instanceof Error ? error.message : 'unknown')));
  },
};
