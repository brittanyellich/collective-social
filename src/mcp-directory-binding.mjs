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

export function mcpDirectoryBinding({ directory, groups, pdsOAuthClient, resolveGroupHandle, rehearsalLists, clubAgenda, clubDiscussion, clubSuggestions, oauth, authenticate = mcpIntrospection(oauth) }) {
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
        const grant = await authenticate(request.headers.get('authorization'));
        if (grant?.subjectType !== 'person' || !grant.scopes.includes('collective:mcp')) {
          return new Response(null, { status: 401 });
        }
        const { operation, args } = await request.json();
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
                ...(service?.addGroupListItem ? ['collective_add_list_item'] : [])] });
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
