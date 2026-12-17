import { meetingPlan } from './club-meeting.mjs';
import { books, groups, member, members, podcast, shelves } from './demo.mjs';
import { bookReview, itemType, reading, shelfType, shelfView } from './bookhive.mjs';
import { canContribute, listPolicy, listSource } from './group-list.mjs';
import { invalidCursor } from './group-directory.mjs';
import { RequestError } from './state.mjs';

const own = (map, key) => Object.hasOwn(map, key) ? map[key] : undefined;

export function demoService(env, actor) {
  const state = env.DISCUSSIONS.get(env.DISCUSSIONS.idFromName('demo'));
  async function storage(operation, key, value, requestId) {
    const response = await state.fetch('https://demo.internal/', { method: 'POST',
      body: JSON.stringify({ operation, key, actor: actor.id, value, requestId }) });
    if (!response.ok) {
      const messages = operation.startsWith('group-list-')
        ? { 403: 'Your group role cannot add to this list', 404: 'List unavailable', 409: 'This list ID or retry ID was already used' }
        : { 409: 'That request ID was already used for different content.' };
      throw new RequestError(response.status, messages[response.status] ?? 'The request could not be saved');
    }
    return response.json();
  }
  async function memberships(person = actor) {
    const joined = await storage('list', `membership/${person.id}/`);
    return new Set([...person.groups, ...joined.map(({ group }) => group)]);
  }
  async function group(id) {
    const item = own(groups, id);
    if (!item || !(await memberships()).has(id)) throw new RequestError(404, 'Group unavailable');
    return item;
  }
  async function currentClub(item) {
    const [saved] = await storage('list', `club-plan/${item.id}/current`);
    return saved?.club ?? item.club;
  }
  async function section(id, key) {
    const item = await group(id);
    const selected = (await currentClub(item)).sections.find((value) => value.id === key);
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
    return { ...item, club: await currentClub(item), canSchedule: actorRoles(item).includes('admin'), list: await Promise.all(list.map(book)), reading: await Promise.all(
      Object.entries(item.reading).filter(([, bookId]) => books[bookId]?.value.status === reading)
        .map(async ([reader, bookId]) => ({ member: member(reader).name, book: await book(bookId) }))),
    };
  }
  const actorRoles = item => own(item.roles, actor.id) ?? ['member'];
  function requireAdmin(item) {
    if (!actorRoles(item).includes('admin')) throw new RequestError(403, 'Only a group admin can manage lists');
  }
  async function validatePolicy(id, policy) {
    const parsed = listPolicy.parse(policy);
    if (parsed.kind === 'selectedRoles') {
      if (parsed.roles.some(role => !['member', 'organizer', 'admin'].includes(role))) {
        throw new RequestError(400, 'Choose roles defined by this group');
      }
      return { ...parsed, roles: [...new Set(parsed.roles)] };
    }
    if (parsed.kind === 'specificPeople') {
      const allowed = await Promise.all(Object.values(members).map(async person =>
        (await memberships(person)).has(id) ? person.did : null));
      if (parsed.people.some(did => !allowed.includes(did))) throw new RequestError(400, 'Choose current group members');
      return { ...parsed, people: [...new Set(parsed.people)] };
    }
    return parsed;
  }
  function listPrefix(groupId) {
    return `group-lists/${groupId}/`;
  }
  async function groupLists(id, item) {
    const lists = new Map(item.listDefinitions.map(list => [list.id, list]));
    for (const list of await storage('list', listPrefix(id))) lists.set(list.id, list);
    const roles = actorRoles(item);
    return Promise.all([...lists.values()].map(async (list) => ({
      ...list, owner: id, canAdd: canContribute(list.policy, { roles, did: actor.did }),
      entries: (await storage('list', `group-list-entries/${id}/${list.id}/`)).map(entry => ({
        ...entry, contributorName: Object.values(members).find(person => person.did === entry.contributor)?.name,
      })),
    })));
  }
  const choices = [
    ...Object.entries(books).map(([id, book]) => ({ id, kind: 'book', title: book.value.title, creator: book.value.authors, uri: book.uri })),
    { id: 'qubit-episode', ...podcast },
  ];
  return {
    viewer: () => ({ id: actor.id, name: actor.name }),
    groups: async () => [...await memberships()].map((id) => groups[id]),
    discoverGroups: ({ query = '', cursor } = {}) => {
      if (cursor !== undefined) throw new RequestError(400, invalidCursor);
      const item = { id: 'paperback', name: groups.paperback.name, joinPolicy: 'open' };
      return { status: 'complete', groups: [item].filter(group => [group.id, group.name].some(value => value.toLowerCase().includes(query.toLowerCase()))) };
    },
    async joinGroup(id) {
      if (id !== 'paperback') throw new RequestError(404, 'Group unavailable');
      await storage('put', `membership/${actor.id}/${id}`, { group: id });
      return { status: 'admitted', group: id };
    },
    group: overview,
    async scheduleMeeting(id, input) {
      const group = await overview(id);
      if (!group.canSchedule) throw new RequestError(403, 'Only a group admin can schedule a meeting');
      const selected = group.list.find(item => item.id === input.book);
      if (!selected) throw new RequestError(404, 'Choose a book on this group’s list');
      const club = await meetingPlan({ input, book: selected, previous: group.club, now: new Date().toISOString() });
      await storage('put', `club-plan/${id}/current`, { club });
      return { club };
    },
    async groupLists(id) {
      const item = await group(id);
      const canManage = actorRoles(item).includes('admin');
      const people = canManage ? await Promise.all(Object.values(members).map(async person =>
        (await memberships(person)).has(id) ? { did: person.did, name: person.name } : undefined)) : [];
      return { lists: await groupLists(id, item), choices, canManage, people: people.filter(Boolean) };
    },
    async searchListItems(id, { query, kind }) {
      await group(id);
      const terms = query.toLowerCase().split(/\s+/);
      return { items: choices.filter(item => (!kind || kind === item.kind)
        && terms.every(term => `${item.title} ${item.creator ?? ''}`.toLowerCase().includes(term))).slice(0, 30) };
    },
    async groupListSettings(id) {
      requireAdmin(await group(id));
      return this.groupLists(id);
    },
    async createGroupList(id, { list, name, policy }) {
      const item = await group(id);
      requireAdmin(item);
      const listKey = listPrefix(id) + list;
      const result = await storage('group-list-create', listKey, { listKey,
        defaultList: item.listDefinitions.find(value => value.id === list),
        list: { id: list, name, policy: await validatePolicy(id, policy) } });
      return { ...result, owner: id };
    },
    async setGroupListPolicy(id, list, policy) {
      const item = await group(id);
      requireAdmin(item);
      const listKey = listPrefix(id) + list;
      const result = await storage('group-list-policy', listKey, { listKey,
        defaultList: item.listDefinitions.find(value => value.id === list), policy: await validatePolicy(id, policy) });
      return { ...result, owner: id };
    },
    async readGroupList(id, list) {
      const item = await group(id);
      const selected = (await groupLists(id, item)).find(value => value.id === list);
      if (!selected) throw new RequestError(404, 'List unavailable');
      return selected;
    },
    async addGroupListItem(id, list, source, requestId) {
      const item = await group(id);
      const parsed = listSource.parse(source);
      const match = parsed.kind === 'link' ? parsed : choices.find(entry => entry.uri === parsed.uri && entry.kind === parsed.kind);
      if (!match) throw new RequestError(404, 'Book or podcast episode unavailable in this preview');
      const { id: _id, ...entry } = match;
      const identity = parsed.kind === 'link' ? parsed.url : parsed.uri;
      return storage('group-list-entry', `group-list-entries/${id}/${list}/${encodeURIComponent(identity)}`, {
        listKey: listPrefix(id) + list, defaultList: item.listDefinitions.find(value => value.id === list),
        retryKey: `group-list-retry/${id}/${actor.id}/${requestId}`, payload: JSON.stringify({ list, source: parsed }),
        access: { roles: actorRoles(item), did: actor.did }, item: entry,
      });
    },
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
    async finishSection(id, sectionId) {
      await section(id, sectionId);
      await storage('put', `reading-progress/${id}/${sectionId}/${actor.id}/finished`, { finished: true });
      return { finished: true };
    },
    async thread(id, sectionId) {
      const selected = await section(id, sectionId);
      const [progress] = await storage('list', `reading-progress/${id}/${sectionId}/${actor.id}/finished`);
      const finished = progress?.finished === true;
      const rows = await storage('list', `thread/${id}/${sectionId}/`);
      const visibleRoots = new Set(rows.filter(row => !row.parent && (!row.spoiler || finished || row.actor === actor.id))
        .map(row => row.ref));
      const posts = rows.filter(row => row.parent ? visibleRoots.has(row.parent) && (!row.spoiler || finished || row.actor === actor.id)
        : visibleRoots.has(row.ref));
      return { section: selected, finished, hiddenSpoilers: posts.length < rows.length,
        posts: posts.map(row => ({ ...row, name: member(row.actor)?.name ?? 'Member' })) };
    },
    async post(id, sectionId, { text, parent, requestId, spoiler }) {
      const thread = await this.thread(id, sectionId);
      if (parent && !thread.posts.some(row => row.ref === parent && !row.parent)) {
        throw new RequestError(404, 'Response unavailable');
      }
      const ref = `${id}/${sectionId}/${actor.id}/${requestId}`;
      return storage('post', `thread/${ref}`, { text, parent, ref, ...(spoiler && { spoiler: true }) }, requestId);
    },
  };
}

