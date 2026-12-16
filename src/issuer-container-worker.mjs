import { DurableObject } from 'cloudflare:workers';

const port = 4400;
const origin = 'https://auth.collectivesocial.app';
const containerOrigin = 'http://container';
const issuerPath = /^\/(?:\.well-known\/(?:openid-configuration|oauth-authorization-server)|reg|auth|token(?:\/(?:introspection|revocation))?|jwks|interaction\/[^/]+|auth\/[^/]+|atproto\/(?:client\.json|jwks\.json|callback)|browser\/(?:atproto\/(?:client\.json|jwks\.json)|login|callback|logout|session|read|discussion|suggestions|group-join|club-space\/(?:client\.json|(?:(?:item|write|edit|meeting|discussion)\/)?(?:begin|callback|client\.json)))|collective)$/;

export class CollectiveIssuer extends DurableObject {
  ready;

  async start() {
    const container = this.ctx.container;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      try {
        if (!container.running) {
          container.start({ enableInternet: true, env: {
            COLLECTIVE_ISSUER_CONFIG_JSON: this.env.ISSUER_CONFIG_JSON,
            COLLECTIVE_ISSUER_D1_TOKEN: this.env.ISSUER_D1_TOKEN,
          } });
        }
        const response = await container.getTcpPort(port).fetch(containerOrigin + '/atproto/client.json', {
          signal: AbortSignal.timeout(2500),
        });
        await response.body?.cancel();
        if (response.ok) return;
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
      this.ready ??= this.start();
      await this.ready;
      const { pathname, search } = new URL(request.url);
      const url = new URL(pathname + search, containerOrigin);
      return await container.getTcpPort(port).fetch(new Request(url, new Request(request, { headers })));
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
    if (url.origin !== origin || !issuerPath.test(url.pathname)) return new Response('Not found', { status: 404 });
    return env.ISSUER.getByName('production').fetch(request);
  },
};
