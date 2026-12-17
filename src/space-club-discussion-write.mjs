import { clubSpaceTarget } from './club-space.mjs';
import { scopeList } from './scope-list.mjs';
import { clubProgressCollection, clubResponseCollection } from './space-club-discussion.mjs';
import { z } from 'zod';
import { retryId } from './group-list.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

const post = z.object({ text: z.string().trim().min(1).max(2000),
  parent: z.string().min(1).max(1200).optional(), spoiler: z.boolean().optional(), requestId: retryId });

export function createDiscussionScope(group, collection, { discussion = false } = {}) {
  const { spaceType, skey } = clubSpaceTarget(group, { discussion });
  return `space:${spaceType}?${new URLSearchParams({ authority: group, skey, collection, action: 'create' })}`;
}

// Member content is written to the member's own PDS. The caller supplies an
// authenticated member session and a fresh membership/Space-policy check.
export function spaceClubDiscussionWriter({ actor, session, canWriteSpace, readThread, records, discussion = false,
  now = () => new Date().toISOString(), diagnose }) {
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
    async function read() {
      const rows = await records({ actor, group, space, collection, uri });
      const previous = rows.find(row => row.uri === uri && row.repo === actor && row.value?.$type === collection);
      if (previous && !equal(previous.value)) throw new RequestError(409, 'Request already belongs to a different response');
      return previous;
    }

    const previous = await read();
    if (previous) {
      await probeWrite({ diagnose, session, records, actor, group, space, collection, key, uri, value, verifiedBy: 'existing' });
      return { uri };
    }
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
        await probeWrite({ diagnose, session, records, actor, group, space, collection, key, uri, value, cid: saved.cid, verifiedBy: 'pds-ack' });
        return { uri };
      }
    }
    if (await read()) {
      await probeWrite({ diagnose, session, records, actor, group, space, collection, key, uri, value, verifiedBy: 'index' });
      return { uri };
    }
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

// Diagnostics only: after a verified write, compare the member's own PDS copy with the
// Group Host index. Counts and booleans only; never bodies, URIs or tokens. Never throws.
async function probeWrite({ diagnose, session, records, actor, group, space, collection, key, uri, value, cid, verifiedBy }) {
  if (!diagnose) return;
  const out = { phase: 'discussion-write', collection, verifiedBy };
  try {
    const query = new URLSearchParams({ space, repo: actor, collection, rkey: key });
    const response = await session.fetchHandler('/xrpc/com.atproto.space.getRecord?' + query, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(3000) });
    out.ownStatus = response.status;
    const own = response.ok ? await response.json().catch(() => null) : null;
    out.ownRecordFound = !!own?.value;
    out.ownUriCanonicalMatch = own?.uri === uri;
    if (cid) out.ownCidMatch = own?.cid === cid;
    out.ownSectionMatch = own?.value?.section === value.section;
  } catch {
    out.ownStatus = 'error';
  }
  try {
    const rows = await records({ actor, group, space, collection, uri });
    out.grainRowsTotal = rows.length;
    out.grainRowFound = rows.some(row => row.uri === uri && row.repo === actor);
    out.grainOwnRows = rows.filter(row => row.repo === actor).length;
  } catch (error) {
    out.grainStatus = error?.status ?? 'error';
  }
  try { diagnose(out); } catch {}
}
