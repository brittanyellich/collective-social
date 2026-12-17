import { avatarUrl } from './avatar.mjs';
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
const listRepos = 'com.atproto.sync.listRepos';

const encodeCursor = state => Buffer.from(JSON.stringify(state)).toString('base64url');
function decodeCursor(cursor) {
  if (!cursor) return {};
  try {
    const state = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    return state && typeof state === 'object' ? state : {};
  } catch { return {}; }
}

async function mapLimit(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]).then(value => ({ status: 'fulfilled', value }),
        reason => ({ status: 'rejected', reason }));
    }
  }));
  return results;
}

// Clubs Collective itself configured. Schedule, discussion and rehearsal
// Spaces all belong to one club per group, so each group counts once.
export function knownClubCounts(clubSpaces = []) {
  const counts = new Map();
  for (const group of new Set(clubSpaces.map(space => space?.group).filter(did => groupDid.test(did ?? '')))) {
    counts.set(group, 1);
  }
  return counts;
}

// Discovery enumerates repos on the configured Group Hosts only. Each
// candidate is verified like a listing; joinGroup never trusts the cache.
export function groupDirectory({ listings, hosts = [...listings.values()], index, directoryActor, readPublicMeta, credential,
  fetch = globalThis.fetch, knownClubs = new Map(), enumerate = true, pageSize = 50, maxPages = 2, concurrency = 6, cacheTtl = 60_000, now = Date.now }) {
  const verified = new Map();
  const uniqueHosts = [...new Map(hosts.map(host => [host.audience, host])).values()];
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

  async function publicGroup(did, hint) {
    if (!groupDid.test(did)) return;
    const host = listings.get(did) ?? hint ?? await index?.hostFor(did, hosts);
    if (host) return verifyOn(host, did);
    if (!enumerate) return;
    for (const candidate of uniqueHosts) {
      const listed = await verifyOn(candidate, did);
      if (listed) return listed;
    }
  }

  async function cachedGroup(did, hint) {
    const hit = verified.get(did);
    if (hit && hit.expires > now() && (!hint || !hit.value || hit.value.host.audience === hint.audience)) return hit.value;
    const value = await publicGroup(did, hint);
    verified.set(did, { value, expires: now() + cacheTtl });
    if (verified.size > 2000) verified.delete(verified.keys().next().value);
    return value;
  }

  async function verifyOn(host, did) {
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

  function withClubs(summary) {
    const clubs = knownClubs.get(summary.id);
    return Number.isInteger(clubs) && clubs > 0 ? { ...summary, clubs } : summary;
  }

  return {
    async memberships(grant) {
      if (grant.subjectType !== 'person' || !groupDid.test(grant.actor) || !grant.scopes.includes(membershipScope)) {
        throw new RequestError(403, 'Group membership consent required');
      }
      const results = new Map();
      let incomplete = false;
      for (const host of uniqueHosts) {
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
    async discoverGroups({ query = '', cursor, clubs: clubsOnly = false } = {}) {
      const state = decodeCursor(cursor);
      const first = !cursor;
      const candidates = new Map(first ? [...(clubsOnly ? knownClubs.keys() : listings.keys())].map(did => [did, undefined]) : []);
      let incomplete = false;
      const next = {};
      if (!clubsOnly && (first || state.i)) {
        const page = index?.candidates(first ? undefined : state.i) ?? { dids: [] };
        for (const did of page.dids) if (!candidates.has(did)) candidates.set(did, undefined);
        if (page.nextCursor) next.i = page.nextCursor;
      }
      if (!clubsOnly && enumerate && (first || state.h !== undefined)) {
        let hostIndex = Number.isInteger(state.h) ? state.h : 0;
        let repoCursor = first ? undefined : state.c;
        for (let pages = 0; pages < maxPages && hostIndex < uniqueHosts.length; pages += 1) {
          const host = uniqueHosts[hostIndex];
          try {
            const result = await xrpc(host, listRepos, { limit: pageSize, ...(repoCursor && { cursor: repoCursor }) });
            for (const repo of result?.repos ?? []) {
              if (repo?.active !== false && groupDid.test(repo?.did) && !candidates.has(repo.did)) {
                candidates.set(repo.did, listings.has(repo.did) ? undefined : host);
              }
            }
            repoCursor = typeof result?.cursor === 'string' && result.repos?.length ? result.cursor : undefined;
          } catch {
            incomplete = true;
            repoCursor = undefined;
          }
          if (!repoCursor) hostIndex += 1;
        }
        if (hostIndex < uniqueHosts.length) Object.assign(next, { h: hostIndex, ...(repoCursor && { c: repoCursor }) });
      }
      const groups = [];
      const search = query.trim().toLowerCase();
      const summaries = await mapLimit([...candidates], concurrency, ([did, hint]) => cachedGroup(did, hint));
      for (const item of summaries) {
        if (item.status === 'rejected') {
          incomplete = true;
          continue;
        }
        const group = item.value && withClubs(item.value.summary);
        if (group && (!clubsOnly || group.clubs) && [group.id, group.name, group.handle].some(value => value?.toLowerCase().includes(search))) {
          groups.push(group);
        }
      }
      return { groups, ...(Object.keys(next).length && { cursor: encodeCursor(next) }), ...(incomplete && { incomplete }) };
    },
    // Typeahead reads only summaries Discover already verified and cached,
    // so it never contacts a Group Host and never suggests people.
    suggestGroups(query = '', limit = 6) {
      const search = String(query).trim().toLowerCase();
      if (search.length < 2 || search.length > 100) return { groups: [] };
      const groups = [];
      for (const { value, expires } of verified.values()) {
        const group = value?.summary;
        if (expires <= now() || !group || !['open', 'approval'].includes(group.joinPolicy)) continue;
        if (![group.id, group.name, group.handle].some(item => item?.toLowerCase().includes(search))) continue;
        const avatar = avatarUrl(group.id);
        groups.push({ id: group.id, name: group.name, handle: group.handle, ...(avatar && { avatar }) });
        if (groups.length >= limit) break;
      }
      return { groups };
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
