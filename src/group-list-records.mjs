import { z } from 'zod';
import { listKey, listName, listPolicy, listSource } from './group-list.mjs';

export const groupListCollection = 'app.collectivesocial.group.list';
export const groupListItemCollection = 'app.collectivesocial.group.listitem';

const contributorDid = z.string().regex(/^did:[a-z0-9]+:[A-Za-z0-9.:%_-]+$/);
const cid = z.string().regex(/^b[a-z2-7]+$/);

export function groupListRecord({ name, policy }) {
  const { kind, roles, people } = listPolicy.parse(policy);
  return { $type: groupListCollection, name: listName.parse(name), policy: kind,
    ...(roles && { roles }), ...(people && { people }) };
}

// Call with a verified member DID and a CID resolved from the original public record.
export function groupListItemRecord({ list, source, title, subjectCid, contributor }) {
  const parsed = listSource.parse(source);
  const item = parsed.kind === 'link' ? parsed :
    { kind: parsed.kind, title: listName.parse(title), subject: { uri: parsed.uri, cid: cid.parse(subjectCid) } };
  return { $type: groupListItemCollection, list: listKey.parse(list), item,
    contributor: contributorDid.parse(contributor), status: 'suggested' };
}
