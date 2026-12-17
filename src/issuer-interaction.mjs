import { joinScope, mcpScope } from './pilot-issuer.mjs';
import { membershipScope } from './group-directory.mjs';
import { clubAgendaScope, discussionReadScope, discussionWriteScope, rehearsalItemScope, suggestionsReadScope, suggestionsWriteScope } from './mcp-directory-binding.mjs';
import { groupPdsScopes } from './pds-service-auth.mjs';
import { consentPage } from './issuer-registration.mjs';
import { applyConsent, refreshCapable } from './issuer-refresh.mjs';
import { loginPage } from './issuer-pages.mjs';

// The issuer's HTTP helpers and its MCP sign-in and consent interaction.
export function issuerInteraction({ issuer, resource, formActions, provider, bridge, resolveAccountId, pdsOAuthClient, config,
  registration, rehearsalLists, clubDiscussion, clubSuggestions, club }) {
  function send(res, status, body, contentType = 'text/plain; charset=utf-8', styled = false) {
    res.writeHead(status, { 'content-type': contentType, 'cache-control': 'no-store',
      // Only the styled sign-in and consent pages may load the issuer's own stylesheet and logo.
      'content-security-policy': `default-src 'none';${styled ? " style-src 'self'; img-src 'self';" : ''} form-action ${formActions}; frame-ancestors 'none'; base-uri 'none'`,
      // Keep the Origin on issuer form posts without sending a referrer to the PDS.
      'referrer-policy': contentType.startsWith('text/html') ? 'same-origin' : 'no-referrer' });
    res.end(body);
  }

  const page = (res, status, html) => send(res, status, html, 'text/html; charset=utf-8', true);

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
        return page(res, 200, loginPage());
      }
      if (req.method === 'POST') {
        const fields = await form(req);
        const account = String(fields.get('account') ?? fields.get('did') ?? '').trim().slice(0, 256);
        if (!account) return page(res, 400, loginPage({ error: 'Enter your handle or DID to continue.' }));
        let accountId;
        try {
          accountId = await resolveAccountId(account);
        } catch {}
        if (!accountId) return page(res, 400, loginPage({ account, error: 'We couldn’t find that account. Check the spelling of your handle or DID and try again.' }));
        return forward(res, await bridge.begin({ uid: details.uid, accountId, join: wantsJoin,
          memberships: wantsMemberships, club: clubAudiences, spaceWrites, directory: accountId === config.groups.directoryActor }));
      }
    }

    if (details.prompt.name === 'consent' && details.session?.accountId) {
      const accountId = details.session.accountId;
      if (wantsRehearsal && (!rehearsalLists || accountId !== config.clubSpace?.steward)) return send(res, 403, 'Rehearsal consent is only available to the configured steward');
      const pendingScopes = details.prompt.details.missingResourceScopes?.[resource.href] ?? [];
      if (req.method !== 'GET' && req.method !== 'POST') return send(res, 405, 'Method unavailable');
      // One plain line per requested scope this issuer can grant, in the same order and with the same gates as the grant below.
      const consentLines = [
        [mcpScope, true, 'See the list of public groups'],
        [joinScope, wantsJoin, 'Join open groups or ask to be admitted, as you'],
        [membershipScope, wantsMemberships, 'See which groups you belong to'],
        [clubAgendaScope, wantsClub, 'Read the club book, reading plan and meetups in your groups'],
        [discussionReadScope, wantsDiscussion, 'Read club section discussions'],
        [discussionWriteScope, wantsDiscussionWrite, 'Post replies and mark sections finished, as you'],
        [suggestionsReadScope, wantsSuggestions, "Read members' club suggestions"],
        [suggestionsWriteScope, wantsSuggestionWrite, 'Add and withdraw your own club suggestions'],
        [rehearsalItemScope, wantsRehearsal, 'Read and add a private rehearsal list item'],
      ];
      const grantable = new Set(consentLines.filter(([, wanted]) => wanted).map(([scope]) => scope));
      const resumed = req.method === 'GET' && await bridge.resume({ uid: details.uid, accountId });
      if (req.method === 'GET' && !resumed) {
        const client = await provider.Client.find(String(details.params.client_id));
        if (!pendingScopes.every(scope => grantable.has(scope))) return send(res, 400, 'Unsupported consent scope');
        const pending = new Set([...pendingScopes, ...(details.prompt.details.missingOIDCScope ?? [])]);
        const permissions = [...consentLines, ['openid', true, 'See which AT Protocol account you are (your DID)']]
          .filter(([scope, wanted]) => wanted && scopes.has(scope)).map(([scope, , text]) => ({ text, granted: !pending.has(scope) }));
        return page(res, 200, consentPage({ client, redirectUri: details.params.redirect_uri, staticClients: registration?.staticClients,
          permissions, durable: refreshCapable(client) }));
      }
      if (!resumed && (await form(req)).get('decision') !== 'allow') {
        // Cancel ends only this interaction: the client gets access_denied and no grant is saved.
        return provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'The person cancelled the connection' },
          { mergeWithLastSubmission: false });
      }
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
      const grantScopes = pendingScopes.filter(scope => grantable.has(scope));
      if (!grant || grantScopes.length !== pendingScopes.length) return send(res, 400, 'Unsupported consent scope');
      applyConsent(grant, { resource: resource.href, scopes: grantScopes, client: await provider.Client.find(String(details.params.client_id)), requested: scopes });
      const grantId = await grant.save();
      return provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
    }
    return send(res, 400, 'Unsupported issuer interaction');
  }

  return { send, forward, form, interaction };
}
