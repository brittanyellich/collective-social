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
export function browserPdsScopes(audiences, { readClubSpace = false, joinAccess = false } = {}) {
  const scope = groupPdsScopes(audiences, { joinAccess, memberships: true });
  return [scope, ...[...new Set(audiences)].flatMap(audience => [
    permission(audience, members), ...(readClubSpace ? [permission(audience, spaceRecords)] : []),
  ])].join(' ');
}

export function pdsServiceAuth({ oauthClient, directoryActor, audiences, readMembers = false, readClubSpace = false }) {
  const allowed = new Set(audiences);
  groupPdsScopes(allowed);
  const methods = readMembers ? [membershipsMethod, members, ...(readClubSpace ? [spaceRecords] : [])] : [profile, join, membershipsMethod];
  // Service tokens are minted for 60 s and reused for 45 s, so one page doesn't
  // ask the PDS for a new token before every Group Host call.
  const tokens = new Map();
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

    const params = new URLSearchParams({ aud: audience, lxm: method, exp: String(Math.floor(Date.now() / 1000) + 60) });
    const response = await session.fetchHandler(`/xrpc/com.atproto.server.getServiceAuth?${params}`, {
      method: 'GET', redirect: 'error',
    });
    if (!response.ok) throw new RequestError(response.status === 401 || response.status === 403 ? 403 : 502,
      'PDS service authorization unavailable');
    const { token } = await response.json();
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
      throw new RequestError(502, 'PDS returned an invalid service credential');
    }
    if (tokens.size > 1000) tokens.clear();
    tokens.set(cacheKey, { token, until: Date.now() + 45_000 });
    return token;
  };
}
