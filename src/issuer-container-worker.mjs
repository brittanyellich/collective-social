import { DurableObject } from 'cloudflare:workers';

const port = 4400;
const origin = 'https://auth.collectivesocial.app';

export class CollectiveIssuer extends DurableObject {
  async fetch(request) {
    const container = this.ctx.container;
    if (!container.running) {
      container.start({ enableInternet: true, env: {
        COLLECTIVE_ISSUER_CONFIG_JSON: this.env.ISSUER_CONFIG_JSON,
        COLLECTIVE_ISSUER_D1_TOKEN: this.env.ISSUER_D1_TOKEN,
      } });
    }
    const headers = new Headers(request.headers);
    headers.set('x-forwarded-host', new URL(origin).host);
    headers.set('x-forwarded-proto', 'https');
    headers.delete('forwarded');
    try {
      const { pathname, search } = new URL(request.url);
      const url = new URL(pathname + search, 'http://container');
      return await container.getTcpPort(port).fetch(new Request(url, new Request(request, { headers })));
    } catch (error) {
      console.error('Issuer container request failed', error instanceof Error ? error.message : 'unknown');
      return new Response('Issuer temporarily unavailable', { status: 503 });
    }
  }
}

export default {
  fetch(request, env) {
    if (new URL(request.url).origin !== origin) return new Response('Not found', { status: 404 });
    return env.ISSUER.getByName('production').fetch(request);
  },
};
