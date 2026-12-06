import { JoseKey, NodeOAuthClient } from '@atproto/oauth-client-node';
import { Provider } from 'oidc-provider';
import { scopedPdsSessions, sessionPartition } from './issuer-pds-sessions.mjs';
import { openIssuerStorage } from './issuer-storage.mjs';
import { openIssuerGrants } from './issuer-grants.mjs';
import { groupDid, membershipScope } from './group-directory.mjs';
import { mcpIssuerBridge } from './mcp-issuer-bridge.mjs';
import { oauthStore, subjectSessionStore } from './oauth-store.mjs';
import { groupPdsScopes } from './pds-service-auth.mjs';

export const mcpScope = 'collective:mcp';
export const joinScope = 'collective:groups:join';

export async function createPilotIssuer(config) {
  const issuer = new URL(config.issuer);
  const resource = new URL(config.resource);
  if (issuer.protocol !== 'https:' || issuer.href !== issuer.origin + '/'
    || resource.protocol !== 'https:' || resource.pathname !== '/mcp' || resource.search || resource.hash) {
    throw new TypeError('Expected HTTPS issuer origin and MCP resource');
  }
  if (!config.clients?.length || !config.cookieKeys?.length || !config.issuerJwks?.keys?.length
    || !config.pdsKeyset?.length || !config.introspection?.client_id || !config.introspection?.client_secret
    || !config.audiences?.length) throw new TypeError('Incomplete pilot issuer configuration');
  const callbackUrl = new URL('/atproto/callback', issuer).href;
  const clientId = new URL('/atproto/client.json', issuer).href;
  const interactionPath = (id) => '/interaction/' + id;
  const secret = Buffer.from(config.storageKey, 'base64');
  const state = openIssuerStorage(config.filename);
  let grants;
  try {
    grants = openIssuerGrants({ filename: config.filename, secret, issuer: issuer.origin });
    const store = (kind, partition) => oauthStore({ storage: state, secret, clientId, kind, partition });
    const clientMetadata = {
      client_id: clientId, application_type: 'web', client_name: 'Collective Social MCP',
      redirect_uris: [callbackUrl], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'private_key_jwt',
      token_endpoint_auth_signing_alg: 'ES256', dpop_bound_access_tokens: true,
      scope: groupPdsScopes(config.audiences, { memberships: true }), jwks_uri: new URL('/atproto/jwks.json', issuer).href,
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
    for (const partition of [null, 'join', 'memberships', 'join-and-memberships']) {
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
      adapter: grants.Adapter, jwks: config.issuerJwks, cookies: { keys: config.cookieKeys },
      clients: [...config.clients, { ...config.introspection, grant_types: [], response_types: [], redirect_uris: [] }],
      pkce: { required: () => true },
      interactions: { url: (_ctx, interaction) => interactionPath(interaction.uid) },
      features: {
        devInteractions: { enabled: false },
        introspection: { enabled: true, allowedPolicy: (_ctx, client) => client.clientId === config.introspection.client_id },
        revocation: { enabled: true },
        resourceIndicators: { enabled: true, defaultResource: () => resource.href,
          getResourceServerInfo: (_ctx, indicator) => {
            if (indicator !== resource.href) throw new Error('Unknown resource');
            return { audience: indicator, scope: `${mcpScope} ${joinScope} ${membershipScope}`, accessTokenFormat: 'opaque' };
          } },
      },
      findAccount: async (_ctx, id) => groupDid.test(id) ? { accountId: id, claims: async () => ({ sub: id }) } : undefined,
      extraTokenClaims: (_ctx, token) => token.accountId ? { subject_type: 'person' } : {},
    });
    provider.proxy = config.trustProxy === true;
    async function resolveAccountId(input) {
      const value = input?.trim();
      if (!value || value.length > 512) return;
      if (groupDid.test(value)) return value;
      const handle = value.replace(/^@/, '').toLowerCase();
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*$/.test(handle)) return;
      const { did } = await lookupClients.get(null).identityResolver.resolve(handle, { signal: AbortSignal.timeout(8000) });
      return did;
    }
    return { provider, bridge, pdsOAuthClient, clientId, clientMetadata, issuer, resource, resolveAccountId,
      prune: grants.prune, close() { state.close(); grants.close(); } };
  } catch (error) {
    state.close();
    grants?.close();
    throw error;
  }
}
