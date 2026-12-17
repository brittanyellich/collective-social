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

// Cursors are opaque to callers and carry only resume positions. They are
// structurally validated, not signed: malformed cursors are rejected, but a
// structurally valid edit can still move a resume position (never to an
// unconfigured host or group).
const cursorVersion = 1;
export const maxDiscoveryCursor = 4096;
const maxField = 512;
export const invalidCursor = 'Invalid discovery cursor; start again without a cursor';
const discoveryCursor = new RegExp(`^[A-Za-z0-9_-]{1,${maxDiscoveryCursor}}$`);
const encodeCursor = state => Buffer.from(JSON.stringify({ v: cursorVersion, ...state })).toString('base64url');
const count = value => value === undefined || (Number.isSafeInteger(value) && value >= 0);
const text = value => value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= maxField);
function decodeCursor(cursor, hostCount) {
  if (cursor === undefined) return;
  const reject = () => { throw Object.assign(new RequestError(400, invalidCursor), { code: 'invalid_cursor' }); };
  if (typeof cursor !== 'string' || !discoveryCursor.test(cursor)) reject();
  let state;
  try { state = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { reject(); }
  if (!state || typeof state !== 'object' || Array.isArray(state) || state.v !== cursorVersion) reject();
  if (Object.keys(state).some(key => !['v', 'p', 'i', 'is', 'h', 'c', 's'].includes(key))) reject();
  if (state.p !== undefined && (!text(state.p) || !groupDid.test(state.p))) reject();
  if (state.i !== undefined && (typeof state.i !== 'string' || state.i.length > maxField)) reject();
  if (!count(state.is) || (state.is !== undefined && state.i === undefined)) reject();
  if (state.h !== undefined && (!Number.isSafeInteger(state.h) || state.h < 0 || state.h >= hostCount)) reject();
  if (!text(state.c) || !count(state.s) || ((state.c !== undefined || state.s !== undefined) && state.h === undefined)) reject();
  if (encodeCursor(Object.fromEntries(Object.entries(state).filter(([key]) => key !== 'v'))) !== cursor) reject();
  return state;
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
      handle: group.handle, joinPolicy: group.joinPolicy,
      ...(Number.isSafeInteger(group.memberCount) && group.memberCount >= 0 && { memberCount: group.memberCount }) } };
  }

  function withClubs(summary) {
    const clubs = knownClubs.get(summary.id);
    return Number.isInteger(clubs) && clubs > 0 ? { ...summary, clubs } : summary;
  }

  return {
    // Targeted check that a DID is a declared, publicly listed group on a
    // configured Group Host. Uses the listing/index host when known.
    async verifiedGroup(did) {
      return (await cachedGroup(did))?.summary;
    },
    async memberships(grant) {
      if (grant.subjectType !== 'person' || !groupDid.test(grant.actor) || !grant.scopes.includes(membershipScope)) {
        throw new RequestError(403, 'Group membership consent required');
      }
      // Hosts are read in parallel; results merge in host order, as when read one by one.
      const perHost = await Promise.all(uniqueHosts.map(async host => {
        const groups = [];
        let cursor;
        try {
          for (let page = 0; page < 10; page += 1) {
            const result = await xrpc(host, getActorGroups,
              { actor: grant.actor, limit: 100, ...(cursor && { cursor }) }, grant.actor);
            for (const group of result.groups) {
              if (groupDid.test(group.did) && !group.deactivated) {
                groups.push({ id: group.did, name: group.displayName || group.handle, handle: group.handle });
              }
            }
            cursor = result.cursor;
            if (!cursor) break;
          }
          return { groups, incomplete: !!cursor };
        } catch {
          return { groups, incomplete: true };
        }
      }));
      const results = new Map();
      let incomplete = false;
      for (const host of perHost) {
        for (const group of host.groups) results.set(group.id, group);
        if (host.incomplete) incomplete = true;
      }
      return { groups: [...results.values()], incomplete };
    },
    // Each request verifies at most maxNew uncached candidates within the
    // deadline. Configured and indexed candidates start at once, alongside
    // repo enumeration. The cursor resumes at the first unfinished candidate
    // of each source (page start + skip), and only cards before it are
    // returned, so pages neither skip nor repeat.
    async discoverGroups({ query = '', cursor, clubs: clubsOnly = false } = {}) {
      const first = cursor === undefined;
      const state = decodeCursor(cursor, uniqueHosts.length) ?? {};
      const reasons = new Set();
      const timer = wait(deadline);
      let expired = false;
      let frozen = false;
      const timeout = timer.promise.then(() => { expired = true; });
      let incomplete = false;
      const sources = [];
      const seen = new Set();
      const work = [];
      let started = 0;
      let capped = false;
      let cursorAt = 0;
      let active = 0;
      const workers = [];
      const addSource = source => {
        sources.push(source);
        source.results = source.items.map(() => undefined);
        source.items.forEach((item, position) => {
          if (!item || seen.has(item[0])) {
            source.results[position] = { status: 'fulfilled' };
            return;
          }
          seen.add(item[0]);
          work.push({ source, position, item });
        });
      };
      const worker = async () => {
        while (cursorAt < work.length && !expired && !frozen) {
          const job = work[cursorAt];
          const [did, hint] = job.item;
          if (!fresh(did, hint)) {
            if (started >= maxNew) {
              capped = true;
              reasons.add('cap');
              return;
            }
            started += 1;
          }
          cursorAt += 1;
          job.source.results[job.position] = await cachedGroup(did, hint).then(value => ({ status: 'fulfilled', value }),
            reason => ({ status: 'rejected', reason }));
        }
      };
      const drain = () => {
        while (!capped && active < concurrency && cursorAt + active < work.length) {
          active += 1;
          workers.push(worker().finally(() => { active -= 1; }));
        }
      };
      // The repo page being fetched, so a timeout can resume exactly there.
      let fetching;
      let enumDone = true;
      try {
        // Configured candidates resume at an anchor DID, so the cursor stays
        // bounded however many groups are configured.
        const configured = [...(clubsOnly ? knownClubs.keys() : listings.keys())];
        let headStart = first ? 0 : configured.length;
        if (state.p !== undefined) {
          headStart = configured.indexOf(state.p);
          if (headStart < 0) throw Object.assign(new RequestError(400, invalidCursor), { code: 'invalid_cursor' });
        }
        const head = configured.slice(headStart);
        if (head.length) addSource({ items: head.map(did => [did]), resume: k => k < head.length ? { p: head[k] } : {} });
        if (!clubsOnly && index && (first || typeof state.i === 'string')) {
          const after = first ? '' : state.i;
          const skip = first ? 0 : Math.max(0, Number(state.is) || 0);
          const page = index.candidates(after || undefined);
          const dids = page.dids.slice(skip);
          addSource({ items: dids.map(did => listings.has(did) ? undefined : [did]), resume: k => k < dids.length
            ? { i: after, is: skip + k } : page.nextCursor ? { i: page.nextCursor } : {} });
        }
        drain();
        let enumeration;
        if (!clubsOnly && enumerate && (first || Number.isInteger(state.h))) {
          enumDone = false;
          enumeration = (async () => {
            let hostIndex = first ? 0 : state.h;
            let repoCursor = first ? undefined : state.c;
            let skip = first ? 0 : Math.max(0, Number(state.s) || 0);
            for (let pages = 0; pages < maxPages && hostIndex < uniqueHosts.length; pages += 1) {
              const host = uniqueHosts[hostIndex];
              const start = { h: hostIndex, ...(repoCursor && { c: repoCursor }) };
              fetching = { ...start, ...(skip && { s: skip }) };
              let next;
              try {
                const result = await xrpc(host, listRepos, { limit: pageSize, ...(repoCursor && { cursor: repoCursor }) });
                if (expired || frozen) return;
                const repos = (result?.repos ?? []).slice(skip);
                // Configured groups have their own source, so they never repeat on a later page.
                const items = repos.map(repo => repo?.active !== false && groupDid.test(repo?.did) && !listings.has(repo.did)
                  ? [repo.did, host] : undefined);
                const offset = skip;
                next = typeof result?.cursor === 'string' && result.repos?.length ? result.cursor : undefined;
                const after = next ? { h: hostIndex, c: next } : hostIndex + 1 < uniqueHosts.length ? { h: hostIndex + 1 } : {};
                addSource({ repo: true, items, resume: k => k < items.length ? { ...start, s: offset + k } : after });
                drain();
              } catch {
                if (expired || frozen) return;
                incomplete = true;
                reasons.add('upstream_error');
                // fetching still names the failed page, so the cursor retries it.
                return;
              }
              skip = 0;
              if (next) repoCursor = next;
              else { hostIndex += 1; repoCursor = undefined; }
            }
            fetching = hostIndex < uniqueHosts.length ? { h: hostIndex, ...(repoCursor && { c: repoCursor }) } : undefined;
            enumDone = true;
          })();
        }
        await Promise.race([enumeration, timeout]);
        drain();
        await Promise.race([(async () => {
          for (let settled = 0; settled < workers.length;) {
            const count = workers.length;
            await Promise.all(workers);
            settled = count;
          }
        })(), timeout]);
      } finally {
        frozen = true;
        timer.cancel();
      }
      // A page still loading (or not yet fetched) resumes after the others.
      if (fetching) sources.push({ repo: true, items: [], results: [], resume: () => fetching });
      if (!enumDone) incomplete = true;

      const groups = [];
      const next = {};
      const search = query.trim().toLowerCase();
      let cut = false;
      let repoHeld = false;
      for (const source of sources) {
        if (source.repo && repoHeld) continue;
        const results = source.results;
        // A failed lookup is retried: it holds the checkpoint like an unfinished one.
        const unfinished = results.findIndex(result => !result || result.status === 'rejected');
        if (results[unfinished]?.status === 'rejected') {
          incomplete = true;
          reasons.add('upstream_error');
        }
        const done = unfinished < 0 ? results.length : unfinished;
        if (source.repo) for (const key of ['h', 'c', 's']) delete next[key];
        Object.assign(next, source.resume(done));
        if (unfinished >= 0) {
          cut = true;
          if (source.repo) repoHeld = true;
        }
        // Only the checkpointed prefix; later finished cards wait in cache.
        for (const item of results.slice(0, done)) {
          const group = item.value && withClubs(item.value.summary);
          if (group && (!clubsOnly || group.clubs) && [group.id, group.name, group.handle].some(value => value?.toLowerCase().includes(search))) {
            groups.push(group);
          }
        }
      }
      if (expired) reasons.add('deadline');
      if (cut || expired) incomplete = true;
      const more = Object.keys(next).length > 0;
      let nextCursor = more && encodeCursor(next);
      // Never hand out a cursor this directory would reject (e.g. an
      // oversized upstream cursor); say so instead.
      if (more) {
        try { decodeCursor(nextCursor, uniqueHosts.length); } catch {
          nextCursor = undefined;
          incomplete = true;
          reasons.add('cursor_capacity');
        }
      }
      if (nextCursor && !reasons.size) reasons.add('page_limit');
      return { groups, status: reasons.size ? 'partial' : 'complete', ...(reasons.size && { reasons: [...reasons] }),
        ...(nextCursor && { cursor: nextCursor }), ...(incomplete && { incomplete }) };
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
