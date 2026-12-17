import { groupDid, groupDirectory, membershipScope } from './group-directory.mjs';
import { pdsServiceAuth } from './pds-service-auth.mjs';
import { mcpIntrospection } from './mcp-introspection.mjs';
import { RequestError } from './state.mjs';

// Private service-binding handler for the MCP-first slice. authenticate()
// validates live credentials against deployment-pinned OAuth settings and
// returns the person's DID and granted scopes on each call.
export const discussionReadScope = 'collective:club:discussion:read';
export const discussionWriteScope = 'collective:club:discussion:write';
export const clubAgendaScope = 'collective:club:read';
export const suggestionsReadScope = 'collective:club:suggestions:read';
export const suggestionsWriteScope = 'collective:club:suggestions:write';
export const rehearsalItemScope = 'collective:rehearsal:item';
export const groupHandle = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export const continuationHeader = 'x-collective-continuation';
export const continuationPattern = /^[A-Za-z0-9_-]{43}$/;
const continuationTtl = 15_000;
const maxContinuations = 5000;

async function bearerDigest(authorization) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(authorization ?? ''));
  return Buffer.from(bytes).toString('base64url');
}

export function mcpDirectoryBinding({ directory, groups, pdsOAuthClient, resolveGroupHandle, rehearsalLists, clubAgenda, clubDiscussion, clubSuggestions, oauth,
  authenticate = mcpIntrospection(oauth), now = Date.now }) {
  // One MCP HTTP request makes a viewer call, then (for a group handle) a resolveGroup
  // call, then its tool call. The viewer call
  // introspects the token and returns a continuation the tool call may present
  // instead of introspecting again, once. It is bound to the same bearer token, kept for
  // at most 15 s (never past the token's expiry), and every new MCP request starts
  // with a fresh viewer call, so revocation still applies from the next request.
  const continuations = new Map();
  async function grantFor(request, operation) {
    const authorization = request.headers.get('authorization');
    // Viewer and handle-resolution calls always introspect and leave the continuation
    // untouched; only the tool call itself may consume it.
    const id = operation === 'viewer' || operation === 'resolveGroup' ? undefined : request.headers.get(continuationHeader);
    const saved = continuationPattern.test(id ?? '') && continuations.get(id);
    if (saved) {
      // Claimed before any await, so a replay or a concurrent call finds nothing and introspects.
      continuations.delete(id);
      if (saved.until > now() && saved.digest === await bearerDigest(authorization) && saved.until > now()) return saved.grant;
    }
    return authenticate(authorization);
  }
  async function continuation(request, grant) {
    const until = Math.min(now() + continuationTtl, Number.isInteger(grant.expiresAt) ? grant.expiresAt * 1000 : 0);
    if (until <= now()) return;
    const digest = await bearerDigest(request.headers.get('authorization'));
    // Prune, cap and insert with no await in between, so concurrent viewers can't overshoot.
    for (const [key, entry] of continuations) if (entry.until <= now()) continuations.delete(key);
    while (continuations.size >= maxContinuations) continuations.delete(continuations.keys().next().value);
    const id = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
    continuations.set(id, { grant, until, digest });
    return id;
  }
  const adapter = directory ?? groupDirectory({
    ...groups,
    credential: pdsServiceAuth({
      oauthClient: pdsOAuthClient,
      directoryActor: groups.directoryActor,
      audiences: [...groups.listings.values(), ...(groups.hosts ?? [])].map(({ audience }) => audience),
    }),
  });
  return {
    async fetch(request) {
      if (request.method !== 'POST' || new URL(request.url).pathname !== '/collective'
        || request.headers.get('x-collective-channel') !== 'mcp') return new Response(null, { status: 404 });
      try {
        const body = await request.json().catch(() => undefined);
        const grant = await grantFor(request, body?.operation);
        if (grant?.subjectType !== 'person' || !grant.scopes.includes('collective:mcp')) {
          return new Response(null, { status: 401 });
        }
        if (body === undefined) return new Response(null, { status: 500 });
        const { operation, args } = body;
        const allowedAgenda = clubAgenda && grant.scopes.includes(clubAgendaScope);
        const allowedLists = rehearsalLists && grant.scopes.includes(rehearsalItemScope);
        if (['groupLists', 'readGroupList', 'addGroupListItem'].includes(operation)) {
          if (!allowedLists) return new Response(null, { status: 403 });
          if (!Array.isArray(args)) return new Response(null, { status: 400 });
          const service = await rehearsalLists(grant);
          if (!service || typeof service[operation] !== 'function') return new Response(null, { status: 403 });
          return Response.json(await service[operation](...args));
        }
        const allowedDiscussion = clubDiscussion && grant.scopes.includes(discussionReadScope);
        const allowedDiscussionWrite = allowedDiscussion && grant.scopes.includes(discussionWriteScope);
        if (['thread', 'post', 'finishSection'].includes(operation)) {
          if (!allowedDiscussion || (operation !== 'thread' && !allowedDiscussionWrite)) {
            return new Response(null, { status: 403 });
          }
          if (!Array.isArray(args) || args.length !== (operation === 'post' ? 3 : 2)) {
            return new Response(null, { status: 400 });
          }
          const service = await clubDiscussion(grant);
          if (!service || typeof service[operation] !== 'function') return new Response(null, { status: 403 });
          return Response.json(await service[operation](...args));
        }
        const allowedSuggestions = clubSuggestions && grant.scopes.includes(suggestionsReadScope);
        const allowedSuggestionWrite = allowedSuggestions && grant.scopes.includes(suggestionsWriteScope);
        if (['suggestions', 'suggest', 'withdrawSuggestion'].includes(operation)) {
          if (!allowedSuggestions || (operation !== 'suggestions' && !allowedSuggestionWrite)) return new Response(null, { status: 403 });
          if (!Array.isArray(args) || args.length !== (operation === 'suggestions' ? 1 : 2)) return new Response(null, { status: 400 });
          const service = await clubSuggestions(grant);
          const method = { suggestions: 'list', suggest: 'suggest', withdrawSuggestion: 'withdraw' }[operation];
          return Response.json(await service[method](...args));
        }
        switch (operation) {
          case 'viewer': {
            const service = allowedLists ? await rehearsalLists(grant) : undefined;
            const discussion = allowedDiscussion ? await clubDiscussion(grant) : undefined;
            const id = await continuation(request, grant);
            return Response.json({ id: grant.actor, ...(service && { groupLists: true }),
              ...(allowedDiscussionWrite && discussion?.finishSection && { finishSection: true }),
              ...(allowedDiscussionWrite && discussion?.post && { discussionSpoilers: true }),
              mcpTools: ['collective_discover_groups', 'collective_join_group',
                ...(grant.scopes.includes(membershipScope) ? ['collective_groups'] : []),
                ...(allowedAgenda ? ['collective_group'] : []),
                ...(discussion?.thread ? ['collective_discussion'] : []),
                ...(allowedDiscussionWrite && discussion?.post ? ['collective_post'] : []),
                ...(allowedDiscussionWrite && discussion?.finishSection ? ['collective_finish_section'] : []),
                ...(allowedSuggestions ? ['collective_suggestions'] : []),
                ...(allowedSuggestionWrite ? ['collective_suggest', 'collective_withdraw_suggestion'] : []),
                ...(service ? ['collective_group_lists', 'collective_group_list'] : []),
                ...(service?.addGroupListItem ? ['collective_add_list_item'] : [])] },
              { headers: id ? { [continuationHeader]: id } : {} });
          }
          case 'group':
            if (!allowedAgenda) return new Response(null, { status: 403 });
            if (!Array.isArray(args) || args.length !== 1) return new Response(null, { status: 400 });
            return Response.json(await clubAgenda({ actor: grant.actor, group: args[0] }));
          case 'groups':
            return Response.json(await adapter.memberships(grant));
          case 'resolveGroup': {
            if (!Array.isArray(args) || args.length !== 1 || !groupHandle.test(args[0] ?? '') || args[0].length > 253) {
              return new Response(null, { status: 400 });
            }
            if (!resolveGroupHandle || typeof adapter.verifiedGroup !== 'function') return new Response(null, { status: 503 });
            const [handle] = args;
            let did;
            try {
              did = await resolveGroupHandle(handle);
            } catch (error) {
              return new Response(null, { status: error instanceof RequestError && error.status === 409 ? 409 : 503 });
            }
            if (!groupDid.test(did ?? '')) return new Response(null, { status: 503 });
            const group = await adapter.verifiedGroup(did);
            if (!group) return new Response(null, { status: 404 });
            if (group.handle?.toLowerCase() !== handle) return new Response(null, { status: 409 });
            return Response.json({ did });
          }
          case 'discoverGroups':
            return Response.json(await adapter.discoverGroups(...args));
          case 'joinGroup':
            return Response.json(await adapter.joinGroup(grant, ...args));
          default:
            return new Response(null, { status: 501 });
        }
      } catch (error) {
        if (error?.code === 'invalid_cursor') return Response.json({ error: 'invalid_cursor' }, { status: 400 });
        return new Response(null, { status: error instanceof RequestError ? error.status : 500 });
      }
    },
  };
}
