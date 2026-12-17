import { h } from './view.mjs';
import { membershipScope } from './group-directory.mjs';
import { clubAgendaScope, discussionReadScope, discussionWriteScope, rehearsalItemScope, suggestionsReadScope, suggestionsWriteScope } from './mcp-directory-binding.mjs';
import { accessTtl, refreshAbsolute, refreshIdle } from './issuer-refresh.mjs';

// One source for every "For agents" surface: the homepage block, /llms.txt, the
// MCP initialize instructions and the 401 body. Facts here must match the code.
export const purpose = 'Collective is for book clubs and reading groups on the Atmosphere (atproto). Members see what their groups are reading, discuss sections and suggest books; posts and suggestions are saved to each member’s own account server.';

export const serverInstructions = 'Call collective_groups first; read collective_discussion before posting; reuse requestId on retry, never re-post.';

// Only when this connection lacks collective_groups does the server say so,
// instead of pointing the agent at a tool it cannot call.
export function instructionsFor(tools) {
  return !tools || tools.includes('collective_groups') ? serverInstructions
    : `${serverInstructions} This connection has no collective_groups: reconnect and approve ${membershipScope} to use it.`;
}

const scopeInfo = {
  'collective:mcp': { required: true, what: 'Connect to Collective’s MCP server. Every tool needs it.' },
  'collective:groups:join': { what: 'Join an open group, or ask to join one (collective_join_group).' },
  [membershipScope]: { what: 'List the groups you belong to (collective_groups). Needed for the recommended first call.' },
  [clubAgendaScope]: { what: 'Read a club’s schedule and meetups (collective_group).' },
  [discussionReadScope]: { what: 'Read section discussions (collective_discussion).' },
  [discussionWriteScope]: { what: 'Post to a discussion and mark a section finished. Needs the discussion read scope too.' },
  [suggestionsReadScope]: { what: 'Read book suggestions (collective_suggestions).' },
  [suggestionsWriteScope]: { what: 'Suggest and withdraw books. Needs the suggestions read scope too.' },
  [rehearsalItemScope]: { what: 'Read and add to private group lists (collective_group_lists, collective_group_list, collective_add_list_item).' },
};

const days = seconds => seconds / 86_400;
const lifetimes = `Access tokens last ${accessTtl / 3600} hour. Refresh tokens need offline_access and a client that supports the refresh_token grant; they expire after ${days(refreshIdle)} days unused and ${days(refreshAbsolute)} days after you approve, whichever comes first.`;

export const rules = [
  'Re-read, never re-post. After a timeout or unclear error, read the current state first; a write may already have happened. Reuse the same requestId if you retry.',
  'Reads come from the club index, which can lag behind a save. A new post or suggestion that isn’t listed yet is not proof it failed.',
  'Unknown query parameters on the MCP URL are ignored.',
  '401 means sign in or renew through OAuth; follow resource_metadata in the WWW-Authenticate header. 403 means you are signed in but not allowed; asking again won’t help.',
];

export function agentFacts(resource, issuer) {
  const mcp = resource.metadata.resource;
  const metadataRoot = new URL('/.well-known/oauth-protected-resource', resource.origin).href;
  return {
    mcp, issuer, registration: issuer.replace(/\/$/, '') + '/reg', metadataPath: resource.metadataUrl, metadataRoot,
    scopes: resource.metadata.scopes_supported.map(name => ({ name, ...(scopeInfo[name] ?? { what: 'See the tool descriptions.' }) })),
  };
}

export function unauthorizedBody(resource) {
  return JSON.stringify({ error: 'unauthorized', message: `Authorization required. Sign in first through OAuth; details are in the protected-resource metadata at ${resource.metadataUrl} (also served at ${new URL('/.well-known/oauth-protected-resource', resource.origin).href}).`,
    resource_metadata: resource.metadataUrl, resource_metadata_root: new URL('/.well-known/oauth-protected-resource', resource.origin).href });
}

const scopeLine = scope => `\`${scope.name}\` (${scope.required ? 'required' : 'optional'}): ${scope.what}`;

export function llmsTxt(facts) {
  return `# Collective

> ${purpose}

## For agents

- MCP server (Streamable HTTP): ${facts.mcp}
- Sign-in: OAuth 2.1 with PKCE (S256) at ${facts.issuer}. Register your client with Dynamic Client Registration: POST ${facts.registration}. No client ID from us is needed.
- Protected-resource metadata: ${facts.metadataPath} and ${facts.metadataRoot}
- Lifetimes: ${lifetimes}
- First call: \`collective_groups\`, which lists the groups you belong to.

## Scopes

Ask only for what the task needs.

${facts.scopes.map(scope => `- ${scopeLine(scope)}`).join('\n')}

## Rules

- ${serverInstructions}
${rules.map(rule => `- ${rule}`).join('\n')}
`;
}

export function forAgentsBlock(facts) {
  const code = value => `<code>${h(value)}</code>`;
  return `<section class="for-agents" aria-labelledby="for-agents-title">
<h2 id="for-agents-title">For agents</h2>
<p>Connect an AI agent to read and post for you in your groups.</p>
<dl>
<dt>MCP server</dt><dd>${code(facts.mcp)}</dd>
<dt>Sign-in</dt><dd>OAuth 2.1 with PKCE and Dynamic Client Registration at ${code(facts.registration)}. Metadata: ${code(facts.metadataPath)}</dd>
<dt>Scopes</dt><dd><ul>${facts.scopes.map(scope => `<li>${code(scope.name)} <em>${scope.required ? 'required' : 'optional'}</em>: ${h(scope.what)}</li>`).join('')}</ul></dd>
<dt>Lifetimes</dt><dd>${h(lifetimes)}</dd>
<dt>First call</dt><dd>${code('collective_groups')}, then read ${code('collective_discussion')} before posting. Reuse ${code('requestId')} on retry; never re-post.</dd>
</dl>
<p><a href="/llms.txt">/llms.txt</a> · <a href="/connect">Connect your agent</a></p>
</section>`;
}
