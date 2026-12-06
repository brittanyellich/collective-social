import { RequestError } from './state.mjs';

const declaration = 'org.atgrp.declaration';
// The reference host beta projects org.atgrp.about/self and
// org.atgrp.config/self from the meta Space through this internal RPC.
// Its response is a transport detail, not a discovery record.
const getGroup = 'org.atgrp.internal.getGroup';
const getActorGroups = 'org.atgrp.internal.getActorGroups';
const requestJoin = 'org.atgrp.requestJoin';
const joinScope = 'collective:groups:join';
export const membershipScope = 'collective:groups:read';

export const groupDid = /^did:[a-z0-9]+:[A-Za-z0-9.:%_-]+$/;

// Listings are operator-approved DIDs mapped to previously verified hosts.
// credential() mints method-specific service auth for that host. Its directory
// identity is a person with no standing in the listed groups.
export function groupDirectory({ listings, hosts = [...listings.values()], directoryActor, credential, fetch = globalThis.fetch }) {
  async function xrpc(host, method, params, actor, body) {
    const url = new URL(`/xrpc/${method}`, host.origin);
    url.search = new URLSearchParams(params);
    const headers = new Headers();
    if (actor) {
      const token = await credential({ actor, audience: host.audience, method });
      if (!token) throw new RequestError(503, 'Group credential unavailable');
      headers.set('authorization', `Bearer ${token}`);
    }
    if (body) headers.set('content-type', 'application/json');
    const response = await fetch(url, {
      method: body ? 'POST' : 'GET', headers, redirect: 'error',
      ...(body && { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      if (response.status === 404) return;
      if (method === 'com.atproto.repo.getRecord' && response.status === 400
        && (await response.json().catch(() => null))?.error === 'RecordNotFound') return;
      throw new RequestError(502, 'Group Host request unavailable');
    }
    return response.json();
  }

  async function publicGroup(did) {
    if (!groupDid.test(did) || !listings.has(did)) return;
    const host = listings.get(did);
    const record = await xrpc(host, 'com.atproto.repo.getRecord', { repo: did, collection: declaration, rkey: 'self' });
    if (record?.uri !== `at://${did}/${declaration}/self` || record.value?.$type !== declaration) return;
    const { group } = await xrpc(host, getGroup, { group: did }, directoryActor) ?? {};
    if (group?.did !== did || group.deactivated || !['open', 'approval'].includes(group.joinPolicy)
      || group.viewer?.member !== false || group.viewer.roles?.length !== 0) return;
    return { id: did, name: group.displayName || group.handle, handle: group.handle, joinPolicy: group.joinPolicy };
  }

  return {
    async memberships(grant) {
      if (grant.subjectType !== 'person' || !groupDid.test(grant.actor) || !grant.scopes.includes(membershipScope)) {
        throw new RequestError(403, 'Group membership consent required');
      }
      const results = new Map();
      let incomplete = false;
      const uniqueHosts = new Map(hosts.map(host => [host.audience, host]));
      for (const host of uniqueHosts.values()) {
        let cursor;
        try {
          for (let page = 0; page < 10; page += 1) {
            const result = await xrpc(host, getActorGroups,
              { actor: grant.actor, limit: 100, ...(cursor && { cursor }) }, grant.actor);
            for (const group of result.groups) {
              if (groupDid.test(group.did) && !group.deactivated) {
                results.set(group.did, { id: group.did, name: group.displayName || group.handle, handle: group.handle });
              }
            }
            cursor = result.cursor;
            if (!cursor) break;
          }
          if (cursor) incomplete = true;
        } catch {
          incomplete = true;
        }
      }
      return { groups: [...results.values()], incomplete };
    },
    async discoverGroups() {
      const groups = [];
      for (const did of listings.keys()) {
        const group = await publicGroup(did);
        if (group) groups.push(group);
      }
      return { groups };
    },
    async joinGroup(grant, did, confirmed) {
      if (confirmed !== true || grant.subjectType !== 'person' || !groupDid.test(grant.actor)
        || !grant.scopes.includes(joinScope)) throw new RequestError(403, 'Group join consent required');
      if (!await publicGroup(did)) throw new RequestError(404, 'Group unavailable');
      const host = listings.get(did);
      const answer = await xrpc(host, requestJoin, {}, grant.actor, { group: did });
      if (answer?.status === 'pending') return { status: 'pending', group: did };
      if (answer?.status !== 'admitted') throw new RequestError(502, 'Group Host did not confirm admission');
      const { group } = await xrpc(host, getGroup, { group: did }, grant.actor) ?? {};
      if (group?.did !== did || group.viewer?.member !== true) {
        throw new RequestError(502, 'Group membership is unavailable');
      }
      return { status: 'admitted', group: did };
    },
  };
}
