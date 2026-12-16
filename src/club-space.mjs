import { groupDid } from './group-directory.mjs';
import { scopeList } from './scope-list.mjs';
import { RequestError } from './state.mjs';

const spaceType = 'app.collectivesocial.group.space';
const defaultKey = 'book-club';
export const rehearsalSpaceKey = 'book-club-rehearsal';
const scheduleSpaceKey = 'book-club-schedule';
export const discussionSpaceKey = 'book-club-discussion';
const policyType = 'org.atgrp.policy';
const roles = ['admin', 'member'];

export function clubSpaceTarget(group, { rehearsal = false, schedule = false, discussion = false } = {}) {
  const skey = discussion ? discussionSpaceKey : schedule ? scheduleSpaceKey : rehearsal ? rehearsalSpaceKey : defaultKey;
  if (typeof group !== 'string' || !groupDid.test(group)) throw new RequestError(400, 'Expected a group DID');
  const params = new URLSearchParams({ authority: group, skey, action: 'read_self', manage: 'create' });
  return { spaceType, skey, space: `at:space/${group}/${spaceType}/${skey}`, scope: `space:${spaceType}?${params}` };
}

export function rehearsalWriteScopes(group) {
  const { skey } = clubSpaceTarget(group, { rehearsal: true });
  return ['app.collectivesocial.group.list', 'app.collectivesocial.group.listitem'].map(collection =>
    `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection, action: 'create' })}`);
}

// write puts members in the Space's writer set so their own records sync to
// readers. permissions are for acting as the group (org.atgrp.policy#grant).
function privatePolicy(result, space, permissions, write = false) {
  const policy = result?.policy;
  return result?.space === space && policy?.$type === policyType
    && policy.publicRead === false && policy.unlisted === true
    && Array.isArray(policy.grants) && policy.grants.length === roles.length
    && roles.every(role => policy.grants.some(grant => grant?.role === role && grant.read === true
      && (write ? grant.write === true : grant.write === undefined || grant.write === false)
      && Array.isArray(grant.permissions ?? [])
      && [...(grant.permissions ?? [])].sort().join(' ') === (role === 'admin' ? [...permissions].sort().join(' ') : '')));
}

// session is an isolated host OAuth session obtained for a steward's explicit group consent.
export async function provisionClubSpace({ group, session, rehearsal = false, schedule = false, discussion = false }) {
  const { space, scope, skey } = clubSpaceTarget(group, { rehearsal, schedule, discussion });
  const permissions = discussion ? [] : schedule
    ? ['app.collectivesocial.group.agenda', 'community.lexicon.calendar.event'].map(collection =>
      `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection, action: 'create' })}`)
    : rehearsal ? rehearsalWriteScopes(group) : [];
  const token = await session.getTokenInfo();
  const [name, query] = scope.split('?');
  const expected = new URLSearchParams(query);
  const approved = scopeList(token.scope).some(value => {
    const [resource, parameters] = value.split('?');
    const fields = new URLSearchParams(parameters);
    return resource === name && fields.size === expected.size
      && [...expected].every(([key, entry]) => fields.get(key) === entry);
  });
  if (session.did !== group || token.sub !== group || !approved) {
    throw new RequestError(403, 'Group Space approval is missing');
  }

  async function call(method, endpoint, parameters, value) {
    const response = await session.fetchHandler('/xrpc/com.atproto.space.' + endpoint + parameters, {
      method, redirect: 'error', signal: AbortSignal.timeout(8000),
      ...(value && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) }),
    });
    const data = await response.json().catch(() => null);
    return { ok: response.ok, status: response.status, data };
  }
  async function read() {
    const query = '?' + new URLSearchParams({ space });
    const result = await call('GET', 'getSpace', query);
    if (result.ok) {
      if (!privatePolicy(result.data, space, permissions, discussion)) throw new RequestError(409, 'Existing Space policy needs review');
      return true;
    }
    if (result.status === 400 && result.data?.error === 'SpaceNotFound') return false;
    throw new RequestError(result.status === 401 || result.status === 403 ? 403 : 502, 'Could not verify group Space');
  }

  if (await read()) return { space, status: 'ready' };
  let created;
  try {
    created = await call('POST', 'createSpace', '', { spaceType, skey, policy: {
      $type: policyType, publicRead: false, unlisted: true, grants: roles.map(role => ({ role, read: true, ...(discussion && { write: true }),
        ...(role === 'admin' && permissions.length > 0 && { permissions }) })),
    } });
  } catch {
    // The host may have persisted the Space before the connection dropped.
    if (await read()) return { space, status: 'ready' };
    throw new RequestError(502, 'Space creation result unavailable');
  }
  if (!created.ok && created.data?.error !== 'SpaceAlreadyExists') {
    throw new RequestError(created.status === 401 || created.status === 403 ? 403 : 502, 'Could not create group Space');
  }
  if (created.ok && created.data?.space !== space) throw new RequestError(502, 'Group Host returned an unexpected Space');
  if (!await read()) throw new RequestError(502, 'The new Space could not be verified');
  return { space, status: 'ready' };
}
