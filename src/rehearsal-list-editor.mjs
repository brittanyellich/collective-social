import { z } from 'zod';
import { scopeList } from './scope-list.mjs';
import { clubSpaceTarget, rehearsalWriteScopes } from './club-space.mjs';
import { rehearsalList } from './club-space-rehearsal.mjs';
import { groupListCollection, groupListItemCollection } from './group-list-records.mjs';
import { bookListUri, listName, retryId } from './group-list.mjs';
import { spaceGroupLists } from './space-group-lists.mjs';
import { RequestError } from './state.mjs';

export const rehearsalListEdit = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('rename'), name: listName }),
  z.strictObject({ action: z.literal('add'), uri: bookListUri, retryId }),
]);

export function rehearsalListEditScopes(group) {
  const [listCreate, itemCreate] = rehearsalWriteScopes(group);
  return [listCreate.replace(/action=create$/, 'action=update'), itemCreate];
}

export async function editRehearsalList({ group, steward, actor, approver, origin, session, membership, records, resolveSource }, input) {
  const intent = rehearsalListEdit.parse(input);
  if (actor !== steward || approver !== steward || session.did !== group) {
    throw new RequestError(403, 'List editing requires the approved steward');
  }
  const { space } = clubSpaceTarget(group, { rehearsal: true });
  const listUri = `${space}/${group}/${groupListCollection}/${rehearsalList}`;
  const scopes = rehearsalListEditScopes(group);
  const ctx = { group, actor, space };
  const readList = async () => (await records({ ...ctx, collection: groupListCollection, uri: listUri }))
    .find(row => row.uri === listUri && row.repo === group && row.cid && row.value?.$type === groupListCollection);

  async function write(method, collection, key, record, requiredScope) {
    const token = await session.getTokenInfo();
    const member = await membership({ actor, group });
    if (token.sub !== group || token.iss !== origin || URL.parse(token.aud)?.href !== origin + '/'
      || !scopeList(token.scope).includes(requiredScope) || member?.did !== actor || !member.roles?.includes('admin')) {
      throw new RequestError(403, 'List editing approval is no longer valid');
    }
    const response = await session.fetchHandler('/xrpc/com.atproto.space.' + method, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space, repo: group, collection, rkey: key, record }),
    });
    if (!response.ok) throw new RequestError([401, 403].includes(response.status) ? 403 : 502, 'Group Host rejected the list change');
    const saved = await response.json();
    if (saved.uri !== `${space}/${group}/${collection}/${key}` || !saved.cid) {
      throw new RequestError(502, 'Group Host did not confirm the list change');
    }
    return saved;
  }

  const member = await membership({ actor, group });
  if (member?.did !== actor || !member.roles?.includes('admin')) throw new RequestError(403, 'List editing requires the group admin role');

  if (intent.action === 'rename') {
    const row = await readList();
    if (!row) throw new RequestError(404, 'Rehearsal list unavailable');
    if (row.value.name === intent.name) return { uri: row.uri, cid: row.cid };
    return write('putRecord', groupListCollection, rehearsalList, { ...row.value, name: intent.name }, scopes[0]);
  }

  const service = spaceGroupLists({ actor, membership, records, resolveSource, rehearsal: true,
    async createEntry({ collection, rkey, record, expectedList }) {
      const current = await readList();
      if (collection !== groupListItemCollection || current?.cid !== expectedList.cid || expectedList.uri !== listUri) {
        throw new RequestError(409, 'List changed while the addition was being approved');
      }
      return write('createRecord', collection, rkey, record, scopes[1]);
    },
  });
  return service.addGroupListItem(group, rehearsalList, { kind: 'book', uri: intent.uri }, intent.retryId);
}
