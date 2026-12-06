import { books, groups, member, shelves } from './demo.mjs';
import { bookReview, itemType, reading, shelfType, shelfView } from './bookhive.mjs';
import { RequestError } from './state.mjs';

const own = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;

export function demoService(env, actor) {
  const state = env.DISCUSSIONS.get(env.DISCUSSIONS.idFromName('demo'));
  async function storage(operation, key, value, requestId) {
    const response = await state.fetch('https://demo.internal/', { method: 'POST',
      body: JSON.stringify({ operation, key, actor: actor.id, value, requestId }) });
    if (!response.ok) throw new RequestError(response.status, 'That request ID was already used for different content.');
    return response.json();
  }
  async function memberships() {
    const joined = await storage('list', `membership/${actor.id}/`);
    return new Set([...actor.groups, ...joined.map(({ group }) => group)]);
  }
  async function group(id) {
    const item = own(groups, id);
    if (!item || !(await memberships()).has(id)) throw new RequestError(404, 'Group unavailable');
    return item;
  }
  async function section(id, key) {
    const item = await group(id);
    const selected = item.club.sections.find((value) => value.id === key);
    if (!selected) throw new RequestError(404, 'Section unavailable');
    return selected;
  }
  async function book(id) {
    const item = own(books, id);
    if (!item) throw new RequestError(404, 'Book unavailable');
    const [ownReview] = await storage('list', `review/${actor.id}/${id}`);
    return { id, ...item, ...(ownReview && { value: ownReview.value }) };
  }
  async function overview(id) {
    const item = await group(id);
    const additions = await storage('list', `list/${id}/`);
    const list = [...new Set([...item.list, ...additions.map((row) => row.book)])];
    return { ...item, list: await Promise.all(list.map(book)), reading: await Promise.all(
      Object.entries(item.reading).filter(([, bookId]) => books[bookId]?.value.status === reading)
        .map(async ([reader, bookId]) => ({ member: member(reader).name, book: await book(bookId) }))),
    };
  }
  return {
    viewer: () => ({ id: actor.id, name: actor.name }),
    groups: async () => [...await memberships()].map((id) => groups[id]),
    discoverGroups: ({ query = '' } = {}) => {
      const item = { id: 'paperback', name: groups.paperback.name, joinPolicy: 'open' };
      return { groups: [item].filter(group => [group.id, group.name].some(value => value.toLowerCase().includes(query.toLowerCase()))) };
    },
    async joinGroup(id) {
      if (id !== 'paperback') throw new RequestError(404, 'Group unavailable');
      await storage('put', `membership/${actor.id}/${id}`, { group: id });
      return { status: 'admitted', group: id };
    },
    group: overview,
    book,
    async shelves() {
      const personal = Object.keys(books).filter((id) => shelves[actor.id].some((shelf) => shelf.books.includes(id)));
      const items = await Promise.all(personal.map(book));
      const repo = items[0]?.uri.split('/')[2];
      const lists = shelves[actor.id].map((shelf, index) => ({
        uri: `at://${repo}/${shelfType}/3n3ungtvsp2s${index + 2}`,
        value: { $type: shelfType, name: shelf.name, createdAt: '2026-12-01T19:00:00Z' },
      }));
      const entries = shelves[actor.id].flatMap((shelf, index) => shelf.books.map((id) => ({
        value: { $type: itemType, creativeWorkType: 'book', listUri: lists[index].uri,
          identifiers: { hiveId: books[id].value.hiveId }, addedAt: '2026-12-01T19:00:00Z' },
      })));
      return { statuses: items, shelves: shelfView(items, lists, entries) };
    },
    async review(id, stars, review) {
      const item = await book(id);
      if (!(shelves[actor.id].some((shelf) => shelf.books.includes(id)))) {
        throw new RequestError(403, 'Choose a book from your own shelf to review it.');
      }
      const value = bookReview(item.value, stars, review);
      await storage('put', `review/${actor.id}/${id}`, { value });
      return { uri: item.uri, value };
    },
    async add(id, bookId) {
      await group(id);
      const selected = await book(bookId);
      await storage('put', `list/${id}/${bookId}`, { book: bookId, uri: selected.uri });
      return overview(id);
    },
    async thread(id, sectionId) {
      const selected = await section(id, sectionId);
      const rows = await storage('list', `thread/${id}/${sectionId}/`);
      return { section: selected, posts: rows.map((row) => ({ ...row, name: member(row.actor)?.name ?? 'Member' })) };
    },
    async post(id, sectionId, { text, parent, requestId }) {
      await section(id, sectionId);
      const thread = await this.thread(id, sectionId);
      if (parent && !thread.posts.some((row) => row.ref === parent && !row.parent)) {
        throw new RequestError(404, 'Response unavailable');
      }
      const ref = `${id}/${sectionId}/${actor.id}/${requestId}`;
      return storage('post', `thread/${ref}`, { text, parent, ref }, requestId);
    },
  };
}

// A service binding is the only route from the public app to a production
// Atmosphere Groups adapter. The adapter owns membership, OAuth and PDS writes.
export async function liveService(env, request, channel, resource) {
  const remote = env.GROUPS_ORIGIN && URL.parse(env.GROUPS_ORIGIN);
  const useRemote = channel === 'mcp' && remote?.protocol === 'https:'
    && remote.origin === env.GROUPS_ORIGIN && env.GROUPS_SERVICE_KEY;
  if (!env.GROUPS && !useRemote) return;
  const headers = new Headers({ 'content-type': 'application/json', 'x-collective-channel': channel });
  if (channel === 'mcp') {
    const authorization = request.headers.get('authorization');
    headers.set('authorization', authorization);
    headers.set('x-collective-resource', resource.metadata.resource);
    headers.set('x-collective-issuer', resource.metadata.authorization_servers[0]);
    headers.set('x-collective-scope', resource.metadata.scopes_supported[0]);
  } else {
    const cookies = request.headers.get('cookie');
    if (cookies) headers.set('cookie', cookies);
  }
  async function call(operation, args) {
    const body = JSON.stringify({ operation, args });
    const response = env.GROUPS
      ? await env.GROUPS.fetch('https://groups.internal/collective', { method: 'POST', headers, body })
      : await fetch(new URL('/collective', remote), { method: 'POST', body, redirect: 'manual',
        headers: { ...Object.fromEntries(headers), 'x-collective-service-key': env.GROUPS_SERVICE_KEY } });
    if (response.status >= 300 && response.status < 400) {
      throw new RequestError(502, 'Group service request unavailable');
    }
    if (!response.ok) throw new RequestError(response.status, 'Group service request unavailable');
    return response.json();
  }
  const viewer = await call('viewer', []);
  return Object.fromEntries(['viewer', 'groups', 'discoverGroups', 'joinGroup', 'group', 'book', 'shelves', 'review', 'add', 'thread', 'post']
    .map((operation) => [operation, operation === 'viewer' ? () => viewer : (...args) => call(operation, args)]));
}
