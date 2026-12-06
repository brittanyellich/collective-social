import { groupDirectory, membershipScope } from './group-directory.mjs';
import { pdsServiceAuth } from './pds-service-auth.mjs';
import { mcpIntrospection } from './mcp-introspection.mjs';
import { RequestError } from './state.mjs';

// Private service-binding handler for the MCP-first slice. authenticate()
// validates live credentials against deployment-pinned OAuth settings and
// returns the person's DID and granted scopes on each call.
export function mcpDirectoryBinding({ directory, groups, pdsOAuthClient, oauth, authenticate = mcpIntrospection(oauth) }) {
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
        switch (operation) {
          case 'viewer':
            return Response.json({ id: grant.actor, mcpTools: ['collective_discover_groups', 'collective_join_group',
              ...(grant.scopes.includes(membershipScope) ? ['collective_groups'] : [])] });
          case 'groups':
            return Response.json(await adapter.memberships(grant));
          case 'discoverGroups':
            return Response.json(await adapter.discoverGroups(...args));
          case 'joinGroup':
            return Response.json(await adapter.joinGroup(grant, ...args));
          default:
            return new Response(null, { status: 501 });
        }
      } catch (error) {
        return new Response(null, { status: error instanceof RequestError ? error.status : 500 });
      }
    },
  };
}
