import { atmosphereReader } from './atmosphere.mjs';
import { bookHivePds, bookReference } from './bookhive.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

function bookLink(book) {
  return { ...book, id: book.uri, href: `https://pdsls.dev/${encodeURIComponent(book.uri)}` };
}

function summary(group, knownClubs) {
  const name = group.displayName || group.handle || group.did;
  return { id: group.did, name, description: group.description,
    ...(Number.isSafeInteger(group.memberCount) && group.memberCount >= 0 && { memberCount: group.memberCount }),
    ...(knownClubs?.get(group.did) > 0 && { knownClub: true }),
    initials: name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase() };
}

async function activePds(did, resolveIdentity) {
  const identity = await resolveIdentity(did);
  const endpoint = identity.didDoc.service?.find(service => (service.id === '#atproto_pds' || service.id === did + '#atproto_pds')
    && service.type === 'AtprotoPersonalDataServer')?.serviceEndpoint;
  if (identity.did !== did || typeof endpoint !== 'string') throw new RequestError(502, 'BookHive library unavailable');
  return endpoint;
}

export async function browserBookHive(did, { resolveIdentity, fetch }) {
  return bookHivePds({ repo: did, pds: await activePds(did, resolveIdentity), fetch });
}

export function browserReading({ hosts, preferredGroups = [], knownClubs = new Map(), credential, resolveIdentity: resolveUncached, fetch, agenda, sectionProgress }) {
  // DID documents rarely change; keep them for ten minutes instead of asking PLC on every page.
  const identities = new Map();
  const resolveIdentity = did => {
    const cached = identities.get(did);
    if (cached && cached.until > Date.now()) return cached.value;
    const value = resolveUncached(did);
    if (identities.size > 5000) identities.clear();
    identities.set(did, { value, until: Date.now() + 600_000 });
    // Only drop this attempt, not a newer one that replaced it.
    value.catch(() => { if (identities.get(did)?.value === value) identities.delete(did); });
    return value;
  };
  // Member shelves are public and read on every group page, so they're kept briefly.
  // A steward's save clears them (forget).
  const shelves = new Map();
  const remember = (cache, key, ttl, load) => {
    const cached = cache.get(key);
    if (cached && cached.until > Date.now()) return cached.value;
    const value = load();
    if (cache.size > 5000) cache.clear();
    cache.set(key, { value, until: Date.now() + ttl });
    value.catch(() => { if (cache.get(key)?.value === value) cache.delete(key); });
    return value;
  };
  const library = async did => {
    const hive = await browserBookHive(did, { resolveIdentity, fetch });
    return { ...hive, books: () => remember(shelves, did, 45_000, () => hive.books()) };
  };

  async function publicProfile(actor, pds) {
    const endpoint = new URL('/xrpc/com.atproto.repo.getRecord', pds);
    const collection = 'app.bsky.actor.profile';
    endpoint.search = new URLSearchParams({ repo: actor, collection, rkey: 'self' });
    const response = await fetch(endpoint, { redirect: 'error', signal: AbortSignal.timeout(3000) });
    if (!response.ok) return;
    const { uri, value } = await response.json();
    if (uri !== `at://${actor}/${collection}/self` || value?.$type !== collection) return;
    function image(kind) {
      const blob = value[kind];
      const cid = blob?.ref?.$link;
      if (blob?.$type !== 'blob' || !['image/png', 'image/jpeg'].includes(blob.mimeType)
        || typeof cid !== 'string' || !/^b[a-z2-7]{20,100}$/.test(cid)) return;
      return `https://cdn.bsky.app/img/${kind}/plain/${actor}/${cid}@jpeg`;
    }
    const website = typeof value.website === 'string' && value.website.length <= 2048 ? URL.parse(value.website) : undefined;
    return {
      avatar: image('avatar'),
      banner: image('banner'),
      website: website?.protocol === 'https:' && !website.username && !website.password ? website.href : undefined,
      pronouns: typeof value.pronouns === 'string' ? value.pronouns.slice(0, 200).trim() : '',
      displayName: typeof value.displayName === 'string' ? value.displayName.slice(0, 640).trim() : '',
      description: typeof value.description === 'string' ? value.description.slice(0, 2560).trim() : '',
    };
  }

  function reader(host, actor) {
    return atmosphereReader({ actor, library, async query(method, parameters) {
      const url = new URL('/xrpc/' + method, host.origin);
      url.search = new URLSearchParams(parameters);
      const token = await credential({ actor, method, audience: host.audience });
      const response = await fetch(url, { headers: { authorization: 'Bearer ' + token },
        redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new RequestError(response.status === 403 ? 403 : 502, 'Group reading unavailable');
      return response.json();
    } });
  }

  async function memberGroups(actor) {
    const groups = new Map();
    let incomplete = false;
    const results = await Promise.allSettled(hosts.map(async (host) => {
      const memberReader = reader(host, actor);
      return { memberReader, ...await memberReader.groups() };
    }));
    for (const item of results) {
      if (item.status === 'rejected') { incomplete = true; continue; }
      incomplete ||= item.value.truncated;
      for (const group of item.value.values) {
        if (groupDid.test(group.did) && !group.deactivated) {
          groups.set(group.did, { summary: summary(group, knownClubs), reader: item.value.memberReader });
        }
      }
    }
    const summaries = [...groups.values()].map(group => group.summary);
    return { groups, summaries, incomplete };
  }

  async function read({ actor, name }, view, id, { section } = {}) {
    const viewer = { id: actor, name: name || actor };
    if (view === 'shelves' || view === 'profile') {
      const pds = await activePds(actor, resolveIdentity);
      const [shelves, profile, memberships] = await Promise.all([
        bookHivePds({ repo: actor, pds, fetch }).shelves(),
        view === 'profile' ? publicProfile(actor, pds).catch(() => undefined) : undefined,
        view === 'profile' ? memberGroups(actor) : undefined,
      ]);
      return { viewer, profile, ...(memberships && { groups: memberships.summaries, incomplete: memberships.incomplete }), shelves: { ...shelves, statuses: shelves.statuses.map(bookLink),
        shelves: shelves.shelves.map(shelf => ({ ...shelf, books: shelf.books.map(bookLink) })) } };
    }
    if (!['home', 'groups', 'group'].includes(view)) throw new RequestError(404, 'Page unavailable');

    const { groups, summaries, incomplete: groupsIncomplete } = await memberGroups(actor);
    let incomplete = groupsIncomplete;
    if (view === 'groups') return { viewer, groups: summaries, incomplete };
    const selected = view === 'group' ? groups.get(id) :
      groups.get(preferredGroups.find(did => groups.has(did))) ?? groups.values().next().value;
    if (!selected) {
      if (view === 'group') throw new RequestError(404, 'Group unavailable');
      return { viewer, groups: summaries, incomplete };
    }

    // The club agenda doesn't depend on the member reading, so both load at once.
    // agenda may return a plain value (groups without a club), so it's wrapped in a promise.
    const agendaRead = agenda ? Promise.resolve().then(() => agenda({ actor, group: selected.summary.id, readBook: async ({ uri }) => {
      const { repo } = bookReference(uri);
      return bookLink(await (await library(repo)).book(uri));
    } })).then(value => ({ value }), () => ({ failed: true })) : Promise.resolve({ value: { list: [] } });
    let reading = [];
    let roster;
    let memberCount;
    let profiles = [];
    try {
      const result = await selected.reader.reading(selected.summary.id);
      incomplete ||= result.incomplete;
      memberCount = result.memberCount;
      if (!result.rosterIncomplete) roster = result.members;
      profiles = result.profiles ?? [];
      reading = result.reading.map(item => ({ ...item, book: bookLink(item.book) }));
    } catch (error) {
      if (error.status === 404 && view === 'group') throw error;
      incomplete = true;
    }
    const agendaResult = await agendaRead;
    if (agendaResult.failed) incomplete = true;
    // A copy, because completion is added below and the agenda may be cached.
    const club = structuredClone(agendaResult.value ?? { list: [] });
    // Home shows the same mark-read state as the club page.
    if ((view === 'group' || view === 'home') && sectionProgress && roster && club.club) {
      try {
        const progress = await sectionProgress({ actor, group: selected.summary.id, section: club.club.current, roster });
        if (progress) {
          const done = new Set(progress.finished);
          club.club.completion = { finished: done.size, total: progress.total, viewerFinished: done.has(actor) };
          reading = reading.map(item => ({ ...item, finishedSection: done.has(item.memberDid) }));
        }
      } catch { incomplete = true; }
    }
    // A section page lists who finished that section, from progress records over the complete roster only.
    const named = section && club.club?.sections.some(item => item.id === section);
    if (view === 'group' && named && sectionProgress && roster) {
      try {
        const progress = await sectionProgress({ actor, group: selected.summary.id, section, roster });
        if (progress) club.club.sectionRoster = { section, total: progress.total, finished: progress.finished, members: [...new Set(roster)] };
      } catch { incomplete = true; }
    }
    return { viewer, groups: summaries, group: { ...selected.summary, reading, ...(named && { memberProfiles: profiles.slice(0, 200) }), memberCount: memberCount ?? selected.summary.memberCount, ...club }, incomplete };
  }
  read.forget = () => shelves.clear();
  return read;
}
