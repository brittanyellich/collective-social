import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createPilotIssuer, joinScope, mcpScope } from '../src/pilot-issuer.mjs';
import { publicGroupMeta } from '../src/public-group-meta.mjs';
import { openGroupIndex, syncGroupIndex } from '../src/group-index.mjs';
import { membershipScope } from '../src/group-directory.mjs';
import { browserServiceRoute } from '../src/issuer-routes.mjs';
import { clubAgendaScope, discussionReadScope, discussionWriteScope, mcpDirectoryBinding, rehearsalItemScope, suggestionsReadScope, suggestionsWriteScope } from '../src/mcp-directory-binding.mjs';
import { groupPdsScopes } from '../src/pds-service-auth.mjs';
import { registrationFormActions, screenRegistration } from '../src/issuer-registration.mjs';
import { issuerConfig } from '../src/issuer-config.mjs';

const configPath = process.env.COLLECTIVE_ISSUER_CONFIG;
const configJSON = process.env.COLLECTIVE_ISSUER_CONFIG_JSON;
const publicConfigPath = process.env.COLLECTIVE_ISSUER_PUBLIC_CONFIG;
if (!configPath && !configJSON && !publicConfigPath) throw new Error('Set the issuer configuration');
// Production: a committed public config plus one environment variable per secret.
const config = publicConfigPath ? issuerConfig(JSON.parse(await readFile(publicConfigPath, 'utf8')), process.env)
  : JSON.parse(configJSON ?? await readFile(configPath, 'utf8'));
const { provider, bridge, browser, rehearsalLists, pdsOAuthClient, clientMetadata, issuer, resource, resolveAccountId, registration, clubAgenda, clubDiscussion, clubSuggestions, club, prune, close } = await createPilotIssuer(config);
const oidc = provider.callback();
const callerKey = Buffer.from(config.groupsServiceKey ?? '');
if (callerKey.length < 32 || !config.groups?.listings) {
  throw new Error('Configure the private group directory and service secret');
}
const index = config.publicGroupIndex ? openGroupIndex(config.groupIndexFilename ?? config.filename) : undefined;
const warn = (message) => process.stderr.write(message + '\n');
const stopIndex = index && syncGroupIndex(index, { warn });
const seedIndex = index?.seed().catch(() => warn('Public group samples unavailable'));
const groupBinding = mcpDirectoryBinding({
  groups: { index, readPublicMeta: publicGroupMeta(), directoryActor: config.groups.directoryActor, hosts: config.groups.hosts, listings: new Map(Object.entries(config.groups.listings)) },
  pdsOAuthClient, rehearsalLists, clubAgenda, clubDiscussion, clubSuggestions,
  oauth: {
    issuer: issuer.origin, resource: resource.href, endpoint: new URL('/token/introspection', issuer).href,
    clientId: config.introspection.client_id, clientSecret: config.introspection.client_secret,
  },
});

// Browsers apply form-action to redirects as well as the form submission.
const loopbackCallbacks = config.clients.flatMap(client => client.redirect_uris ?? [])
  .map(uri => new URL(uri))
  .filter(uri => uri.protocol === 'http:' && ['127.0.0.1', '[::1]', 'localhost'].includes(uri.hostname))
  .map(uri => uri.origin);
const formActions = ["'self'", 'https:', ...new Set(loopbackCallbacks), ...registrationFormActions(!!registration)].join(' ');

function send(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store',
    'content-security-policy': `default-src 'none'; form-action ${formActions}; frame-ancestors 'none'; base-uri 'none'`,
    // Keep the Origin on issuer form posts without sending a referrer to the PDS.
    'referrer-policy': contentType.startsWith('text/html') ? 'same-origin' : 'no-referrer' });
  res.end(body);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, character => `&#${character.charCodeAt(0)};`);
}

async function forward(res, response) {
  const responseHeaders = Object.fromEntries(response.headers);
  const cookies = response.headers.getSetCookie();
  if (cookies.length) responseHeaders['set-cookie'] = cookies;
  res.writeHead(response.status, responseHeaders);
  res.end(await response.text());
}

async function form(req) {
  if (req.headers.origin !== issuer.origin
    || req.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') throw new Error('Invalid consent request');
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 4096) throw new Error('Consent request too large');
  }
  return new URLSearchParams(body);
}

