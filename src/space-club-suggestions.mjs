import { z } from 'zod';
import { scopeList } from './scope-list.mjs';
import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { listName, listSource, retryId } from './group-list.mjs';
import { existingAck, writeAck } from './space-club-discussion-write.mjs';
import { RequestError } from './state.mjs';
import { catalogHiveId } from './book-cover.mjs';

export const clubSuggestionCollection = 'app.collectivesocial.group.suggestion';

const record = z.object({ $type: z.literal(clubSuggestionCollection), item: listSource,
  note: z.string().trim().max(500).optional(), createdAt: z.iso.datetime({ offset: true }) });
const input = z.strictObject({ source: listSource, note: z.string().trim().max(500).optional(), requestId: retryId });

// Suggestions live in the discussion Space, in each member's own repo.
export function suggestionScope(group, action) {
  const { spaceType, skey } = clubSpaceTarget(group, { discussion: true });
  return `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection: clubSuggestionCollection, action })}`;
}

const denied = () => new RequestError(403, 'Member Space approval is required');

// The merged Suggestions view: every current member's own suggestion records.
// Writes use the member's own PDS session and recheck the grant, live
// membership and the Space policy on every call.
export function spaceClubSuggestions({ actor, group, session, membership, members, records, canWriteSpace, catalogBook,
  now = () => new Date().toISOString() }) {
  const { space } = clubSpaceTarget(group, { discussion: true });
  const prefix = repo => `${space}/${repo}/${clubSuggestionCollection}/`;

  async function member(target) {
    if (target !== group || !groupDid.test(actor ?? '') || (await membership({ actor, group }))?.did !== actor) {
      throw new RequestError(404, 'Group unavailable');
    }
  }

  async function writer(target, action) {
    await member(target);
    // session may be a pending restore, started alongside the membership read.
    const current = await session;
    if (!current || current.did !== actor) throw denied();
    const token = await current.getTokenInfo();
    if (token.sub !== actor || !scopeList(token.scope).includes(suggestionScope(group, action))
      || !await canWriteSpace({ actor, group, space, collection: clubSuggestionCollection })) throw denied();
  }

  async function own(uri) {
    const rows = await records({ actor, group, space, collection: clubSuggestionCollection, uri });
    return rows.find(row => row.uri === uri && row.repo === actor);
  }

  async function call(method, body) {
    try {
      return await (await session).fetchHandler('/xrpc/com.atproto.space.' + method, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
    } catch {
      // The reader decides whether a write with a lost response landed.
    }
  }

  return {
    async list(target) {
      await member(target);
      const [roster, rows] = await Promise.all([members({ actor, group }),
        records({ actor, group, space, collection: clubSuggestionCollection })]);
      const current = new Set(roster);
      const suggestions = rows.flatMap(row => {
        const parsed = record.safeParse(row.value);
        const key = row.uri?.slice(prefix(row.repo).length);
        if (!current.has(row.repo) || !row.uri?.startsWith(prefix(row.repo)) || !/^[A-Za-z0-9_-]{1,128}$/.test(key ?? '')
          || !parsed.success) return [];
        const { item, note, createdAt } = parsed.data;
        return [{ ref: row.uri, actor: row.repo, item, ...(note && { note }), createdAt, mine: row.repo === actor }];
      }).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      // Catalog titles and authors for display, read from the catalog itself. A miss
      // still shows the suggestion, just without its title.
      if (catalogBook) await Promise.all(suggestions.map(async row => {
        const hiveId = row.item.kind === 'book' && catalogHiveId(row.item.uri);
        const book = hiveId && await catalogBook(hiveId).catch(() => undefined);
        if (book) row.book = { hiveId, title: book.title, authors: book.authors };
        else if (hiveId) row.book = { hiveId };
      }));
      return { suggestions };
    },
    async suggest(target, value) {
      const { source, note, requestId } = input.parse(value);
      if (source.kind === 'link') listName.parse(source.title);
      await writer(target, 'create');
      const hiveId = source.kind === 'book' && catalogHiveId(source.uri);
      if (hiveId && !(await catalogBook?.(hiveId).catch(() => {
        throw new RequestError(502, 'Book catalog unavailable');
      }))) throw new RequestError(404, 'Book unavailable');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([group, requestId])));
      const rkey = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, '0')).join('');
      const uri = prefix(actor) + rkey;
      const same = row => JSON.stringify(row.value.item) === JSON.stringify(source) && (row.value.note ?? undefined) === (note || undefined);
      const existing = await own(uri);
      if (existing) {
        if (!same(existing)) throw new RequestError(409, 'Request already belongs to a different suggestion');
        return existingAck(existing);
      }
      const response = await call('createRecord', { repo: actor, space, collection: clubSuggestionCollection, rkey,
        record: { $type: clubSuggestionCollection, item: source, ...(note && { note }), createdAt: now() } });
      const saved = response?.ok && await response.json().catch(() => null);
      if (saved?.uri === uri && typeof saved.cid === 'string' && saved.cid) {
        return writeAck({ uri, cid: saved.cid, verify: async () => {
          const row = await own(uri);
          return row && same(row) ? row : undefined;
        } });
      }
      const listed = await own(uri);
      if (listed && same(listed)) return existingAck(listed);
      throw new RequestError([401, 403].includes(response?.status) ? 403 : 502, 'Could not verify the suggestion');
    },
    async withdraw(target, ref) {
      if (typeof ref !== 'string' || !ref.startsWith(prefix(actor)) || !/^[A-Za-z0-9_-]{1,128}$/.test(ref.slice(prefix(actor).length))) {
        throw new RequestError(404, 'Suggestion unavailable');
      }
      await writer(target, 'delete');
      // Always asked of the member's own PDS: the group index can lag, so its
      // absence proves nothing. space.deleteRecord is idempotent and its documented
      // output is an empty object whether or not the record existed, so only that counts.
      const response = await call('deleteRecord', { repo: actor, space, collection: clubSuggestionCollection, rkey: ref.split('/').at(-1) });
      const ack = response?.ok && await response.json().catch(() => null);
      if (ack?.constructor === Object && Object.keys(ack).length === 0) return { withdrawn: true };
      throw new RequestError([401, 403].includes(response?.status) ? 403 : 502, 'Could not verify the withdrawal');
    },
  };
}
