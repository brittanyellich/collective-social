import { clubSectionProgress } from './club-section-progress.mjs';
import { scopeList } from './scope-list.mjs';
import { formLocation, meetingLocation } from './club-meeting.mjs';
import { timedFetch, withTimings } from './server-timing.mjs';

// Page reads report their upstream timings to the browser Worker.
function timedReads(handle) {
  return async (request, ...rest) => {
    if (request.method !== 'GET' || new URL(request.url).pathname !== '/browser/read') return handle(request, ...rest);
    const { response, header } = await withTimings(() => handle(request, ...rest));
    if (!response) return response;
    const timed = new Response(response.body, response);
    timed.headers.set('server-timing', header);
    return timed;
  };
}
import { meetingStart } from './club-setup-fields.mjs';
import { createReadingPlan, proposeReadingPlan } from './club-reading-plan.mjs';
import { createFirstMeeting, firstMeetingProposal, firstMeetingScope } from './space-club-schedule.mjs';
import { bookReference } from './bookhive.mjs';
import { catalogReader } from './book-cover.mjs';
import { editRehearsalList, rehearsalListEditScopes } from './rehearsal-list-editor.mjs';
import { createDiscussionScope, spaceClubDiscussionWriter } from './space-club-discussion-write.mjs';
import { clubProgressCollection, clubResponseCollection, discussionDiagnosticsActive, spaceClubDiscussion } from './space-club-discussion.mjs';
import { clubSuggestionCollection, spaceClubSuggestions, suggestionScope } from './space-club-suggestions.mjs';
import { spaceClubAgenda } from './space-club-agenda.mjs';
import { clubAgendaScope, discussionReadScope, discussionWriteScope, rehearsalItemScope, suggestionsReadScope, suggestionsWriteScope } from './mcp-directory-binding.mjs';
import { RequestError } from './state.mjs';
import { spaceGroupLists } from './space-group-lists.mjs';
import { clubSpaceReader } from './club-space-reader.mjs';
import { rehearsalItemLease, rehearsalList, stewardRehearsal } from './club-space-rehearsal.mjs';
import { clubSpaceTarget, provisionClubSpace, rehearsalWriteScopes } from './club-space.mjs';
import { clubSpaceConsent } from './club-space-consent.mjs';
import { createSafeFetch } from '@atproto-labs/fetch-node';
import { browserBookHive, browserReading } from './browser-reading.mjs';
import { browserSessions } from './browser-session.mjs';
import { JoseKey, NodeOAuthClient } from '@atproto/oauth-client-node';
import { Provider } from 'oidc-provider';
import { scopedPdsSessions, sessionPartition } from './issuer-pds-sessions.mjs';
import { openIssuerD1 } from './issuer-d1.mjs';
import { issuerStorage, openIssuerStorage } from './issuer-storage.mjs';
import { openIssuerGrants } from './issuer-grants.mjs';
import { assertRefreshClients, refreshAdapter, refreshAuthorization, refreshConfiguration, refreshRecovery } from './issuer-refresh.mjs';
import { groupDid, groupDirectory, knownClubCounts, membershipScope } from './group-directory.mjs';
import { publicGroupMeta } from './public-group-meta.mjs';
import { mcpIssuerBridge } from './mcp-issuer-bridge.mjs';
import { clientAddressHeader } from './issuer-config.mjs';
import { defaultRegistrationHosts, registrationCapacity, registrationLimiter, registrationPolicies } from './issuer-registration.mjs';
import { oauthStore, subjectSessionStore } from './oauth-store.mjs';
import { browserPdsScopes, groupPdsScopes, pdsServiceAuth } from './pds-service-auth.mjs';

export const mcpScope = 'collective:mcp';
export const joinScope = 'collective:groups:join';

