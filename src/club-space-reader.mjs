import { clubProgressCollection, clubResponseCollection } from './space-club-discussion.mjs';
import { agendaCollection } from './space-club-agenda.mjs';
import { calendarEvent } from './club-meeting.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { groupListCollection, groupListItemCollection } from './group-list-records.mjs';
import { RequestError } from './state.mjs';

export function clubSpaceReader({ host, group, credential, fetch, rehearsal = false, readAgenda = false, readDiscussion = false }) {
  const origin = URL.parse(host.origin);
  if (origin?.protocol !== 'https:' || origin.origin !== host.origin) throw new TypeError('Expected a pinned HTTPS Group Host');
  const { space } = clubSpaceTarget(group, { rehearsal });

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

  const collections = [groupListCollection, groupListItemCollection, ...(readAgenda && !rehearsal ? [agendaCollection, calendarEvent] : []),
    ...(readDiscussion && !rehearsal ? [clubProgressCollection, clubResponseCollection] : [])];
  return {
    async membership({ actor, group: target }) {
      if (target !== group || !groupDid.test(actor ?? '')) return;
      const result = await query(actor, 'listMembers', { group, q: actor, limit: 100 });
      const member = result.members?.find(row => row.actor?.did === actor);
      if (!member || !Array.isArray(member.roles)) return;
      return { did: actor, roles: member.roles.map(({ role }) => role).filter(role => typeof role === 'string') };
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
  };
}
