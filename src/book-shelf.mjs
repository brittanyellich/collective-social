import { bookType } from './bookhive.mjs';
import { scopeList } from './scope-list.mjs';
import { bookShelfScope } from './pds-service-auth.mjs';
import { RequestError } from './state.mjs';

export const shelfStatuses = ['reading', 'wantToRead', 'finished', 'abandoned'];
export const hiveIdPattern = /^bk_[A-Za-z0-9_-]{1,128}$/;

export function shelfIntent(fields) {
  const hiveId = fields?.hiveId;
  const status = fields?.status;
  if (typeof hiveId !== 'string' || !hiveIdPattern.test(hiveId) || !shelfStatuses.includes(status)) return;
  return { hiveId, status };
}

export async function canWriteShelf(session, actor) {
  if (!session || session.did !== actor) return false;
  const token = await session.getTokenInfo();
  return token.sub === actor && scopeList(token.scope).includes(bookShelfScope);
}

// Adds a catalog book to the reader's own BookHive library, or moves the book they
// already have to another shelf. Title and authors always come from the catalog.
// Retries are safe: the library is reread before any create, and a move swaps on
// the record CID it read.
export async function addToShelf({ actor, session, intent, catalogBook, now = () => new Date().toISOString() }) {
  const { hiveId, status } = shelfIntent(intent) ?? {};
  if (!hiveId) throw new RequestError(400, 'Choose a book and a shelf');
  if (!await canWriteShelf(session, actor)) throw new RequestError(403, 'BookHive shelf access is required');
  const book = await catalogBook(hiveId);
  if (!book) throw new RequestError(404, 'Book unavailable');
  const value = `buzz.bookhive.defs#${status}`;

  async function xrpc(method, init) {
    const response = await session.fetchHandler('/xrpc/com.atproto.repo.' + method, {
      redirect: 'error', signal: AbortSignal.timeout(8000), ...init });
    return response;
  }
  async function existing() {
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const response = await xrpc('listRecords?' + new URLSearchParams({ repo: actor, collection: bookType, limit: '100',
        ...(cursor && { cursor }) }), { method: 'GET' });
      if (!response.ok) throw new RequestError(502, 'BookHive library unavailable');
      const result = await response.json();
      const match = result.records?.find(row => row?.uri?.startsWith(`at://${actor}/${bookType}/`)
        && row.value?.$type === bookType && row.value.hiveId === hiveId);
      if (match) return match;
      if (!result.cursor) return;
      cursor = result.cursor;
    }
    throw new RequestError(409, 'BookHive library is too large to check for this book');
  }
  const post = (method, body) => xrpc(method, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ repo: actor, collection: bookType, ...body }) }).catch(() => undefined);

  const found = await existing();
  if (found) {
    if (found.value.status === value) return { action: 'unchanged', uri: found.uri, title: book.title };
    const rkey = found.uri.split('/').at(-1);
    const response = await post('putRecord', { rkey, swapRecord: found.cid, record: { ...found.value, status: value } });
    if (response?.ok) return { action: 'moved', uri: found.uri, title: book.title };
    const after = await existing();
    if (after?.value.status === value) return { action: 'moved', uri: after.uri, title: book.title };
    throw new RequestError(response?.status === 409 || response?.status === 400 ? 409 : 502, 'Could not move the book');
  }
  const response = await post('createRecord', { record: { $type: bookType, title: book.title, authors: book.authors,
    hiveId, status: value, createdAt: now() } });
  if (response?.ok) return { action: 'created', uri: (await response.json().catch(() => ({}))).uri, title: book.title };
  const after = await existing();
  if (after) return { action: 'created', uri: after.uri, title: book.title };
  throw new RequestError([401, 403].includes(response?.status) ? 403 : 502, 'Could not add the book');
}
