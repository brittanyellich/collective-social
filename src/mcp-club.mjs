import { clubSpaceReader } from './club-space-reader.mjs';
import { requestScopedClients, scopedPdsSessions } from './issuer-pds-sessions.mjs';
import { pdsServiceAuth } from './pds-service-auth.mjs';
import { spaceClubAgenda } from './space-club-agenda.mjs';
import { spaceClubDiscussion } from './space-club-discussion.mjs';
import { spaceClubDiscussionWriter } from './space-club-discussion-write.mjs';
import { spaceClubSuggestions } from './space-club-suggestions.mjs';
import { RequestError } from './state.mjs';

// MCP club reads for one pinned club group. Building a call's readers makes no
// network request: the member's session is restored, and service tokens minted, only
// when an authorized read runs, after its live membership check.
export function mcpClubServices({ group, host, schedule, audiences, fetch, clientFor, readBook, catalogBook,
  discussion = false, discussionWrite = false, suggestions = false, tokens = new Map() }) {
  // Public, cid-pinned BookHive editions only. Membership and Space records are never cached.
  const bookCache = new Map();
  // Each MCP call gets fresh readers: the member's session is restored once for the
  // call and its live membership read once, then shared by that call's reads. Service
  // tokens are keyed by actor, audience and method, reused only after each call's own
  // live session and scope checks.
  const callReaders = actor => {
    const clients = requestScopedClients(clientFor);
    const credential = pdsServiceAuth({ oauthClient: scopedPdsSessions({ clientFor: clients }), audiences,
      readMembers: true, readClubSpace: true, tokens });
    const shared = new Map();
    const agendaReader = clubSpaceReader({ group, host, schedule, readAgenda: true, fetch, credential });
    const membership = input => {
      if (input?.actor !== actor) return agendaReader.membership(input);
      if (!shared.has(input.group)) shared.set(input.group, agendaReader.membership(input));
      return shared.get(input.group);
    };
    const agenda = { ...agendaReader, membership };
    const members = (discussion || suggestions)
      && { ...clubSpaceReader({ group, host, discussion: true, fetch, credential }), membership };
    return { agenda, members, session: () => clients('club').restore(actor) };
  };
  const readAgendaFor = (actor, readers) => target => {
    if (target !== group) throw new RequestError(404, 'Group unavailable');
    return spaceClubAgenda({ actor, ...readers.agenda, schedule, readBook, cache: bookCache })(target);
  };
  const clubAgenda = ({ actor, group: target }) => readAgendaFor(actor, callReaders(actor))(target);
  const clubSuggestions = suggestions ? async ({ actor }) => {
    const readers = callReaders(actor);
    let pending;
    // Restored only when a write asks for it.
    const session = { then: (resolve, reject) => (pending ??= readers.session().catch(() => undefined)).then(resolve, reject) };
    return spaceClubSuggestions({ actor, group, ...readers.members, catalogBook, session });
  } : undefined;
  // Per call: the thread rechecks live membership, and writes recheck the
  // member's own PDS grant and the discussion Space policy.
  const clubDiscussion = discussion ? ({ actor }) => {
    const readers = callReaders(actor);
    const readAgenda = readAgendaFor(actor, readers);
    const thread = (target, section) => {
      if (target !== group) throw new RequestError(404, 'Group unavailable');
      return spaceClubDiscussion({ actor, readAgenda, ...readers.members, discussion: true })(target, section);
    };
    if (!discussionWrite) return { thread };
    const writer = async () => spaceClubDiscussionWriter({ actor, session: await readers.session()
        .catch(() => { throw new RequestError(403, 'Member Space approval is required'); }),
      ...readers.members, discussion: true, readThread: thread });
    return { thread,
      post: async (target, section, input) => (await writer()).post(target, section, input),
      finishSection: async (target, section) => (await writer()).finishSection(target, section) };
  } : undefined;
  return { clubAgenda, clubDiscussion, clubSuggestions };
}
