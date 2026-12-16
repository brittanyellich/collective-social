import { clubSpaceTarget, rehearsalWriteScopes } from './club-space.mjs';
import { scopeList } from './scope-list.mjs';
import { groupDid } from './group-directory.mjs';
import { groupListCollection, groupListItemCollection, groupListRecord } from './group-list-records.mjs';
import { RequestError } from './state.mjs';

export const rehearsalList = 'space-rehearsal';

export function rehearsalScope(group) {
  return ['atproto', ...rehearsalWriteScopes(group)].join(' ');
}

// Permit only the dedicated steward rehearsal. Configured contribution policies
// still require a host write that is conditional on the policy revision.
export function stewardRehearsal({ group, steward, origin, session, approver, membership }) {
  if (!groupDid.test(steward ?? '') || URL.parse(origin)?.origin !== origin || !origin.startsWith('https://')) {
    throw new TypeError('Expected a pinned host and steward');
  }
  const { space } = clubSpaceTarget(group, { rehearsal: true });
  const listUri = `${space}/${group}/${groupListCollection}/${rehearsalList}`;

  async function create(actor, collection, key, record) {
    const approved = rehearsalScope(group).split(' ').find(scope => new URLSearchParams(scope.split('?')[1]).get('collection') === collection);
    if (actor !== steward || approver !== steward || session.did !== group) {
      throw new RequestError(403, 'Rehearsal requires the approved group steward');
    }
    const grant = await session.getTokenInfo();
    const member = await membership({ actor, group });
    if (!approved || grant.sub !== group || grant.iss !== origin || URL.parse(grant.aud)?.href !== origin + '/'
      || !scopeList(grant.scope).includes(approved) || member?.did !== steward || !member.roles?.includes('admin')) {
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

// This preview lease is deliberately process-local. The group OAuth SDK
// session still lives in its encrypted, expiring rehearsal partition.
// The caller checks that the actor is a current group admin before installing.
export function rehearsalItemLease({ duration = 10 * 60_000, now = Date.now } = {}) {
  let active;
  let expiry;
  return {
    async install({ actor, approver, session }) {
      if (!actor || actor !== approver) throw new RequestError(403, 'Rehearsal requires the approved steward');
      const previous = active;
      clearTimeout(expiry);
      const saved = { actor, approver, session, until: now() + duration };
      active = saved;
      expiry = setTimeout(() => {
        if (active === saved) void this.revoke().catch(() => {});
      }, duration);
      expiry.unref?.();
      if (previous) await previous.session.signOut().catch(() => {});
    },
    get(actor) {
      return active?.actor === actor && active.until > now() ? active : undefined;
    },
    async revoke() {
      const previous = active;
      active = undefined;
      clearTimeout(expiry);
      if (previous) await previous.session.signOut();
    },
  };
}
