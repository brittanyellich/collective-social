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

const defaultWait = ms => {
  let id;
  const promise = new Promise(resolve => { id = setTimeout(resolve, ms); });
  return { promise, cancel: () => clearTimeout(id) };
};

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
  fetch = globalThis.fetch, knownClubs = new Map(), enumerate = true, pageSize = 25, maxPages = 2, concurrency = 6, maxNew = 24, deadline = 2500, wait = defaultWait, cacheTtl = 60_000, now = Date.now }) {
  const verified = new Map();
  const inflight = new Map();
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

  function fresh(did, hint) {
    const hit = verified.get(did);
    if (hit && hit.expires > now() && (!hint || !hit.value || hit.value.host.audience === hint.audience)) return hit;
  }

  // Concurrent viewers share one verification per DID; it keeps running
  // past a request deadline so the next page finds it cached.
  function cachedGroup(did, hint) {
    const hit = fresh(did, hint);
    if (hit) return Promise.resolve(hit.value);
    const key = did + ' ' + (hint?.audience ?? '');
    let pending = inflight.get(key);
    if (!pending) {
      pending = publicGroup(did, hint).then(value => {
        verified.set(did, { value, expires: now() + cacheTtl });
        if (verified.size > 2000) verified.delete(verified.keys().next().value);
        return value;
      }).finally(() => inflight.delete(key));
      inflight.set(key, pending);
    }
    return pending;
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
    // Each request verifies at most maxNew uncached candidates within the
    // deadline. The cursor resumes at the first unfinished candidate of each
    // source (page start + skip), so nothing is skipped.
    async discoverGroups({ query = '', cursor, clubs: clubsOnly = false } = {}) {
      const state = decodeCursor(cursor);
      const first = !cursor;
      const timer = wait(deadline);
      let expired = false;
      const timeout = timer.promise.then(() => { expired = true; });
      let incomplete = false;
      const sources = [];
      try {
        const head = first ? [...(clubsOnly ? knownClubs.keys() : listings.keys())]
          : (Array.isArray(state.p) ? state.p.filter(did => listings.has(did) || knownClubs.has(did)) : []);
        if (head.length) sources.push({ items: head.map(did => [did]), resume: k => ({ p: head.slice(k) }) });
        if (!clubsOnly && index && (first || typeof state.i === 'string')) {
          const after = first ? '' : state.i;
          const skip = first ? 0 : Math.max(0, Number(state.is) || 0);
          const page = index.candidates(after || undefined);
          const dids = page.dids.slice(skip);
          sources.push({ items: dids.map(did => [did]), resume: k => k < dids.length
            ? { i: after, is: skip + k } : page.nextCursor ? { i: page.nextCursor } : {} });
        }
        if (!clubsOnly && enumerate && (first || Number.isInteger(state.h))) {
          let hostIndex = first ? 0 : state.h;
          let repoCursor = first ? undefined : state.c;
          let skip = first ? 0 : Math.max(0, Number(state.s) || 0);
          for (let pages = 0; pages < maxPages && hostIndex < uniqueHosts.length && !expired; pages += 1) {
            const host = uniqueHosts[hostIndex];
            const start = { h: hostIndex, ...(repoCursor && { c: repoCursor }) };
            let next;
            try {
              const result = await Promise.race([
                xrpc(host, listRepos, { limit: pageSize, ...(repoCursor && { cursor: repoCursor }) }), timeout]);
              if (expired) {
                sources.push({ repo: true, items: [], resume: () => ({ ...start, ...(skip && { s: skip }) }) });
                break;
              }
              const repos = (result?.repos ?? []).slice(skip);
              const items = repos.map(repo => repo?.active !== false && groupDid.test(repo?.did)
                ? [repo.did, listings.has(repo.did) ? undefined : host] : undefined);
              const offset = skip;
              next = typeof result?.cursor === 'string' && result.repos?.length ? result.cursor : undefined;
              const after = next ? { h: hostIndex, c: next } : hostIndex + 1 < uniqueHosts.length ? { h: hostIndex + 1 } : {};
              sources.push({ repo: true, items, resume: k => k < items.length ? { ...start, s: offset + k } : after });
            } catch {
              incomplete = true;
            }
            skip = 0;
            if (next) repoCursor = next;
            else { hostIndex += 1; repoCursor = undefined; }
          }
          if (!expired && hostIndex < uniqueHosts.length) {
            sources.push({ repo: true, items: [], resume: () => ({ h: hostIndex, ...(repoCursor && { c: repoCursor }) }) });
          }
        }

        const seen = new Set();
        const work = [];
        for (const source of sources) {
          source.results = source.items.map(() => undefined);
          source.items.forEach((item, position) => {
            if (!item || seen.has(item[0])) {
              source.results[position] = { status: 'fulfilled' };
              return;
            }
            seen.add(item[0]);
            work.push({ source, position, item });
          });
        }
        let started = 0;
        let cursorAt = 0;
        const pool = Array.from({ length: Math.min(concurrency, work.length) }, async () => {
          while (cursorAt < work.length && !expired) {
            const job = work[cursorAt];
            const [did, hint] = job.item;
            if (!fresh(did, hint)) {
              if (started >= maxNew) return;
              started += 1;
            }
            cursorAt += 1;
            job.source.results[job.position] = await cachedGroup(did, hint).then(value => ({ status: 'fulfilled', value }),
              reason => ({ status: 'rejected', reason }));
          }
        });
        await Promise.race([Promise.all(pool), timeout]);
      } finally {
        timer.cancel();
      }

      const groups = [];
      const next = {};
      const search = query.trim().toLowerCase();
      let cut = false;
      let repoHeld = false;
      for (const source of sources) {
        const results = source.results ?? [];
        const unfinished = results.findIndex(result => !result);
        // Repo pages are sequential: resume at the first unfinished one.
        if (!source.repo || !repoHeld) {
          if (source.repo) for (const key of ['h', 'c', 's']) delete next[key];
          Object.assign(next, source.resume(unfinished < 0 ? results.length : unfinished));
        }
        if (unfinished >= 0) {
          cut = true;
          if (source.repo) repoHeld = true;
        }
        for (const item of results) {
          if (!item) continue;
          if (item.status === 'rejected') {
            incomplete = true;
            continue;
          }
          const group = item.value && withClubs(item.value.summary);
          if (group && (!clubsOnly || group.clubs) && [group.id, group.name, group.handle].some(value => value?.toLowerCase().includes(search))) {
            groups.push(group);
          }
        }
      }
      if (cut || expired) incomplete = true;
      if (Array.isArray(next.p) && !next.p.length) delete next.p;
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
