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
export function groupDirectory({ listings, hosts = [...listings.values()], index, directoryActor, readPublicMeta, credential, fetch = globalThis.fetch }) {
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
      method: body ? 'POST' : 'GET', headers, redirect: 'error', signal: AbortSignal.timeout(5000),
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
    if (!groupDid.test(did)) return;
    const host = listings.get(did) ?? await index?.hostFor(did, hosts);
    if (!host) return;
    const record = await xrpc(host, 'com.atproto.repo.getRecord', { repo: did, collection: declaration, rkey: 'self' });
    if (record?.uri !== `at://${did}/${declaration}/self` || record.value?.$type !== declaration) return;
    let group;
    if (readPublicMeta) {
      group = await readPublicMeta(host, did);
    } else if (directoryActor) {
      const response = await xrpc(host, getGroup, { group: did }, directoryActor);
      const view = response?.group;
      if (view?.did === did && !view.deactivated && view.viewer?.member === false && view.viewer.roles?.length === 0) {
        group = view;
      }
    }
    if (!group || !['open', 'approval'].includes(group.joinPolicy)) return;
    return { host, summary: { id: did, name: group.displayName || group.handle,
      handle: group.handle, joinPolicy: group.joinPolicy } };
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
    async discoverGroups({ query = '', cursor } = {}) {
      const page = index?.candidates(cursor) ?? { dids: [] };
      const candidates = [...new Set([...(cursor ? [] : listings.keys()),
        ...page.dids.filter(did => !listings.has(did))])];
      const groups = [];
      let incomplete = false;
      const search = query.trim().toLowerCase();
      for (let offset = 0; offset < candidates.length; offset += 6) {
        const summaries = await Promise.allSettled(candidates.slice(offset, offset + 6).map(publicGroup));
        for (const item of summaries) {
          if (item.status === 'rejected') {
            incomplete = true;
            continue;
          }
          const group = item.value?.summary;
          if (group && [group.id, group.name, group.handle].some(value => value?.toLowerCase().includes(search))) {
            groups.push(group);
          }
        }
      }
      return { groups, ...(page.nextCursor && { cursor: page.nextCursor }), ...(incomplete && { incomplete }) };
    },
    async joinGroup(grant, did, confirmed, expectedPolicy) {
      if (confirmed !== true || grant.subjectType !== 'person' || !groupDid.test(grant.actor)
        || !grant.scopes.includes(joinScope)) throw new RequestError(403, 'Group join consent required');
      const listed = await publicGroup(did);
      if (!listed) throw new RequestError(404, 'Group unavailable');
      if (expectedPolicy && listed.summary.joinPolicy !== expectedPolicy) {
        throw new RequestError(409, 'Group join policy changed');
      }
      const { host } = listed;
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
