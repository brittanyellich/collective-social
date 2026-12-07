import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { groupListCollection, groupListItemCollection, groupListRecord } from './group-list-records.mjs';
import { RequestError } from './state.mjs';

export const rehearsalList = 'space-rehearsal';

function parameters(group, collection) {
  return new URLSearchParams({ authority: group, skey: 'book-club', collection, action: 'create' });
}

export function rehearsalScope(group) {
  const { scope } = clubSpaceTarget(group);
  const resource = scope.split('?')[0];
  return ['atproto', ...[groupListCollection, groupListItemCollection]
    .map(collection => `${resource}?${parameters(group, collection)}`)].join(' ');
}

// Permit only the dedicated steward rehearsal. Configured contribution policies
// still require a host write that is conditional on the policy revision.
export function stewardRehearsal({ group, steward, origin, session, approver, membership }) {
  if (!groupDid.test(steward ?? '') || URL.parse(origin)?.origin !== origin || !origin.startsWith('https://')) {
    throw new TypeError('Expected a pinned host and steward');
  }
  const { space } = clubSpaceTarget(group);
  const listUri = `${space}/${group}/${groupListCollection}/${rehearsalList}`;

  async function create(actor, collection, key, record) {
    const approved = rehearsalScope(group).split(' ').find(scope => new URLSearchParams(scope.split('?')[1]).get('collection') === collection);
    if (actor !== steward || approver !== steward || session.did !== group) {
      throw new RequestError(403, 'Rehearsal requires the approved group steward');
    }
    const grant = await session.getTokenInfo();
    const member = await membership({ actor, group });
    if (!approved || grant.sub !== group || grant.iss !== origin || URL.parse(grant.aud)?.href !== origin + '/'
      || !grant.scope?.split(' ').includes(approved) || member?.did !== steward || !member.roles?.includes('admin')) {
      throw new RequestError(403, 'Rehearsal approval is no longer valid');
    }
    const result = await session.fetchHandler('/xrpc/com.atproto.space.createRecord', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space, repo: group, collection, rkey: key, record }),
    });
    if (!result.ok) throw new RequestError([401, 403].includes(result.status) ? 403 : 502, 'Group Host rejected rehearsal write');
    const saved = await result.json();
    if (saved.uri !== `${space}/${group}/${collection}/${key}` || typeof saved.cid !== 'string' || !saved.cid) {
      throw new RequestError(502, 'Group Host returned an unexpected rehearsal record');
    }
    return saved;
  }

  return {
    seedList(actor) {
      return create(actor, groupListCollection, rehearsalList, groupListRecord({
        name: 'Collective test list', policy: { kind: 'specificPeople', people: [steward] },
      }));
    },
    createEntry({ actor, group: target, space: requested, collection, rkey, record, expectedList }) {
      if (target !== group || requested !== space || collection !== groupListItemCollection
        || !/^[a-f0-9]{64}$/.test(rkey) || record?.$type !== collection
        || record.list !== rehearsalList || record.contributor !== steward || expectedList?.uri !== listUri) {
        throw new RequestError(403, 'Write is outside the steward rehearsal');
      }
      return create(actor, collection, rkey, record);
    },
  };
}
