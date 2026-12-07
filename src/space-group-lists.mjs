import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { canContribute, listKey, listName, listPolicy, listSource, retryId } from './group-list.mjs';
import { groupListCollection, groupListItemCollection, groupListItemRecord } from './group-list-records.mjs';
import { RequestError } from './state.mjs';

const noGroup = () => new RequestError(404, 'Group unavailable');
const uriFor = (space, group, collection, key) => `${space}/${group}/${collection}/${key}`;

function entryView({ uri, value }) {
  const { kind, title, url, subject } = value.item;
  const source = listSource.parse(kind === 'link' ? { kind, url, title } : { kind, uri: subject?.uri });
  return { uri, item: { ...source, title: listName.parse(title) }, contributor: value.contributor };
}

async function requestKey(actor, requestId) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([actor, requestId])));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

// The trusted adapter checks membership and serves a group's own records.
// createEntry must condition the write on the same policy version used here.
export function spaceGroupLists({ actor, membership, records, createEntry, resolveSource, rehearsal = false }) {
  async function context(group) {
    if (!groupDid.test(actor ?? '') || !groupDid.test(group ?? '')) throw noGroup();
    const member = await membership({ actor, group });
    if (!member || member.did !== actor || !Array.isArray(member.roles)) throw noGroup();
    return { actor, group, roles: member.roles, space: clubSpaceTarget(group, { rehearsal }).space };
  }

  async function ownRecords(ctx, collection, filters = {}) {
    const prefix = uriFor(ctx.space, ctx.group, collection, '');
    const rows = await records({ ...ctx, collection, ...filters });
    return rows.filter(row => row.repo === ctx.group && row.value?.$type === collection
      && row.uri?.startsWith(prefix) && /^[A-Za-z0-9_-]+$/.test(row.uri.slice(prefix.length)));
  }

  function listView(ctx, row) {
    const { policy: kind, roles, people, name } = row.value;
    const policy = listPolicy.parse({ kind, ...(roles && { roles }), ...(people && { people }) });
    return { id: listKey.parse(row.uri.split('/').at(-1)), owner: ctx.group, name: listName.parse(name), policy,
      canAdd: !!createEntry && canContribute(policy, { roles: ctx.roles, did: actor }) };
  }

  async function entries(ctx, list) {
    return (await ownRecords(ctx, groupListItemCollection, { field: 'list', equals: list }))
      .filter(row => row.value.list === list);
  }

  async function selected(ctx, id) {
    const uri = uriFor(ctx.space, ctx.group, groupListCollection, listKey.parse(id));
    const row = (await ownRecords(ctx, groupListCollection, { uri })).find(item => item.uri === uri);
    if (!row?.cid) throw new RequestError(404, 'List unavailable');
    return { row, view: listView(ctx, row) };
  }

  return {
    async groupLists(group) {
      const ctx = await context(group);
      const lists = await ownRecords(ctx, groupListCollection);
      return { lists: await Promise.all(lists.map(async row => {
        const list = listView(ctx, row);
        return { ...list, entries: (await entries(ctx, list.id)).map(entryView) };
      })), canManage: false, choices: [] };
    },
    async readGroupList(group, id) {
      const ctx = await context(group);
      const { view } = await selected(ctx, id);
      return { ...view, entries: (await entries(ctx, id)).map(entryView) };
    },
    ...(createEntry && { async addGroupListItem(group, id, source, requestId) {
      const ctx = await context(group);
      const { row, view } = await selected(ctx, id);
      if (!view.canAdd) throw new RequestError(403, 'List contribution is not allowed');
      const parsed = listSource.parse(source);
      const rkey = await requestKey(actor, retryId.parse(requestId));
      const uri = uriFor(ctx.space, group, groupListItemCollection, rkey);
      async function readRetry() {
        const existing = (await ownRecords(ctx, groupListItemCollection, { uri })).find(item => item.uri === uri);
        if (!existing) return;
        const { list, item, contributor } = existing.value;
        const sameSource = parsed.kind === 'link' ? item.url === parsed.url && item.title === parsed.title
          : item.subject?.uri === parsed.uri;
        if (list !== id || contributor !== actor || item.kind !== parsed.kind || !sameSource) {
          throw new RequestError(409, 'Retry identity belongs to a different addition');
        }
        return entryView(existing);
      }
      const retry = await readRetry();
      if (retry) return retry;
      const subject = parsed.kind === 'link' ? {} : await resolveSource(parsed);
      const record = groupListItemRecord({ list: id, source: parsed, contributor: actor,
        title: subject.title, subjectCid: subject.cid });
      try {
        await createEntry({ ...ctx, collection: groupListItemCollection, rkey, record,
          expectedList: { uri: row.uri, cid: row.cid } });
      } catch (error) {
        const recovered = await readRetry();
        if (recovered) return recovered;
        throw error;
      }
      return entryView({ uri, value: record });
    } }),
  };
}
