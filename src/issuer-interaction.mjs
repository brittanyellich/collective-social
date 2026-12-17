import { joinScope, mcpScope } from './pilot-issuer.mjs';
import { membershipScope } from './group-directory.mjs';
import { clubAgendaScope, discussionReadScope, discussionWriteScope, rehearsalItemScope, suggestionsReadScope, suggestionsWriteScope } from './mcp-directory-binding.mjs';
import { groupPdsScopes } from './pds-service-auth.mjs';
import { consentPage } from './issuer-registration.mjs';
import { applyConsent, refreshCapable } from './issuer-refresh.mjs';

// The issuer's HTTP helpers and its MCP sign-in and consent interaction.
export function issuerInteraction({ issuer, resource, formActions, provider, bridge, resolveAccountId, pdsOAuthClient, config,
  registration, rehearsalLists, clubDiscussion, clubSuggestions, club }) {
  function send(res, status, body, contentType = 'text/plain; charset=utf-8') {
    res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store',
      'content-security-policy': `default-src 'none'; form-action ${formActions}; frame-ancestors 'none'; base-uri 'none'`,
      // Keep the Origin on issuer form posts without sending a referrer to the PDS.
      'referrer-policy': contentType.startsWith('text/html') ? 'same-origin' : 'no-referrer' });
    res.end(body);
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
        return send(res, 200, consentPage({ client, redirectUri: details.params.redirect_uri, staticClients: registration?.staticClients,
          action, durable: refreshCapable(client) }), 'text/html; charset=utf-8');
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
      applyConsent(grant, { resource: resource.href, scopes: grantScopes, client: await provider.Client.find(String(details.params.client_id)), requested: scopes });
      const grantId = await grant.save();
      return provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
    }
    return send(res, 400, 'Unsupported issuer interaction');
  }

  return { send, forward, form, interaction };
}
