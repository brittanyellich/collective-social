import { bookReference, reading } from './bookhive.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

const internal = 'org.atgrp.internal';

// Construct this reader after verifying the caller and Group Host. query()
// obtains request-specific service auth for the pinned host and exact method.
// library() resolves a DID to a vetted PDS and returns its public BookHive data.
export function atmosphereReader({ actor, query, library }) {
  if (!groupDid.test(actor)) throw new Error('Expected an authenticated member DID');

  async function pages(method, args, key) {
    const values = [];
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const response = await query(`${internal}.${method}`, { ...args, limit: 100, ...(cursor && { cursor }) });
      values.push(...response[key]);
      if (!response.cursor) return { values, truncated: false };
      cursor = response.cursor;
    }
    return { values, truncated: true };
  }

  // One reader serves one page, so the membership list is fetched once.
  let membershipList;
  function memberships() {
    membershipList ??= pages('getActorGroups', { actor }, 'groups');
    membershipList.catch(() => { membershipList = undefined; });
    return membershipList;
  }

  async function requireMember(group) {
    if (!groupDid.test(group)) throw new RequestError(404, 'Group unavailable');
    const result = await memberships();
    if (!result.values.some((item) => item.did === group)) {
      throw new RequestError(404, 'Group unavailable');
    }
  }

  return {
    groups: memberships,
    async reading(group) {
      await requireMember(group);
      const { values, truncated } = await pages('listMembers', { group }, 'members');
      const members = values.map(({ actor }) => actor?.did).filter(did => groupDid.test(did ?? ''));
      const readers = [];
      let incomplete = truncated;
      for (let index = 0; index < values.length; index += 8) {
        const batch = await Promise.allSettled(values.slice(index, index + 8).map(async ({ actor: account }) => {
          if (!groupDid.test(account.did)) return [];
          const result = await (await library(account.did)).books();
          incomplete ||= result.truncated;
          return result.statuses.filter((record) => record.value.status === reading
            && bookReference(record.uri).repo === account.did)
            .map((book) => ({ member: account.displayName ?? account.handle ?? account.did, memberDid: account.did, ...(typeof account.handle === 'string' && { memberHandle: account.handle }), book }));
        }));
        for (const result of batch) {
          if (result.status === 'fulfilled') readers.push(...result.value);
          else incomplete = true;
        }
      }
      return { reading: readers, members, profiles: values.filter(({ actor: account }) => groupDid.test(account?.did ?? ''))
        .map(({ actor: account }) => ({ did: account.did, name: account.displayName ?? account.handle ?? account.did,
          ...(typeof account.handle === 'string' && { handle: account.handle }) })), rosterIncomplete: truncated, incomplete, ...(truncated ? {} : { memberCount: new Set(members).size }) };
    },
    async spaceRecords(group, space, collection) {
      await requireMember(group);
      if (!space.startsWith(`at:space/${group}/`) || space.split('/').length !== 4) {
        throw new RequestError(404, 'Space unavailable');
      }
      return pages('listSpaceRecords', { group, space, collection }, 'records');
    },
  };
}
