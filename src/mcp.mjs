import { meetingInput } from './club-meeting.mjs';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import { groupDid, maxDiscoveryCursor, membershipScope } from './group-directory.mjs';
import { clubAgendaScope, groupHandle, discussionReadScope, discussionWriteScope, suggestionsReadScope, suggestionsWriteScope } from './mcp-directory-binding.mjs';
import { listKey, listName, listPolicy, listSearch, listSource, retryId } from './group-list.mjs';
import { RequestError } from './state.mjs';
import { instructionsFor } from './agent-docs.mjs';

export const key = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/);
export const stars = z.coerce.number().int().min(1).max(10);
export const review = z.string().trim().max(15000);
export const post = z.object({
  text: z.string().trim().min(1).max(2000),
  spoiler: z.boolean().optional(),
  parent: z.string().min(1).max(420).optional(),
  requestId: z.string().regex(/^[a-zA-Z0-9_-]{8,128}$/),
});

// Bare handles may be up to 253 characters; `@` + 253 is also accepted.
const groupInput = z.string().max(512).regex(groupDid).or(key).or(z.string().max(254).regex(new RegExp('^@?' + groupHandle.source.slice(1), 'i')))
  .describe('Group DID (did:plc:…), group handle up to 253 characters (overcommitted.example or @overcommitted.example), or demo group key.');
const resolveErrors = { 400: 'Invalid group handle', 404: 'Group handle not found', 409: 'Group handle does not match the verified group' };

// Handles resolve through the atproto identity resolver (handle → DID and the
// DID document lists the handle), then a targeted check that the DID is a
// declared Grain group whose verified handle matches. Callers receive only
// the canonical DID.
export async function resolveGroupInput(service, input) {
  if (groupDid.test(input) || (!input.startsWith('@') && !input.includes('.'))) return input;
  const handle = input.replace(/^@/, '').toLowerCase();
  if (handle.length > 253 || !groupHandle.test(handle)) throw new RequestError(400, 'Invalid group handle');
  if (typeof service.resolveGroup !== 'function') throw new RequestError(503, 'Group handle resolver unavailable');
  let result;
  try {
    result = await service.resolveGroup(handle);
  } catch (error) {
    throw new RequestError(error?.status in resolveErrors ? error.status : 503,
      resolveErrors[error?.status] ?? 'Group handle resolver unavailable; try again');
  }
  if (typeof result?.did !== 'string' || !groupDid.test(result.did)) throw new RequestError(503, 'Group handle resolver unavailable; try again');
  return result.did;
}

