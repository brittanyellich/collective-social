import { groupDid } from './group-directory.mjs';
import { scopeList } from './scope-list.mjs';
import { RequestError } from './state.mjs';

const join = 'org.atgrp.requestJoin';
const membershipsMethod = 'org.atgrp.internal.getActorGroups';
const members = 'org.atgrp.internal.listMembers';
const spaceRecords = 'org.atgrp.internal.listSpaceRecords';
const profile = 'org.atgrp.internal.getGroup';
const fragment = /^#[a-zA-Z0-9_-]+$/;

function validAudience(audience) {
  const index = audience.indexOf('#');
  return index > 0 && groupDid.test(audience.slice(0, index)) && fragment.test(audience.slice(index));
}

function permission(audience, method) {
  return `rpc:${method}?${new URLSearchParams({ aud: audience })}`;
}

export function hasGroupPermission(scopes, audience, method) {
  return scopes?.some((scope) => {
    const [name, query] = scope.split('?');
    const params = new URLSearchParams(query);
    return name === `rpc:${method}` && params.size === 1 && params.get('aud') === audience;
  }) ?? false;
}

export function groupPdsScopes(audiences, { directory = false, joinAccess = true, memberships = false, club = [], spaceWrites = [] } = {}) {
  const scopes = ['atproto'];
  for (const audience of new Set(audiences)) {
    if (!validAudience(audience)) throw new TypeError('Expected a Group Host DID and service fragment');
    if (directory || joinAccess) scopes.push(permission(audience, profile));
    if (!directory && joinAccess) scopes.push(permission(audience, join));
    if (!directory && memberships) scopes.push(permission(audience, membershipsMethod));
    if (!directory && club.includes(audience)) scopes.push(permission(audience, members), permission(audience, spaceRecords));
  }
  // Space record writes on the member's own PDS only ride along with a club read grant.
  if (!directory && club.length) scopes.push(...spaceWrites.filter(scope => /^space:[^ ]+&action=(?:create|delete)$/.test(scope)));
  return scopes.join(' ');
}

// Use a dedicated AT Protocol OAuth client for MCP PDS grants. The SDK owns
// DID resolution, DPoP, expiry and refresh. Only the resulting short-lived,
// method-specific service JWT goes to Group Host.
// Lets a signed-in reader add books to, and move books between, their own BookHive
// shelves. No delete. Browser sign-in only; MCP and club Space clients never ask for it.
export const bookShelfScope = 'repo:buzz.bookhive.book?action=create&action=update';

export function browserPdsScopes(audiences, { readClubSpace = false, joinAccess = false } = {}) {
  const scope = groupPdsScopes(audiences, { joinAccess, memberships: true });
  return [scope, bookShelfScope, ...[...new Set(audiences)].flatMap(audience => [
    permission(audience, members), ...(readClubSpace ? [permission(audience, spaceRecords)] : []),
  ])].join(' ');
}

const reuseMargin = 15_000;
export const maxServiceTokens = 1000;

// Drops expired reuse entries, then the oldest ones, so the cache stays under its cap.
// In-flight mints are kept: their callers are waiting on them.
function prune(tokens, now = Date.now()) {
  for (const [key, entry] of tokens) if (!entry.pending && entry.until <= now) tokens.delete(key);
  for (const [key, entry] of tokens) {
    if (tokens.size < maxServiceTokens) break;
    if (!entry.pending) tokens.delete(key);
  }
}

function tokenExpiry(token) {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    return Number.isSafeInteger(exp) ? exp : undefined;
  } catch {
    return undefined;
  }
}

// tokens (optional): a Map shared by credentials built per request, so per-request
// session lookups keep the 45 s service-token reuse. Keys always include the actor.
export function pdsServiceAuth({ oauthClient, directoryActor, audiences, readMembers = false, readClubSpace = false, tokens = new Map() }) {
  const allowed = new Set(audiences);
  groupPdsScopes(allowed);
  const methods = readMembers ? [membershipsMethod, members, ...(readClubSpace ? [spaceRecords] : [])] : [profile, join, membershipsMethod];
  // Service tokens are minted for 60 s and reused for 45 s, so one page doesn't
  // ask the PDS for a new token before every Group Host call.
  return async function credential({ actor, audience, method }) {
    if (!groupDid.test(actor) || !allowed.has(audience)
      || !methods.includes(method)
      || (actor === directoryActor && method !== profile)) {
      throw new RequestError(403, 'Group Host credential not allowed');
    }

    const session = oauthClient.restoreFor
      ? await oauthClient.restoreFor(actor, { audience, method })
      : await oauthClient.restore(actor);
    if (!session || session.did !== actor) throw new RequestError(403, 'Connect your AT Protocol account first');
    const info = await session.getTokenInfo();
    if (info.sub !== actor || !hasGroupPermission(scopeList(info.scope), audience, method)) {
      throw new RequestError(403, 'Group Host permission missing');
    }
    // Reuse only after the live session and scope checks above have passed.
    const cacheKey = `${actor} ${audience} ${method}`;
    const cached = tokens.get(cacheKey);
    if (cached && cached.until > Date.now()) return cached.token;
    // Concurrent reads by the same actor share one mint; each caller passed its own checks above.
    if (cached?.pending) return cached.pending;
    const pending = mint(session, cacheKey, audience, method);
    // Bounded admission: past the cap (all in flight), the mint still runs but isn't shared.
    prune(tokens);
    if (tokens.size >= maxServiceTokens) return pending;
    tokens.set(cacheKey, { pending, until: 0 });
    try {
      return await pending;
    } finally {
      if (tokens.get(cacheKey)?.pending === pending) tokens.delete(cacheKey);
    }
  };

  async function mint(session, cacheKey, audience, method) {
    const requestedExp = Math.floor(Date.now() / 1000) + 60;
    const params = new URLSearchParams({ aud: audience, lxm: method, exp: String(requestedExp) });
    const response = await session.fetchHandler(`/xrpc/com.atproto.server.getServiceAuth?${params}`, {
      method: 'GET', redirect: 'error',
    });
    if (!response.ok) throw new RequestError(response.status === 401 || response.status === 403 ? 403 : 502,
      'PDS service authorization unavailable');
    const { token } = await response.json();
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      throw new RequestError(502, 'PDS returned an invalid service credential');
    }
    if (tokens.get(cacheKey)?.pending) tokens.delete(cacheKey);
    prune(tokens);
    // Reuse ends 15 s before the earlier of the requested and the token's own expiry,
    // measured on the absolute clock, so a slow PDS response can't stretch it.
    const until = Math.min(requestedExp, tokenExpiry(token) ?? requestedExp) * 1000 - reuseMargin;
    if (until > Date.now() && tokens.size < maxServiceTokens) tokens.set(cacheKey, { token, until });
    return token;
  }
}