export async function createPilotIssuer(config, { isSteward: stewardCheck, catalogBook = catalogReader(), grantDatabase } = {}) {
  const issuer = new URL(config.issuer);
  const resource = new URL(config.resource);
  if (issuer.protocol !== 'https:' || issuer.href !== issuer.origin + '/'
    || resource.protocol !== 'https:' || resource.pathname !== '/mcp' || resource.search || resource.hash) {
    throw new TypeError('Expected HTTPS issuer origin and MCP resource');
  }
  if (!config.clients?.length || !config.cookieKeys?.length || !config.issuerJwks?.keys?.length
    || !config.pdsKeyset?.length || !config.introspection?.client_id || !config.introspection?.client_secret
    || !config.audiences?.length) throw new TypeError('Incomplete pilot issuer configuration');
  assertRefreshClients(config.clients);
  const clubHost = config.clubSpace && config.groups?.listings?.[config.clubSpace.group];
  const mcpClub = config.clubSpace?.mcpRead === true && config.clubSpace.readAgenda === true
    && (config.clubSpace.setupScheduleSpace === true || config.clubSpace.rehearsal !== true) ? clubHost : undefined;
  if (config.clubSpace?.mcpRead === true && (!mcpClub || URL.parse(mcpClub.origin)?.origin !== mcpClub.origin
    || !config.audiences?.includes(mcpClub.audience))) throw new TypeError('MCP club reads need the pinned club Group Host and audience');
  const registration = config.registration?.enabled === true;
  if (registration && config.registration.httpsHosts !== undefined && (!Array.isArray(config.registration.httpsHosts)
    || config.registration.httpsHosts.some(host => typeof host !== 'string' || URL.parse('https://' + host)?.host !== host))) {
    throw new TypeError('Expected registration HTTPS hostnames');
  }
  if (registration && config.registration.policy !== undefined && !registrationPolicies.includes(config.registration.policy)) {
    throw new TypeError('Expected registration policy open or allowlist');
  }
  for (const key of ['perAddress', 'perHour', 'maxClients']) {
    const value = config.registration?.[key];
    if (registration && value !== undefined && !(Number.isInteger(value) && value > 0)) throw new TypeError('Expected positive registration ' + key);
  }
  const mcpDiscussion = config.clubSpace?.mcpDiscussion === true;
  const mcpDiscussionWrite = mcpDiscussion && config.clubSpace.mcpDiscussionWrite === true;
  if (mcpDiscussion && (!mcpClub || config.clubSpace.discussionSpace !== true)) {
    throw new TypeError('MCP discussion needs MCP club reads and the discussion Space');
  }
  const mcpSuggestions = config.clubSpace?.mcpSuggestions === true;
  if (mcpSuggestions && (!mcpClub || config.clubSpace.discussionSpace !== true || config.clubSpace.suggestions !== true)) {
    throw new TypeError('MCP suggestions need MCP club reads, the discussion Space and suggestions');
  }
  const mcpDiscussionWrites = mcpDiscussionWrite ? [clubResponseCollection, clubProgressCollection]
    .map(collection => createDiscussionScope(config.clubSpace.group, collection, { discussion: true })) : [];
  const mcpSuggestionWrites = mcpSuggestions ? ['create', 'delete'].map(action => suggestionScope(config.clubSpace.group, action)) : [];
  const mcpSpaceWrites = [...mcpDiscussionWrites, ...mcpSuggestionWrites];
  const callbackUrl = new URL('/atproto/callback', issuer).href;
  const clientId = new URL('/atproto/client.json', issuer).href;
  const interactionPath = (id) => '/interaction/' + id;
  const secret = Buffer.from(config.storageKey, 'base64');
  const database = config.d1 && await openIssuerD1({ ...config.d1, token: process.env.COLLECTIVE_ISSUER_D1_TOKEN });
  const state = database ? issuerStorage(database) : openIssuerStorage(config.filename);
  let grants;
  let browserFetch;
  let itemLease;
  let rehearsalLists;
  let mcpFetch;
  let clubAgenda;
  let clubDiscussion;
  let clubSuggestions;
  const itemPilot = config.clubSpace?.rehearsal === true && config.clubSpace?.readLists === true
    && config.clubSpace?.writeItems === true;
  try {
    grants = openIssuerGrants({ filename: config.filename, database: grantDatabase ?? database, secret, issuer: issuer.origin });
    const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
    const clientMetadata = {
      client_id: clientId, application_type: 'web', client_name: 'Collective Social MCP',
      redirect_uris: [callbackUrl], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256', dpop_bound_access_tokens: true,
      scope: groupPdsScopes(config.audiences, { memberships: true, club: mcpClub ? [mcpClub.audience] : [], spaceWrites: mcpSpaceWrites }), jwks_uri: new URL('/atproto/jwks.json', issuer).href,
    };
    const keyset = await Promise.all(config.pdsKeyset.map(key => JoseKey.fromJWK(key)));
    const locks = new Map();
    async function requestLock(key, callback) {
      const previous = locks.get(key) ?? Promise.resolve();
      const current = previous.then(callback);
      const released = current.catch(() => {});
      locks.set(key, released);
      try {
        return await current;
      } finally {
        if (locks.get(key) === released) locks.delete(key);
      }
    }
    const makeClient = ({ actor, attempt, partition }) => {
      const sessionStore = store('mcp-pds-session', partition);
      return new NodeOAuthClient({
        clientMetadata, keyset, requestLock, stateStore: store('mcp-pds-state', attempt),
        sessionStore: actor ? subjectSessionStore(sessionStore, actor) : sessionStore,
      });
    };
    const clientFor = ({ actor, attempt, scope }) => makeClient({ actor, attempt, partition: sessionPartition(scope) });
    const lookupClients = new Map();
    for (const partition of [null, 'join', 'memberships', 'join-and-memberships', 'club']) {
      lookupClients.set(partition, makeClient({ attempt: 'service', partition }));
    }
    const pdsOAuthClient = scopedPdsSessions({
      clientFor: partition => lookupClients.get(partition), jwks: lookupClients.get(null).jwks,
    });
    const bridge = mcpIssuerBridge({
      callbackUrl, audiences: config.audiences, pending: store('mcp-pds-consent'),
      completed: store('mcp-pds-completed'), clientFor, interactionPath,
    });
    const provider = new Provider(issuer.origin, {
      ...refreshConfiguration(),
      adapter: refreshAdapter(grants.Adapter), jwks: config.issuerJwks, cookies: { keys: config.cookieKeys },
      clients: [...config.clients, { ...config.introspection, grant_types: [], response_types: [], redirect_uris: [] }],
      pkce: { required: () => true },
      interactions: { url: (_ctx, interaction) => interactionPath(interaction.uid) },
      features: {
        devInteractions: { enabled: false },
        introspection: { enabled: true, allowedPolicy: (_ctx, client) => client.clientId === config.introspection.client_id },
        revocation: { enabled: true },
        ...(registration && { registration: { enabled: true, initialAccessToken: false, issueRegistrationAccessToken: false } }),
        resourceIndicators: { enabled: true, defaultResource: () => resource.href,
          getResourceServerInfo: (_ctx, indicator) => {
            if (indicator !== resource.href) throw new Error('Unknown resource');
            return { audience: indicator, scope: [mcpScope, joinScope, membershipScope, ...(mcpClub ? [clubAgendaScope] : []),
              ...(mcpDiscussion ? [discussionReadScope] : []), ...(mcpDiscussionWrite ? [discussionWriteScope] : []),
              ...(mcpSuggestions ? [suggestionsReadScope, suggestionsWriteScope] : []), ...(itemPilot ? [rehearsalItemScope] : [])].join(' '), accessTokenFormat: 'opaque' };
          } },
      },
      findAccount: async (_ctx, id) => groupDid.test(id) ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,
      extraTokenClaims: (_ctx, token) => token.accountId ? { subject_type: 'person' } : {},
    });
    provider.proxy = config.trustProxy === true;
    provider.use(refreshAuthorization(provider));
    provider.use(refreshRecovery(provider));
    async function resolveAccountId(input) {
      const value = input?.trim();
      if (!value || value.length > 512) return;
      if (groupDid.test(value)) return value;
      const handle = value.replace(/^@/, '').toLowerCase();
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(handle)) return;
      const { did } = await lookupClients.get(null).identityResolver.resolve(handle, { signal: AbortSignal.timeout(8000) });
      return did;
    }
    // The identity resolver checks both directions: the handle resolves to
    // the DID and that DID document lists the handle.
    async function resolveGroupHandle(handle) {
      const identity = await lookupClients.get(null).identityResolver.resolve(handle, { signal: AbortSignal.timeout(5000) });
      if (identity?.handle !== handle || !groupDid.test(identity.did ?? '')) throw new RequestError(409, 'Group handle mismatch');
      return identity.did;
    }
    if (mcpClub) {
      const schedule = config.clubSpace.setupScheduleSpace === true;
      const { group } = config.clubSpace;
      mcpFetch = createSafeFetch({ allowImplicitRedirect: true });
      const reader = clubSpaceReader({ group, host: mcpClub, schedule, readAgenda: true, fetch: mcpFetch,
        credential: pdsServiceAuth({ oauthClient: pdsOAuthClient, audiences: config.audiences, readMembers: true, readClubSpace: true }) });
      const readBook = async ({ uri }) => {
        const { repo } = bookReference(uri);
        const library = await browserBookHive(repo, { fetch: mcpFetch,
          resolveIdentity: did => lookupClients.get(null).identityResolver.resolve(did, { signal: AbortSignal.timeout(5000) }) });
        return library.book(uri);
      };
      clubAgenda = ({ actor, group: target }) => {
        if (target !== group) throw new RequestError(404, 'Group unavailable');
        return spaceClubAgenda({ actor, ...reader, schedule, readBook })(target);
      };
      const memberReader = (mcpDiscussion || mcpSuggestions) && clubSpaceReader({ group, host: mcpClub, discussion: true, fetch: mcpFetch,
        credential: pdsServiceAuth({ oauthClient: pdsOAuthClient, audiences: config.audiences, readMembers: true, readClubSpace: true }) });
      if (mcpSuggestions) {
        clubSuggestions = async ({ actor }) => spaceClubSuggestions({ actor, group, ...memberReader, catalogBook,
          session: await lookupClients.get('club').restore(actor).catch(() => undefined) });
      }
      if (mcpDiscussion) {
        const discussionReader = clubSpaceReader({ group, host: mcpClub, discussion: true, fetch: mcpFetch,
          credential: pdsServiceAuth({ oauthClient: pdsOAuthClient, audiences: config.audiences, readMembers: true, readClubSpace: true }) });
        // Per call: the thread rechecks live membership, and writes recheck the
        // member's own PDS grant and the discussion Space policy.
        clubDiscussion = ({ actor }) => {
          const readAgenda = target => clubAgenda({ actor, group: target });
          const thread = (target, section) => {
            if (target !== group) throw new RequestError(404, 'Group unavailable');
            return spaceClubDiscussion({ actor, readAgenda, ...discussionReader, discussion: true })(target, section);
          };
          if (!mcpDiscussionWrite) return { thread };
          const writer = async () => spaceClubDiscussionWriter({ actor, session: await lookupClients.get('club').restore(actor)
              .catch(() => { throw new RequestError(403, 'Member Space approval is required'); }),
            ...discussionReader, discussion: true, readThread: thread });
          return { thread,
            post: async (target, section, input) => (await writer()).post(target, section, input),
            finishSection: async (target, section) => (await writer()).finishSection(target, section) };
        };
      }
    }
    let browser;
    if (config.browserOrigin) {
      const browserUrl = new URL(config.browserOrigin);
      if (browserUrl.protocol !== 'https:' || browserUrl.origin !== config.browserOrigin || !config.browserPdsKeyset?.length) {
        throw new TypeError('Expected a pinned HTTPS browser origin and separate browser PDS keys');
      }
      const id = new URL('/browser/atproto/client.json', issuer).href;
      const readClubSpace = config.clubSpace?.rehearsal === true && config.clubSpace?.readLists === true;
      const browserJoin = config.groups?.browserJoin === true;
      const schedule = config.clubSpace?.setupScheduleSpace === true;
      const readClubAgenda = (schedule || config.clubSpace?.rehearsal !== true) && config.clubSpace?.readAgenda === true;
      // Schedule mode keeps the old read-only club Space, so discussion there needs the member-write discussion Space.
      const discussionSpace = config.clubSpace?.discussionSpace === true;
      const readClubDiscussion = readClubAgenda && (discussionSpace || !schedule) && config.clubSpace?.readDiscussion === true;
      const writeClubDiscussion = readClubDiscussion && config.clubSpace?.writeDiscussion === true;
      const discussionScopes = writeClubDiscussion ? [clubResponseCollection, clubProgressCollection]
        .map(collection => createDiscussionScope(config.clubSpace.group, collection, { discussion: discussionSpace })) : [];
      const browserSuggestions = discussionSpace && readClubAgenda && config.clubSpace?.suggestions === true;
      if (config.clubSpace?.suggestions === true && !browserSuggestions) throw new TypeError('Suggestions need the discussion Space and club reads');
      const suggestionScopes = browserSuggestions ? ['create', 'delete'].map(action => suggestionScope(config.clubSpace.group, action)) : [];
      const browserClientMetadata = { ...clientMetadata, client_id: id, client_name: 'Collective Social',
        redirect_uris: [new URL('/browser/callback', browserUrl).href],
        // No space: scopes here. Each club's write grant is asked for on the first write,
        // through the separate per-group client below.
        scope: browserPdsScopes(config.audiences, { readClubSpace: readClubSpace || readClubAgenda, joinAccess: browserJoin }),
        jwks_uri: new URL('/browser/atproto/jwks.json', issuer).href };
      const browserKeys = await Promise.all(config.browserPdsKeyset.map(key => JoseKey.fromJWK(key)));
      if (browserKeys.some(key => keyset.some(mcpKey => mcpKey.kid === key.kid))) {
        throw new TypeError('Use separate browser and MCP signing keys');
      }
      const browserStore = (kind, partition) => oauthStore({ storage: state, secret, clientId: id, kind, partition });
      const safeFetch = createSafeFetch({ allowImplicitRedirect: true });
      const grainOrigins = [...Object.values(config.groups?.listings ?? {}), ...(config.groups?.hosts ?? [])].map(host => host.origin);
      browserFetch = Object.assign(timedFetch(safeFetch, { grainOrigins }), { [Symbol.asyncDispose]: () => safeFetch[Symbol.asyncDispose]?.() });
      const sdkSessions = browserStore('browser-pds-session');
      const browserClientFor = ({ actor, attempt }) => new NodeOAuthClient({
        clientMetadata: browserClientMetadata, keyset: browserKeys, requestLock, fetch: browserFetch,
        sessionStore: actor ? subjectSessionStore(sdkSessions, actor) : sdkSessions,
        stateStore: browserStore('browser-pds-state', attempt),
      });
      const browserClient = browserClientFor({ attempt: 'service' });
      const listings = Object.entries(config.groups?.listings ?? {});
      const hosts = [...new Map([...listings.map(([, host]) => host), ...(config.groups?.hosts ?? [])]
        .map(host => [host.audience, host])).values()];
      const browserDirectory = groupDirectory({
        listings: new Map(listings), hosts, knownClubs: knownClubCounts([config.clubSpace]), readPublicMeta: publicGroupMeta({ fetch: browserFetch }),
        fetch: browserFetch, credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences }),
      });
      const joinPermissions = groupPdsScopes(config.audiences).split(' ');
      const directory = {
        discover: ({ query, cursor, clubs }) => browserDirectory.discoverGroups({ query, cursor, clubs }),
        suggest: async query => browserDirectory.suggestGroups(query),
        ...(browserJoin && {
          async canJoin(actor) {
            try {
              const session = await browserClient.restore(actor);
              const info = await session.getTokenInfo();
              return session.did === actor && info.sub === actor
                && joinPermissions.every(value => scopeList(info.scope).includes(value));
            } catch { return false; }
          },
          join: (actor, group, policy) => browserDirectory.joinGroup({ actor, subjectType: 'person', scopes: [joinScope] }, group, true, policy),
        }),
      };
      const agendaReader = readClubAgenda && clubSpaceReader({
        group: config.clubSpace.group, host: config.groups.listings[config.clubSpace.group], schedule, readAgenda: true, readDiscussion: readClubDiscussion,
        credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true, readClubSpace: true }),
        fetch: browserFetch,
      });
      const discussionReader = (readClubDiscussion || browserSuggestions) && discussionSpace ? clubSpaceReader({
        group: config.clubSpace.group, host: config.groups.listings[config.clubSpace.group], discussion: true,
        credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true, readClubSpace: true }),
        fetch: browserFetch,
      }) : agendaReader;
      // Agendas are cached per group only after each member's live membership check.
      const agendaCache = new Map();
      const read = browserReading({ hosts, preferredGroups: listings.map(([did]) => did), knownClubs: knownClubCounts([config.clubSpace]),
        credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true }),
        resolveIdentity: did => browserClient.identityResolver.resolve(did, { signal: AbortSignal.timeout(5000) }),
        fetch: browserFetch,
        sectionProgress: readClubDiscussion ? context => context.group === config.clubSpace.group
          ? clubSectionProgress(context, { ...discussionReader, discussion: discussionSpace }) : undefined : undefined,
        agenda: agendaReader ? ({ actor, group, readBook }) => group === config.clubSpace.group
          ? spaceClubAgenda({ actor, readBook, ...agendaReader, schedule, cache: agendaCache })(group) : { list: [] } : undefined });
      const forgetShelves = read.forget;
      read.forget = () => { forgetShelves(); agendaCache.clear(); };
      let club;
      if (config.clubSpace) {
        const { group, rehearsal = false, setupScheduleSpace = false } = config.clubSpace;
        const hostOrigin = config.groups?.listings?.[group]?.origin;
        const host = URL.parse(hostOrigin);
        if (typeof rehearsal !== 'boolean' || typeof setupScheduleSpace !== 'boolean' || !groupDid.test(group ?? '') || host?.protocol !== 'https:' || host.origin !== hostOrigin) {
          throw new TypeError('Expected a pinned Group Host for the club group');
        }
        // Stewards are the group's current admins on its Group Host, read live with the member's own grant.
        const stewardReader = clubSpaceReader({ host: config.groups.listings[group], group,
          credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true }), fetch: browserFetch });
        // Display only (which steward controls to show). Every write, provision and meeting
        // approval uses the live isSteward check below.
        const advisoryReader = clubSpaceReader({ host: config.groups.listings[group], group, membershipTtl: 30_000,
          credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true }), fetch: browserFetch });
        const showStewardTools = stewardCheck ?? (async actor => {
          if (!groupDid.test(actor ?? '')) return false;
          const member = await advisoryReader.membership({ actor, group }).catch(() => undefined);
          return member?.did === actor && member.roles.includes('admin');
        });
        const isSteward = stewardCheck ?? (async actor => {
          if (!groupDid.test(actor ?? '')) return false;
          const member = await stewardReader.membership({ actor, group }).catch(() => undefined);
          return member?.did === actor && member.roles.includes('admin');
        });
        const canProvision = actor => isSteward(actor);
        const clubId = new URL('/browser/club-space/client.json', issuer).href;
        const clubMetadata = {
          ...browserClientMetadata, client_id: clubId, client_name: 'Collective Social Space Setup',
          redirect_uris: [new URL('/browser/club-space/callback', browserUrl).href],
          scope: 'atproto ' + clubSpaceTarget(group, { rehearsal, schedule }).scope,
        };
        const clubStore = (kind, partition) => oauthStore({ storage: state, secret, clientId: clubId, kind, partition });
        const makeClubClient = (metadata, store) => attempt => {
          let approver;
          let callbackState;
          const oauthStates = store('club-oauth-state', attempt);
          const oauth = new NodeOAuthClient({
            clientMetadata: metadata, keyset: browserKeys, requestLock,
            stateStore: {
              ...oauthStates,
              set(id, value) {
                callbackState = id;
                return oauthStates.set(id, value);
              },
            },
            sessionStore: subjectSessionStore(store('club-oauth-session', attempt), group),
            async fetch(input, init) {
              const target = new URL(input instanceof Request ? input.url : input);
              const response = await browserFetch(input, init);
              if (target.href === hostOrigin + '/oauth/token' && response.ok) {
                const payload = await response.clone().json();
                if (payload.sub === group && groupDid.test(payload.member ?? '')) approver = payload.member;
              }
              return response;
            },
          });
          return {
            async authorize(...args) {
              const url = await oauth.authorize(...args);
              return { url, callbackState };
            },
            async callback(...args) {
              const result = await oauth.callback(...args);
              return { ...result, approver };
            },
          };
        };
        club = { group, isSteward, showStewardTools, rehearsal, schedule, setupReceipts: clubStore('club-setup-receipt'), metadata: clubMetadata, ...clubSpaceConsent({
          origin: browserUrl.origin, hostOrigin, group, rehearsal, schedule, attempts: clubStore('club-consent'), clientFor: makeClubClient(clubMetadata, clubStore),
          canProvision,
        }) };
        if (config.clubSpace.discussionSpace === true) {
          const callbackPath = '/browser/club-space/discussion/callback';
          const clientId = new URL('/browser/club-space/discussion/client.json', issuer).href;
          const metadata = { ...clubMetadata, client_id: clientId, client_name: 'Collective Social Discussion Setup',
            redirect_uris: [new URL(callbackPath, browserUrl).href],
            scope: 'atproto ' + clubSpaceTarget(group, { discussion: true }).scope };
          const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
          // A missing Space reads as 404. Other failures leave the status unknown.
          club.discussionExists = discussionReader && discussionReader !== agendaReader ? actor => discussionReader.records({
            actor, group, space: clubSpaceTarget(group, { discussion: true }).space, collection: clubResponseCollection,
          }).then(() => true, error => error?.status === 404 ? false : undefined) : undefined;
          club.discussion = { metadata, ...clubSpaceConsent({ origin: browserUrl.origin, hostOrigin, group, callbackPath,
            scope: metadata.scope, attempts: store('club-consent'), clientFor: makeClubClient(metadata, store),
            canProvision,
            afterApproval: ({ session }) => provisionClubSpace({ group, session, discussion: true }) }) };
        }
        if (readClubAgenda && config.clubSpace.scheduleFirstMeeting === true) {
          const callbackPath = '/browser/club-space/meeting/callback';
          const clientId = new URL('/browser/club-space/meeting/client.json', issuer).href;
          const scope = ['atproto', ...firstMeetingScope(group, { schedule })].join(' ');
          const metadata = { ...clubMetadata, client_id: clientId, client_name: 'Collective Social Meeting Organizer',
            redirect_uris: [new URL(callbackPath, browserUrl).href], scope };
          const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
          const readBook = async uri => {
            const { repo } = bookReference(uri);
            const library = await browserBookHive(repo, { fetch: browserFetch,
              resolveIdentity: did => browserClient.identityResolver.resolve(did, { signal: AbortSignal.timeout(5000) }) });
            return library.book(uri);
          };
          const readAgenda = actor => spaceClubAgenda({ actor, ...agendaReader, schedule, readBook: ({ uri }) => readBook(uri) });
          const consent = clubSpaceConsent({ origin: browserUrl.origin, hostOrigin, group, callbackPath,
            scope: intent => intent.plan ? ['atproto', firstMeetingScope(group, { schedule })[0]].join(' ') : scope,
            attempts: store('club-consent'), clientFor: makeClubClient(metadata, store), canProvision,
            afterApproval: ({ intent, ...approval }) => {
              const services = { ...approval, group, membership: agendaReader.membership, readAgenda: readAgenda(approval.actor) };
              return intent.plan ? createReadingPlan({ ...services, plan: intent.plan })
                : createFirstMeeting({ ...services, origin: hostOrigin, ...intent, schedule });
            },
          });
          club.meeting = { metadata, complete: consent.complete, async begin(actor, target, fields) {
            if (target !== group || !await isSteward(actor)) throw new RequestError(403, 'Meeting setup requires a group admin');
            const current = await readAgenda(actor)(group);
            if (fields.action === 'plan') {
              if (!schedule || current.club) throw new RequestError(409, 'The club already has a book');
              return consent.begin(actor, target, { plan: await proposeReadingPlan({ ...fields, sectionRows: fields.sectionRows ? JSON.parse(fields.sectionRows) : undefined }, readBook) });
            }
            if (schedule && !current.club) throw new RequestError(409, 'Choose the club book before scheduling');
            const section = current.readingPlan?.sections.find(item => item.id === fields.section);
            if (current.readingPlan && !section) throw new RequestError(400, 'Choose a section from the reading plan');
            const { startPage, endPage, locationKind, meetingUrl, place, ...input } = fields;
            const location = meetingLocation.safeParse(formLocation({ locationKind, meetingUrl, place }));
            if (!location.success) throw Object.assign(new RequestError(400, 'Choose a meetup location'), { reason: 'location' });
            input.location = location.data;
            const proposal = await firstMeetingProposal({ readBook, input: { ...input,
              startsAt: input.localStart ? meetingStart(input.localStart, input.timeZone) : input.startsAt,
              book: current.club?.bookUri ?? input.book, sectionName: section?.name ?? input.sectionName,
              startPage: section ? section.startPage : startPage ? Number(startPage) : undefined,
              endPage: section ? section.endPage : endPage ? Number(endPage) : undefined },
            });
            if (section) proposal.agenda.section = section;
            if (current.club && (current.club.bookUri !== proposal.agenda.book.uri
              || current.list[0].cid !== proposal.agenda.book.cid)) {
              throw new RequestError(409, 'Meeting must use the current club edition');
            }
            return consent.begin(actor, target, { proposal, append: !!current.club?.meeting });
          } };
        }
        // Per-group member write grant: its own OAuth client and session store, keyed by
        // group and actor, so the base browser session is never replaced. Sessions from
        // before this change that still carry the old static scopes keep writing.
        const memberSpaceScopes = [...discussionScopes, ...suggestionScopes];
        if (memberSpaceScopes.length) {
          const callbackPath = '/browser/space-consent/callback';
          const memberId = new URL('/browser/space-consent/client.json', issuer).href;
          const memberMetadata = { ...browserClientMetadata, client_id: memberId, client_name: 'Collective Social Club Writes',
            redirect_uris: [new URL(callbackPath, browserUrl).href], scope: ['atproto', ...memberSpaceScopes].join(' ') };
          const memberStore = (kind, partition) => oauthStore({ storage: state, secret, clientId: memberId, kind, partition });
          const memberSessions = memberStore('browser-pds-session', group);
          const memberClientFor = ({ actor, attempt }) => new NodeOAuthClient({
            clientMetadata: memberMetadata, keyset: browserKeys, requestLock, fetch: browserFetch,
            sessionStore: subjectSessionStore(memberSessions, actor), stateStore: memberStore('browser-pds-state', attempt),
          });
          const needs = {
            response: { scope: discussionScopes[0], collection: clubResponseCollection },
            progress: { scope: discussionScopes[1], collection: clubProgressCollection },
            suggest: { scope: suggestionScopes[0], collection: clubSuggestionCollection },
            withdraw: { scope: suggestionScopes[1], collection: clubSuggestionCollection },
          };
          const spaceSession = async (actor, scope) => {
            if (!scope || !groupDid.test(actor ?? '')) return;
            for (const client of [browserClient, memberClientFor({ actor, attempt: 'service' })]) {
              try {
                const session = await client.restore(actor);
                const token = await session.getTokenInfo();
                if (session.did === actor && token.sub === actor && scopeList(token.scope).includes(scope)) return session;
              } catch {
                // No usable grant from this client.
              }
            }
          };
          club.spaceWrite = { group, metadata: memberMetadata, scope: memberMetadata.scope,
            redirectUri: memberMetadata.redirect_uris[0], clientFor: memberClientFor,
            // Live membership and the Space policy; no write token needed.
            canAsk: async (actor, target, need) => target === group && !!needs[need]?.scope && await discussionReader.canWriteSpace({
              actor, group, space: clubSpaceTarget(group, { discussion: discussionSpace }).space, collection: needs[need].collection,
            }).catch(() => false),
            has: async (actor, target, need) => target === group && !!await spaceSession(actor, needs[need]?.scope),
            session: (actor, need) => spaceSession(actor, needs[need]?.scope),
          };
        }
        if (browserSuggestions) {
          club.suggestions = async (actor, action) => spaceClubSuggestions({ actor, group, ...discussionReader, catalogBook,
            session: action ? await club.spaceWrite.session(actor, action) : undefined });
        }
        if (readClubDiscussion) {
          club.readThread = (actor, group, section, agenda, options = {}) =>
            spaceClubDiscussion({ actor, readAgenda: async () => agenda, ...discussionReader, discussion: discussionSpace })(group, section, {
              ...options, diagnose: discussionDiagnosticsActive(config.clubSpace?.discussionDiagnostics, { actor, group, section }) });
          if (writeClubDiscussion) {
            club.writeThread = async ({ actor, group, section, agenda, input, finish }) => {
              const session = await club.spaceWrite.session(actor, finish ? 'progress' : 'response');
              if (!session) throw new RequestError(403, 'Member Space approval is required');
              const writer = spaceClubDiscussionWriter({ actor, session,
                ...discussionReader, discussion: discussionSpace, readThread: (target, part) => club.readThread(actor, target, part, agenda) });
              return finish ? writer.finishSection(group, section) : writer.post(group, section, input);
            };
          }
        }
        if (readClubSpace) {
          const reader = clubSpaceReader({ host: config.groups.listings[group], group, rehearsal: true,
            credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true, readClubSpace }),
            fetch: browserFetch });
          club.readLists = (actor, target) => spaceGroupLists({ actor, rehearsal: true, ...reader }).groupLists(target);
          if (config.clubSpace.editRehearsalList === true) {
            const callbackPath = '/browser/club-space/edit/callback';
            const clientId = new URL('/browser/club-space/edit/client.json', issuer).href;
            const [renameScope, addScope] = rehearsalListEditScopes(group);
            const canRename = config.clubSpace.renameRehearsalList === true;
            const scopes = canRename ? [renameScope, addScope] : [addScope];
            const metadata = { ...clubMetadata, client_id: clientId, client_name: 'Collective Social Rehearsal List Editor',
              redirect_uris: [new URL(callbackPath, browserUrl).href], scope: ['atproto', ...scopes].join(' ') };
            const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
            const resolveSource = async ({ uri }) => {
              const { repo } = bookReference(uri);
              const library = await browserBookHive(repo, { fetch: browserFetch,
                resolveIdentity: did => browserClient.identityResolver.resolve(did, { signal: AbortSignal.timeout(5000) }) });
              const record = await library.book(uri);
              return { title: record.value.title, cid: record.cid };
            };
            club.edit = { metadata, canRename, ...clubSpaceConsent({
              origin: browserUrl.origin, hostOrigin, group, callbackPath, attempts: store('club-consent'),
              scope: intent => 'atproto ' + (intent.action === 'rename' && canRename ? renameScope : addScope),
              clientFor: makeClubClient(metadata, store), canProvision,
              afterApproval: ({ intent, ...approval }) => editRehearsalList({
                group, steward: approval.actor, origin: hostOrigin, ...approval, ...reader, resolveSource,
              }, intent),
            }) };
          }
          if (itemPilot) {
            itemLease = rehearsalItemLease();
            const clientId = new URL('/browser/club-space/item/client.json', issuer).href;
            const callbackPath = '/browser/club-space/item/callback';
            const scope = 'atproto ' + rehearsalWriteScopes(group)[1];
            const metadata = { ...clubMetadata, client_id: clientId, client_name: 'Collective Social Rehearsal Item',
              redirect_uris: [new URL(callbackPath, browserUrl).href], scope };
            const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
            club.item = { metadata, ...clubSpaceConsent({
              origin: browserUrl.origin, hostOrigin, group, callbackPath, scope, attempts: store('club-consent'),
              clientFor: makeClubClient(metadata, store), canProvision, retainSession: true,
              afterApproval: grant => itemLease.install(grant),
            }) };
            rehearsalLists = async ({ actor }) => {
              if (!await isSteward(actor)) return;
              const grant = itemLease.get(actor);
              const createEntry = grant && (entry => {
                if (itemLease.get(actor) !== grant) throw new RequestError(403, 'Rehearsal item grant expired');
                return stewardRehearsal({ group, steward: actor, origin: hostOrigin, ...grant,
                  membership: reader.membership }).createEntry(entry);
              });
              const service = spaceGroupLists({ actor, rehearsal: true, ...reader, createEntry });
              if (!service.addGroupListItem) return service;
              return { ...service, addGroupListItem(target, list, source, retryId) {
                if (target !== group || list !== rehearsalList || retryId !== 'collective-rehearsal-1'
                  || source?.kind !== 'link' || source.url !== 'https://example.org/' || source.title !== 'Collective rehearsal item') {
                  throw new RequestError(403, 'Only the designated rehearsal item is authorized');
                }
                return service.addGroupListItem(target, list, source, retryId);
              } };
            };
          }
        }
        if (rehearsal) {
          const clientId = new URL('/browser/club-space/write/client.json', issuer).href;
          const callbackPath = '/browser/club-space/write/callback';
          const scope = 'atproto ' + rehearsalWriteScopes(group)[0];
          const metadata = { ...clubMetadata, client_id: clientId, client_name: 'Collective Social Rehearsal Writer',
            redirect_uris: [new URL(callbackPath, browserUrl).href], scope };
          const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
          const { membership } = clubSpaceReader({ host: config.groups.listings[group], group,
            credential: pdsServiceAuth({ oauthClient: browserClient, audiences: config.audiences, readMembers: true }),
            fetch: browserFetch });
          club.write = { metadata, ...clubSpaceConsent({
            origin: browserUrl.origin, hostOrigin, group, callbackPath, scope, attempts: store('club-consent'),
            clientFor: makeClubClient(metadata, store), canProvision,
            afterApproval: ({ session, approver, actor }) => stewardRehearsal({
              group, steward: actor, origin: hostOrigin, session, approver, membership,
            }).seedList(actor),
          }) };
        }
      }
      browser = { origin: browserUrl.origin, club, metadata: browserClientMetadata, jwks: browserClient.jwks,
        handle: timedReads(browserSessions({ origin: browserUrl.origin, attempts: browserStore('browser-attempt'),
          sessions: browserStore('browser-session'), resolveAccountId, clientFor: browserClientFor, client: browserClient,
          scope: browserClientMetadata.scope, read, club, directory, shelf: { catalogBook } })) };
    }
    return { provider, bridge, browser, rehearsalLists, pdsOAuthClient, clientId, clientMetadata, issuer, resource, resolveAccountId, resolveGroupHandle,
      clubAgenda, clubDiscussion, clubSuggestions,
      club: mcpClub && { audience: mcpClub.audience, spaceWrites: mcpDiscussionWrites, suggestionWrites: mcpSuggestionWrites },
      registration: registration && { policy: config.registration.policy ?? 'open',
        httpsHosts: config.registration.httpsHosts ?? defaultRegistrationHosts, reservedHosts: [issuer.hostname],
        // Behind the ingress Worker every socket is the Worker, so trust only the
        // header it sets; without one, all requests share the issuer-wide limit.
        address: req => config.trustProxy === true ? req.headers[clientAddressHeader] : req.socket?.remoteAddress,
        allow: registrationLimiter({ perAddress: config.registration.perAddress ?? 10, total: config.registration.perHour ?? 200 }),
        reserve: registrationCapacity({ count: () => grants.count('Client'), max: config.registration.maxClients ?? 5000 }),
        staticClients: new Set(config.clients.map(client => client.client_id)) },
      prune: grants.prune, async close() {
        await itemLease?.revoke().catch(() => {}); state.close(); grants.close(); await browserFetch?.[Symbol.asyncDispose](); await mcpFetch?.[Symbol.asyncDispose]();
      } };
  } catch (error) {
    state.close();
    grants?.close();
    await browserFetch?.[Symbol.asyncDispose]();
    await mcpFetch?.[Symbol.asyncDispose]();
    throw error;
  }
}