async function interaction(req, res, url) {
  const details = await provider.interactionDetails(req, res);
  if (url.pathname !== '/interaction/' + details.uid) return send(res, 404, 'Unknown interaction');
  const scopes = new Set(String(details.params.scope ?? '').split(' '));
  const wantsJoin = scopes.has(joinScope);
  const wantsMemberships = scopes.has(membershipScope);
  const wantsRehearsal = scopes.has(rehearsalItemScope);
  const wantsDiscussion = !!clubDiscussion && scopes.has(discussionReadScope);
  const wantsDiscussionWrite = wantsDiscussion && club.spaceWrites.length > 0 && scopes.has(discussionWriteScope);
  const wantsSuggestions = !!clubSuggestions && scopes.has(suggestionsReadScope);
  const wantsSuggestionWrite = wantsSuggestions && scopes.has(suggestionsWriteScope);
  const wantsClub = !!club && (scopes.has(clubAgendaScope) || wantsDiscussion || wantsSuggestions);
  const clubAudiences = wantsClub ? [club.audience] : [];
  const spaceWrites = [...(wantsDiscussionWrite ? club.spaceWrites : []), ...(wantsSuggestionWrite ? club.suggestionWrites : [])];
  if (details.prompt.name === 'login') {
    if (req.method === 'GET') {
      const actor = await bridge.resumeLogin(details.uid);
      if (actor) return provider.interactionFinished(req, res, { login: { accountId: actor } }, { mergeWithLastSubmission: false });
      return send(res, 200, '<!doctype html><title>Collective Social sign-in</title><h1>Connect your AT Protocol account</h1>'
        + '<form method="post"><label>Handle or DID <input name="account" required autocapitalize="none" spellcheck="false"></label><button>Continue to your PDS</button></form>',
      'text/html; charset=utf-8');
    }
    if (req.method === 'POST') {
      const fields = await form(req);
      let accountId;
      try {
        accountId = await resolveAccountId(fields.get('account') ?? fields.get('did'));
      } catch {
        return send(res, 400, 'That account could not be resolved. Go back and try your AT Protocol handle or DID.');
      }
      if (!accountId) return send(res, 400, 'Enter an AT Protocol handle or DID to continue.');
      return forward(res, await bridge.begin({ uid: details.uid, accountId, join: wantsJoin,
        memberships: wantsMemberships, club: clubAudiences, spaceWrites, directory: accountId === config.groups.directoryActor }));
    }
  }

  if (details.prompt.name === 'consent' && details.session?.accountId) {
    const accountId = details.session.accountId;
    if (wantsRehearsal && (!rehearsalLists || accountId !== config.clubSpace?.steward)) return send(res, 403, 'Rehearsal consent is only available to the configured steward');
    const pendingScopes = details.prompt.details.missingResourceScopes?.[resource.href] ?? [];
    if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, 'Method unavailable');
    const resumed = req.method === 'GET' && await bridge.resume({ uid: details.uid, accountId });
    if (req.method === 'GET' && !resumed) {
      const actions = ['list public groups'];
      if (wantsJoin) actions.push('join open groups or request admission');
      if (wantsMemberships) actions.push('list my memberships');
      if (wantsClub) actions.push('read the club book, reading plan and meetups in groups I belong to');
      if (wantsDiscussion) actions.push('read club section discussions');
      if (wantsDiscussionWrite) actions.push('post replies and mark sections finished as me');
      if (wantsSuggestions) actions.push("read members' club suggestions");
      if (wantsSuggestionWrite) actions.push('add and withdraw my own club suggestions');
      if (wantsRehearsal) actions.push('read and add a private rehearsal list item');
      const action = 'Allow Collective to ' + actions.join(', ');
      const client = await provider.Client.find(String(details.params.client_id));
      const returnHost = URL.parse(String(details.params.redirect_uri ?? ''))?.host ?? 'unknown';
      return send(res, 200, '<!doctype html><title>Collective Social consent</title><h1>Connect your MCP client</h1>'
        + '<p>App: <strong>' + escapeHtml(client?.clientName ?? 'Unnamed MCP client') + '</strong>. After you approve, you return to <strong>'
        + escapeHtml(returnHost) + '</strong>. Only continue if you started this connection.</p>'
        + '<form method="post"><button>' + action + '</button></form>', 'text/html; charset=utf-8');
    }
    if (!resumed) await form(req);
    if (wantsJoin || wantsMemberships || wantsClub) {
      if (accountId === config.groups.directoryActor) return send(res, 403, 'The directory account only discovers public groups');
      const needed = groupPdsScopes(config.audiences, { joinAccess: wantsJoin, memberships: wantsMemberships, club: clubAudiences, spaceWrites }).split(' ');
      if (!await pdsOAuthClient.hasPermissions(accountId, needed)) {
        if (resumed) return send(res, 400, 'PDS authorization did not include the requested group access');
        return forward(res, await bridge.begin({ uid: details.uid, accountId, join: wantsJoin, memberships: wantsMemberships, club: clubAudiences, spaceWrites }));
      }
    }
    const grant = details.grantId ? await provider.Grant.find(details.grantId) :
      new provider.Grant({ accountId, clientId: details.params.client_id });
    const grantScopes = pendingScopes.filter(scope => [mcpScope, joinScope, membershipScope, ...(wantsClub && scopes.has(clubAgendaScope) ? [clubAgendaScope] : []),
      ...(wantsDiscussion ? [discussionReadScope] : []), ...(wantsDiscussionWrite ? [discussionWriteScope] : []),
      ...(wantsSuggestions ? [suggestionsReadScope] : []), ...(wantsSuggestionWrite ? [suggestionsWriteScope] : []),
      ...(wantsRehearsal ? [rehearsalItemScope] : [])].includes(scope));
    if (!grant || grantScopes.length !== pendingScopes.length) return send(res, 400, 'Unsupported consent scope');
    if (grantScopes.length) grant.addResourceScope(resource.href, grantScopes.join(' '));
    const grantId = await grant.save();
    return provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
  }
  return send(res, 400, 'Unsupported issuer interaction');
}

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
      return forward(res, await groupBinding.fetch(request));
    }
    if (url.pathname === '/atproto/callback') {
      return forward(res, await bridge.callback(new Request(url, { method: req.method, headers: req.headers })));
    }
    if (url.pathname.startsWith('/interaction/')) return await interaction(req, res, url);
    if (url.pathname === '/.well-known/oauth-authorization-server' && req.method === 'GET') {
      req.url = '/.well-known/openid-configuration';
    }
    if (registration && url.pathname === '/reg' && req.method === 'POST') {
      const rejected = await screenRegistration(req, registration);
      if (rejected) return send(res, 400, JSON.stringify(rejected), 'application/json');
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
