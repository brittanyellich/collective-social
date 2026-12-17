import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createPilotIssuer } from '../src/pilot-issuer.mjs';
import { publicGroupMeta } from '../src/public-group-meta.mjs';
import { openGroupIndex, syncGroupIndex } from '../src/group-index.mjs';
import { browserServiceRoute } from '../src/issuer-routes.mjs';
import { mcpDirectoryBinding } from '../src/mcp-directory-binding.mjs';
import { registrationFormActions, screenRegistration } from '../src/issuer-registration.mjs';
import { issuerConfig } from '../src/issuer-config.mjs';
import { issuerInteraction } from '../src/issuer-interaction.mjs';
import { issuerAsset } from '../src/issuer-pages.mjs';
import { timedFetch, withTimings } from '../src/server-timing.mjs';

const configPath = process.env.COLLECTIVE_ISSUER_CONFIG;
const configJSON = process.env.COLLECTIVE_ISSUER_CONFIG_JSON;
const publicConfigPath = process.env.COLLECTIVE_ISSUER_PUBLIC_CONFIG;
if (!configPath && !configJSON && !publicConfigPath) throw new Error('Set the issuer configuration');
// Production: a committed public config plus one environment variable per secret.
const config = publicConfigPath ? issuerConfig(JSON.parse(await readFile(publicConfigPath, 'utf8')), process.env)
  : JSON.parse(configJSON ?? await readFile(configPath, 'utf8'));
const { provider, bridge, browser, rehearsalLists, pdsOAuthClient, clientMetadata, issuer, resource, resolveAccountId, resolveGroupHandle, registration, clubAgenda, clubDiscussion, clubSuggestions, club, prune, close } = await createPilotIssuer(config);
const oidc = provider.callback();
const callerKey = Buffer.from(config.groupsServiceKey ?? '');
if (callerKey.length < 32 || !config.groups?.listings) {
  throw new Error('Configure the private group directory and service secret');
}
const index = config.publicGroupIndex ? openGroupIndex(config.groupIndexFilename ?? config.filename) : undefined;
const warn = (message) => process.stderr.write(message + '\n');
const stopIndex = index && syncGroupIndex(index, { warn });
const seedIndex = index?.seed().catch(() => warn('Public group samples unavailable'));
const grainOrigins = [...Object.values(config.groups.listings), ...(config.groups.hosts ?? [])].map(host => host.origin);
const bindingFetch = timedFetch(globalThis.fetch, { grainOrigins });
const groupBinding = mcpDirectoryBinding({
  groups: { index, readPublicMeta: publicGroupMeta(), fetch: bindingFetch, directoryActor: config.groups.directoryActor, hosts: config.groups.hosts, listings: new Map(Object.entries(config.groups.listings)) },
  pdsOAuthClient, resolveGroupHandle, rehearsalLists, clubAgenda, clubDiscussion, clubSuggestions,
  oauth: {
    issuer: issuer.origin, resource: resource.href, endpoint: new URL('/token/introspection', issuer).href,
    clientId: config.introspection.client_id, clientSecret: config.introspection.client_secret, fetch: bindingFetch,
    ...(config.trustProxy === true && { loopback: `http://127.0.0.1:${config.port ?? 4400}` }),
  },
});

// Browsers apply form-action to redirects as well as the form submission.
const loopbackCallbacks = config.clients.flatMap(client => client.redirect_uris ?? [])
  .map(uri => new URL(uri))
  .filter(uri => uri.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(uri.hostname))
  .map(uri => uri.origin);
const formActions = ["'self'", 'https:', ...new Set(loopbackCallbacks), ...registrationFormActions(!!registration)].join(' ');

