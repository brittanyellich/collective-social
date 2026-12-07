import { atmosphereReader } from './atmosphere.mjs';
import { bookHivePds, bookReference } from './bookhive.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

function bookLink(book) {
  return { ...book, id: book.uri, href: `https://pdsls.dev/${encodeURIComponent(book.uri)}` };
}

function summary(group) {
  const name = group.displayName || group.handle || group.did;
  return { id: group.did, name, description: group.description,
    initials: name.trim().split(/\s+/).slice(0, 2).map(word => word[0]).join('').toUpperCase() };
}

export async function browserBookHive(did, { resolveIdentity, fetch }) {
  const identity = await resolveIdentity(did);
  const endpoint = identity.didDoc.service?.find(service => (service.id === '#atproto_pds' || service.id === did + '#atproto_pds')
    && service.type === 'AtprotoPersonalDataServer')?.serviceEndpoint;
  if (identity.did !== did || typeof endpoint !== 'string') throw new RequestError(502, 'BookHive library unavailable');
  return bookHivePds({ repo: did, pds: endpoint, fetch });
}


export function browserReading({ hosts, preferredGroups = [], credential, resolveIdentity, fetch, agenda }) {
  const library = did => browserBookHive(did, { resolveIdentity, fetch });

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

  return async function read({ actor, name }, view, id) {
    const viewer = { id: actor, name: name || actor };
    if (view === 'shelves') {
      const shelves = await (await library(actor)).shelves();
      return { viewer, shelves: { ...shelves, statuses: shelves.statuses.map(bookLink),
        shelves: shelves.shelves.map(shelf => ({ ...shelf, books: shelf.books.map(bookLink) })) } };
    }
    if (!['home', 'groups', 'group'].includes(view)) throw new RequestError(404, 'Page unavailable');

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
          groups.set(group.did, { summary: summary(group), reader: item.value.memberReader });
        }
      }
    }
    const summaries = [...groups.values()].map(group => group.summary);
    if (view === 'groups') return { viewer, groups: summaries, incomplete };
    const selected = view === 'group' ? groups.get(id) :
      groups.get(preferredGroups.find(did => groups.has(did))) ?? groups.values().next().value;
    if (!selected) {
      if (view === 'group') throw new RequestError(404, 'Group unavailable');
      return { viewer, groups: summaries, incomplete };
    }

    let reading = [];
    try {
      const result = await selected.reader.reading(selected.summary.id);
      incomplete ||= result.incomplete;
      reading = result.reading.map(item => ({ ...item, book: bookLink(item.book) }));
    } catch (error) {
      if (error.status === 404 && view === 'group') throw error;
      incomplete = true;
    }
    let club = { list: [] };
    if (agenda) {
      try {
        club = await agenda({ actor, group: selected.summary.id, readBook: async ({ uri }) => {
          const { repo } = bookReference(uri);
          return bookLink(await (await library(repo)).book(uri));
        } });
      } catch { incomplete = true; }
    }
    return { viewer, groups: summaries, group: { ...selected.summary, reading, ...club }, incomplete };
  };
}