// A service binding is the only route from the public app to a production
// Atmosphere Groups adapter. The adapter owns membership, OAuth and PDS writes.
export async function liveService(env, request, channel, resource, { timing } = {}) {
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
  async function call(operation, args, received) {
    const body = JSON.stringify({ operation, args });
    const started = performance.now();
    const response = env.GROUPS
      ? await env.GROUPS.fetch('https://groups.internal/collective', { method: 'POST', headers, body })
      : await fetch(new URL('/collective', remote), { method: 'POST', body, redirect: 'manual',
        headers: { ...Object.fromEntries(headers), 'x-collective-service-key': env.GROUPS_SERVICE_KEY } });
    timing?.(performance.now() - started, response.headers.get('server-timing'));
    if (response.status >= 300 && response.status < 400) {
      throw new RequestError(502, 'Group service request unavailable');
    }
    if (!response.ok) {
      const reason = response.status === 400 && await response.json().catch(() => null);
      if (reason?.error === 'invalid_cursor') throw new RequestError(400, invalidCursor);
      throw new RequestError(response.status, 'Group service request unavailable');
    }
    received?.(response);
    return response.json();
  }
  const viewer = await call('viewer', [], response => {
    // Lets this request's tool call reuse the viewer call's token check.
    const id = channel === 'mcp' && response.headers.get('x-collective-continuation');
    if (id && /^[A-Za-z0-9_-]{43}$/.test(id)) headers.set('x-collective-continuation', id);
  });
  const lists = viewer.groupLists === true ? ['groupLists', 'readGroupList', 'addGroupListItem'] : [];
  const discussion = viewer.finishSection === true ? ['finishSection'] : [];
  const suggestions = viewer.mcpTools?.includes('collective_suggestions') ? ['suggestions', 'suggest', 'withdrawSuggestion'] : [];
  return Object.fromEntries([...lists, ...discussion, ...suggestions, 'viewer', 'groups', 'discoverGroups', 'resolveGroup', 'joinGroup', 'group', 'book', 'shelves', 'review', 'add', 'thread', 'post']
    .map((operation) => [operation, operation === 'viewer' ? () => viewer : (...args) => call(operation, args)]));
}