const { send, forward, interaction } = issuerInteraction({ issuer, resource, formActions, provider, bridge, resolveAccountId,
  pdsOAuthClient, config, registration, rehearsalLists, clubDiscussion, clubSuggestions, club });

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, issuer);
    if (url.origin !== issuer.origin) return send(res, 404, 'Not found');
    if (url.pathname === '/atproto/client.json' && req.method === 'GET') {
      return send(res, 200, JSON.stringify(clientMetadata), 'application/json');
    }
    if (url.pathname === '/atproto/jwks.json' && req.method === 'GET') {
      return send(res, 200, JSON.stringify(pdsOAuthClient.jwks), 'application/json');
    }
    if (browser && req.method === 'GET' && url.pathname === '/browser/atproto/client.json') {
      return send(res, 200, JSON.stringify(browser.metadata), 'application/json');
    }
    if (browser && req.method === 'GET' && url.pathname === '/browser/atproto/jwks.json') {
      return send(res, 200, JSON.stringify(browser.jwks), 'application/json');
    }
    if (browser?.club && req.method === 'GET' && url.pathname === '/browser/club-space/client.json') {
      return send(res, 200, JSON.stringify(browser.club.metadata), 'application/json');
    }
    if (browser?.club?.write && req.method === 'GET' && url.pathname === '/browser/club-space/write/client.json') {
      return send(res, 200, JSON.stringify(browser.club.write.metadata), 'application/json');
    }
    if (browser?.club?.item && req.method === 'GET' && url.pathname === '/browser/club-space/item/client.json') {
      return send(res, 200, JSON.stringify(browser.club.item.metadata), 'application/json');
    }
    if (browser?.club?.edit && req.method === 'GET' && url.pathname === '/browser/club-space/edit/client.json') {
      return send(res, 200, JSON.stringify(browser.club.edit.metadata), 'application/json');
    }
    if (browser?.club?.discussion && req.method === 'GET' && url.pathname === '/browser/club-space/discussion/client.json') {
      return send(res, 200, JSON.stringify(browser.club.discussion.metadata), 'application/json');
    }
    if (browser?.club?.meeting && req.method === 'GET' && url.pathname === '/browser/club-space/meeting/client.json') {
      return send(res, 200, JSON.stringify(browser.club.meeting.metadata), 'application/json');
    }
    if (browser?.pdsDiagnostic?.active() && req.method === 'GET' && url.pathname === '/browser/space-diagnostic/client.json') {
      return send(res, 200, JSON.stringify(browser.pdsDiagnostic.metadata), 'application/json');
    }
    if (browser?.club?.spaceWrite && req.method === 'GET' && url.pathname === '/browser/space-consent/client.json') {
      return send(res, 200, JSON.stringify(browser.club.spaceWrite.metadata), 'application/json');
    }
    if (browser && browserServiceRoute.test(url.pathname)) {
      const supplied = Buffer.from(req.headers['x-collective-service-key'] ?? '');
      if (supplied.length !== callerKey.length || !timingSafeEqual(supplied, callerKey)) return send(res, 404, 'Not found');
      const request = new Request(new URL(url.pathname + url.search, browser.origin), {
        method: req.method, headers: req.headers, ...(req.method === 'POST' && { body: req, duplex: 'half' }),
      });
      return forward(res, await browser.handle(request));
    }
    if (url.pathname === '/collective') {
      const supplied = Buffer.from(req.headers['x-collective-service-key'] ?? '');
      if (supplied.length !== callerKey.length || !timingSafeEqual(supplied, callerKey)) return send(res, 404, 'Not found');
      const request = new Request(url, { method: req.method, headers: req.headers,
        ...(req.method === 'POST' && { body: req, duplex: 'half' }) });
      // Category names, call counts and durations only, for the Worker's Server-Timing.
      const { response, header } = await withTimings(() => groupBinding.fetch(request));
      const timed = new Response(response.body, response);
      timed.headers.set('server-timing', header);
      return forward(res, timed);
    }
    if (url.pathname === '/atproto/callback') {
      return forward(res, await bridge.callback(new Request(url, { method: req.method, headers: req.headers })));
    }
    const asset = req.method === 'GET' && issuerAsset(url.pathname);
    if (asset) return send(res, 200, asset.body, asset.type);
    if (url.pathname.startsWith('/interaction/')) return await interaction(req, res, url);
    if (url.pathname === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
      req.url = '/.well-known/openid-configuration';
    }
    if (registration && url.pathname === '/reg' && req.method === 'POST') {
      const rejected = await screenRegistration(req, registration);
      if (rejected) {
        const { status, ...body } = rejected;
        return send(res, status, JSON.stringify(body), 'application/json');
      }
    }
    return oidc(req, res);
  } catch {
    if (res.headersSent) return res.end();
    return send(res, 400, 'Issuer request could not be completed');
  }
});
const interval = setInterval(async () => {
  try { await prune(); } catch { warn('Issuer grant cleanup unavailable'); }
}, 60_000).unref();
server.listen(config.port ?? 4400, process.env.COLLECTIVE_ISSUER_BIND ?? '127.0.0.1');
function stop() {
  clearInterval(interval);
  stopIndex?.();
  server.close(async () => {
    await seedIndex;
    index?.close();
    await close();
  });
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