export async function mcp(request, service) {
  const viewer = await service.viewer();
  const enabledTools = viewer.mcpTools;
  const server = new McpServer({ name: 'collective-social', version: '0.1.0' }, { instructions: instructionsFor(enabledTools) });
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  function tool(name, description, inputSchema, writes, run) {
    if (enabledTools && !enabledTools.includes(name)) return;
    server.registerTool(name, { description, inputSchema: inputSchema.strict(),
      annotations: { readOnlyHint: !writes, destructiveHint: false, idempotentHint: true, openWorldHint: false } },
    async (fields) => {
      try {
        const result = await run(typeof fields?.group === 'string'
          ? { ...fields, group: await resolveGroupInput(service, fields.group) } : fields);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (error) {
        return { isError: true, content: [{ type: 'text', text: error instanceof RequestError ? error.message : 'Request unavailable' }] };
      }
    });
  }
  const group = z.object({ group: groupInput });
  const section = group.extend({ section: key });
  tool('collective_groups', 'List the groups available to the authorized member.', z.object({}), false, async () => {
    const result = await service.groups();
    return Array.isArray(result) ? { groups: result } : result;
  });
  const discovery = z.object({ query: z.string().trim().max(100).optional(),
    cursor: z.string().max(maxDiscoveryCursor).optional() });
  tool('collective_discover_groups', 'Find publicly discoverable Atmosphere Groups by name, handle, or DID. status is complete only when every candidate was checked; partial lists reasons (deadline, cap, upstream_error, page_limit, cursor_capacity). Pass the returned cursor unchanged to continue.',
    discovery, false, (filters) => service.discoverGroups(filters));
  tool('collective_join_group', 'Join an open public group or request approval as the signed-in person. Confirm the exact group and its join policy first.', group.extend({ confirm: z.literal(true) }), true,
    ({ group: id, confirm }) => service.joinGroup(id, confirm));
  tool('collective_group', 'Read a group, its book list, current member reading and active club.', group, false,
    (args) => service.group(args.group));
  tool('collective_shelves', 'Read your BookHive statuses and Popfeed book shelves.', z.object({}), false, () => service.shelves());
  tool('collective_add_book', 'Add a book reference to an authorized group list.', group.extend({ book: key }), true,
    (args) => service.add(args.group, args.book));
  tool('collective_review', 'Set a rating (integer 1–10) and review on your own BookHive book record.', z.object({ book: key, stars: stars.optional(), review }), true,
    (args) => service.review(args.book, args.stars, args.review));
  if (service.finishSection) tool('collective_finish_section', 'Mark the selected section as read and unlock its spoilers for the signed-in member. saved means your PDS acknowledged it; clubIndex is confirmed (visible in the club index you read from, at this cid), not_yet_visible, or unknown (the check failed).',
    section, true, ({ group: id, section: sectionId }) => service.finishSection(id, sectionId));
  tool('collective_discussion', 'Read posts and replies in a specific club section from the group\'s index, which can lag recent writes: a missing new post is not proof it failed.', section, false,
    (args) => service.thread(args.group, args.section));
  tool('collective_post', 'Post in a specific club section, saved to your own PDS. Supply parent when replying. It can take a while to appear in collective_discussion; re-read later rather than posting again, and reuse the same requestId on any retry so it is not duplicated. saved means your PDS acknowledged it; clubIndex is confirmed (visible in the club index you read from, at this cid), not_yet_visible, or unknown (the check failed).',
    section.merge(viewer.discussionSpoilers ? post.extend({ spoiler: z.boolean().optional() }) : post), true, ({ group: groupId, section: sectionId, ...input }) => service.post(groupId, sectionId, input));
  if (service.suggestions) {
    tool('collective_suggestions', "Read members' suggestions for a club, newest first, from the group's index, which can lag recent writes: a missing new suggestion is not proof it failed.", group, false, ({ group: id }) => service.suggestions(id));
    tool('collective_suggest', 'Suggest a book, episode, or HTTPS link to your club as yourself, saved to your own PDS. It can take a while to appear in collective_suggestions; re-read later rather than suggesting again, and reuse the same requestId on any retry so it is not duplicated. saved means your PDS acknowledged it; clubIndex is confirmed (visible in the club index you read from, at this cid), not_yet_visible, or unknown (the check failed).',
      group.extend({ source: listSource, note: z.string().trim().max(500).optional(), requestId: retryId }), true,
      ({ group: id, ...input }) => service.suggest(id, input));
    tool('collective_withdraw_suggestion', 'Withdraw one of your own suggestions by its ref. withdrawn means your PDS confirmed the record is not there (deletes are idempotent); collective_suggestions may still list it until the group index catches up.', group.extend({ ref: z.string().max(1200) }), true,
      ({ group: id, ref }) => service.withdrawSuggestion(id, ref));
  }
  if (service.scheduleMeeting) {
    tool('collective_schedule_meeting', 'Set the current club book, section, date and location (online with an https link, or in person with an address or place). Group admin required.',
      group.merge(meetingInput), true, ({ group: id, ...input }) => service.scheduleMeeting(id, input));
  }
  if (service.groupLists) {
    if (service.searchListItems) {
      tool('collective_search_list_items', 'Search books and podcast episodes available to add to a group list.',
        group.merge(listSearch), false, ({ group: id, ...filters }) => service.searchListItems(id, filters));
    }
    const list = group.extend({ list: listKey });
    tool('collective_group_lists', 'List private group lists and who can contribute.', group, false,
      ({ group: id }) => service.groupLists(id));
    tool('collective_group_list', 'Read a private group list and its attributed entries.', list, false,
      ({ group: id, list: listId }) => service.readGroupList(id, listId));
    if (service.createGroupList) tool('collective_create_group_list', 'Create a private list owned by a group. Requires list management permission.',
      list.extend({ name: listName, policy: listPolicy }), true,
      ({ group: id, ...input }) => service.createGroupList(id, input));
    if (service.setGroupListPolicy) tool('collective_set_list_contributors', 'Set who can add to a private group list. Requires list management permission.',
      list.extend({ policy: listPolicy }), true, ({ group: id, list: listId, policy }) => service.setGroupListPolicy(id, listId, policy));
    if (service.addGroupListItem) tool('collective_add_list_item', 'Add a book, episode, or HTTPS link to a private group list. Reuse retryId when retrying.',
      list.extend({ source: listSource, retryId }), true,
      ({ group: id, list: listId, source, retryId: requestId }) => service.addGroupListItem(id, listId, source, requestId));
  }
  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    response.headers.set('cache-control', 'no-store');
    return response;
  } finally {
    await server.close();
  }
}

export function mcpResource(env) {
  if ((!env.GROUPS && !(env.GROUPS_ORIGIN && env.GROUPS_SERVICE_KEY)) || !env.MCP_ORIGIN || !env.MCP_ISSUER) return;
  const origin = URL.parse(env.MCP_ORIGIN);
  const issuer = URL.parse(env.MCP_ISSUER);
  if (origin?.protocol !== 'https:' || origin.origin !== env.MCP_ORIGIN
    || issuer?.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) return;
  return {
    origin: origin.origin,
    metadataUrl: new URL('/.well-known/oauth-protected-resource/mcp', origin).href,
    metadata: {
      resource: new URL('/mcp', origin).href,
      authorization_servers: [env.MCP_ISSUER],
      bearer_methods_supported: ['header'],
      scopes_supported: ['collective:mcp', 'collective:groups:join', membershipScope,
        ...(env.MCP_CLUB_READ === 'true' ? [clubAgendaScope] : []),
        ...(env.MCP_DISCUSSION === 'true' ? [discussionReadScope, discussionWriteScope] : []),
        ...(env.MCP_SUGGESTIONS === 'true' ? [suggestionsReadScope, suggestionsWriteScope] : []),
        ...(env.MCP_REHEARSAL === 'true' ? ['collective:rehearsal:item'] : [])],
    },
  };
}
