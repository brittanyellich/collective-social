import { clubSpaceTarget } from './club-space.mjs';
import { scopeList } from './scope-list.mjs';
import { clubProgressCollection, clubResponseCollection } from './space-club-discussion.mjs';
import { z } from 'zod';
import { retryId } from './group-list.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

const post = z.object({ text: z.string().trim().min(1).max(2000),
  parent: z.string().min(1).max(1200).optional(), spoiler: z.boolean().optional(), requestId: retryId });

const messages = {
  confirmed: 'Saved to your PDS and visible in the club index you read from.',
  not_yet_visible: "Saved to your PDS; the club index hasn't shown it yet. Don't repeat the write: re-read later, and reuse the same requestId if you retry.",
  unknown: "Saved to your PDS; the club index could not be checked. Don't repeat the write: re-read later, and reuse the same requestId if you retry.",
};

// The outcome of one member write. `saved` is the PDS acknowledgement (or, with
// `existing`, a record already in the club index). `clubIndex` comes from exactly one
// read by exact URI: confirmed only when that row carries the acknowledged cid, and
// unknown, never absent, when the read itself fails.
export async function writeAck({ uri, cid, verify }) {
  let clubIndex = 'unknown';
  try {
    const row = await verify();
    clubIndex = row?.uri === uri && row.cid === cid ? 'confirmed' : 'not_yet_visible';
  } catch {
    // A failed read proves nothing about the index.
  }
  return { uri, cid, saved: true, clubIndex, message: messages[clubIndex] };
}

export const existingAck = row => ({ uri: row.uri, ...(typeof row.cid === 'string' && { cid: row.cid }), saved: true,
  existing: true, clubIndex: 'confirmed', message: 'Already saved and visible in the club index you read from; nothing new was written.' });

export function createDiscussionScope(group, collection, { discussion = false } = {}) {
  const { spaceType, skey } = clubSpaceTarget(group, { discussion });
  return `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection, action: 'create' })}`;
}

// Member content is written to the member's own PDS. The caller supplies an
// authenticated member session and a fresh membership/Space-policy check.
export function spaceClubDiscussionWriter({ actor, session, canWriteSpace, readThread, records, discussion = false,
  now = () => new Date().toISOString() }) {
  async function create(group, collection, key, value, equal) {
    const { space } = clubSpaceTarget(group, { discussion });
    if (!groupDid.test(actor ?? '') || session.did !== actor) throw new RequestError(403, 'Member Space approval is required');
    const token = await session.getTokenInfo();
    const required = createDiscussionScope(group, collection, { discussion });
    if (token.sub !== actor || !scopeList(token.scope).includes(required)
      || !await canWriteSpace({ actor, group, space, collection })) {
      throw new RequestError(403, 'Member Space approval is required');
    }
    const uri = `${space}/${actor}/${collection}/${key}`;
    const rows = list => list.find(row => row.uri === uri && row.repo === actor && row.value?.$type === collection && equal(row.value));
    async function read() {
      const found = await records({ actor, group, space, collection, uri });
      const previous = found.find(row => row.uri === uri && row.repo === actor && row.value?.$type === collection);
      if (previous && !equal(previous.value)) throw new RequestError(409, 'Request already belongs to a different response');
      return previous;
    }

    const previous = await read();
    if (previous) return existingAck(previous);
    let response;
    try {
      response = await session.fetchHandler('/xrpc/com.atproto.space.createRecord', {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repo: actor, space, collection, rkey: key, record: value }),
      });
    } catch {
      // Check the reader after a lost response without attempting a replacement.
    }
    if (response?.ok) {
      const saved = await response.json().catch(() => null);
      if (saved?.uri === uri && typeof saved.cid === 'string' && saved.cid) {
        return writeAck({ uri, cid: saved.cid, verify: async () => rows(await records({ actor, group, space, collection, uri })) });
      }
    }
    // A lost or unusable ack: this read is the one verification read.
    const landed = await read();
    if (landed) return existingAck(landed);
    throw new RequestError([401, 403].includes(response?.status) ? 403 : 502, 'Could not verify the member Space write');
  }

  return {
    async finishSection(group, section) {
      await readThread(group, section);
      const result = await create(group, clubProgressCollection, section, {
        $type: clubProgressCollection, section, finished: true, updatedAt: now(),
      }, value => value.section === section && value.finished === true);
      return { ...result, finished: true };
    },
    async post(group, section, input) {
      const { text, parent, spoiler, requestId } = post.parse(input);
      const thread = await readThread(group, section);
      if (parent && !thread.posts.some(row => row.ref === parent && !row.parent)) {
        throw new RequestError(404, 'Response unavailable');
      }
      const key = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
        new TextEncoder().encode(JSON.stringify([section, requestId])))),
      byte => byte.toString(16).padStart(2, '0')).join('');
      return create(group, clubResponseCollection, key, {
        $type: clubResponseCollection, section, text, createdAt: now(), ...(parent && { parent }), ...(spoiler && { spoiler }),
      }, value => value.section === section && value.text === text && value.parent === parent && !!value.spoiler === !!spoiler);
    },
  };
}
