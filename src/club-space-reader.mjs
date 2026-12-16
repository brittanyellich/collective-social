import { clubProgressCollection, clubResponseCollection } from './space-club-discussion.mjs';
import { clubSuggestionCollection } from './space-club-suggestions.mjs';
import { agendaCollection } from './space-club-agenda.mjs';
import { calendarEvent } from './club-meeting.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { groupListCollection, groupListItemCollection } from './group-list-records.mjs';
import { RequestError } from './state.mjs';

const policyCollection = 'com.atproto.space.policy';

// Confirmed memberships, shared by readers that opt in with membershipTtl, so a page
// view and the steward check don't each ask the Group Host. Failures aren't kept.
const memberships = new Map();

export function clubSpaceReader({ host, group, credential, fetch, membershipTtl = 0, rehearsal = false, schedule = false, discussion = false, readAgenda = false, readDiscussion = false }) {
  const origin = URL.parse(host.origin);
  if (origin?.protocol !== 'https:' || origin.origin !== host.origin) throw new TypeError('Expected a pinned HTTPS Group Host');
  const { space } = clubSpaceTarget(group, { rehearsal, schedule, discussion });

  async function query(actor, name, parameters) {
    const method = 'org.atgrp.internal.' + name;
    const endpoint = new URL('/xrpc/' + method, origin);
    endpoint.search = new URLSearchParams(parameters);
    const token = await credential({ actor, audience: host.audience, method });
    const response = await fetch(endpoint, { headers: { authorization: 'Bearer ' + token },
      redirect: 'error', signal: AbortSignal.timeout(5000) });
    if (!response.ok) {
      const status = [401, 403, 404].includes(response.status) ? 404 : 502;
      throw new RequestError(status, 'Private club Space unavailable');
    }
    return response.json();
  }

  async function readMembership(actor) {
    const result = await query(actor, 'listMembers', { group, q: actor, limit: 100 });
    const member = result.members?.find(row => row.actor?.did === actor);
    if (!member || !Array.isArray(member.roles)) return;
    return { did: actor, roles: member.roles.map(({ role }) => role).filter(role => typeof role === 'string') };
  }

  const collections = discussion ? [clubProgressCollection, clubResponseCollection, clubSuggestionCollection, policyCollection] : [groupListCollection, groupListItemCollection, ...(readAgenda && !rehearsal ? [agendaCollection, calendarEvent] : []),
    ...(readDiscussion && !rehearsal ? [clubProgressCollection, clubResponseCollection, policyCollection] : [])];
  const reader = {
    async membership({ actor, group: target }) {
      if (target !== group || !groupDid.test(actor ?? '')) return;
      if (!membershipTtl) return readMembership(actor);
      const key = `${host.origin} ${group} ${actor}`;
      const cached = memberships.get(key);
      if (cached && cached.until > Date.now()) return cached.value;
      const value = await readMembership(actor);
      if (memberships.size > 5000) memberships.clear();
      if (value) memberships.set(key, { value, until: Date.now() + membershipTtl });
      return value;
    },
    // Current member DIDs, so merged views drop records from people who left.
    async members({ actor, group: target }) {
      if (target !== group || !groupDid.test(actor ?? '')) throw new RequestError(404, 'Group unavailable');
      const dids = [];
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const result = await query(actor, 'listMembers', { group, limit: 100, ...(cursor && { cursor }) });
        if (!Array.isArray(result.members)) throw new RequestError(502, 'Invalid member list');
        dids.push(...result.members.map(row => row.actor?.did).filter(did => groupDid.test(did ?? '')));
        if (!result.cursor) return dids;
        cursor = result.cursor;
      }
      throw new RequestError(502, 'Group Host returned too many pages');
    },
    async records({ actor, group: target, space: requested, collection, uri, field, equals }) {
      if (target !== group || requested !== space || !groupDid.test(actor ?? '')
        || !collections.includes(collection)) {
        throw new RequestError(404, 'Private club Space unavailable');
      }
      const records = [];
      let cursor;
      for (let page = 0; page < 10; page += 1) {
        const result = await query(actor, 'listSpaceRecords', { group, space, collection, limit: 100,
          ...(uri && { uri }), ...((field === 'list' || field === 'section') && { field, equals }), ...(cursor && { cursor }) });
        if (!Array.isArray(result.records)) throw new RequestError(502, 'Invalid private Space response');
        records.push(...result.records);
        if (!result.cursor) return records;
        cursor = result.cursor;
      }
      throw new RequestError(502, 'Group Host returned too many pages');
    },
    async canWriteSpace({ actor, group: target, space: requested, collection }) {
      if (!(readDiscussion || discussion) || rehearsal || target !== group || requested !== space
        || ![clubProgressCollection, clubResponseCollection, ...(discussion ? [clubSuggestionCollection] : [])].includes(collection)) return false;
      const member = await reader.membership({ actor, group: target });
      if (!member) return false;
      const uri = `${space}/${group}/${policyCollection}/self`;
      const rows = await reader.records({ actor, group, space, collection: policyCollection, uri });
      const record = rows.find(row => row.repo === group && row.uri === uri && row.value?.$type === policyCollection);
      const policy = record?.value.policy;
      if (policy?.$type !== 'org.atgrp.policy' || policy.publicRead !== false || !Array.isArray(policy.grants)) return false;
      return policy.grants.some(grant => grant?.write === true && member.roles.includes(grant.role));
    },
  };
  return reader;
}
