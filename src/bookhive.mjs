export const bookType = 'buzz.bookhive.book';
export const reading = 'buzz.bookhive.defs#reading';
export const shelfType = 'social.popfeed.feed.list';
export const itemType = 'social.popfeed.feed.listItem';

export function bookHiveUrl(hiveId) {
  if (typeof hiveId !== 'string' || !/^bk_[A-Za-z0-9_-]{1,128}$/.test(hiveId)) return undefined;
  return `https://bookhive.buzz/books/${hiveId}`;
}

export function bookReference(uri) {
  const match = /^at:\/\/(did:[a-z0-9]+:[A-Za-z0-9.:%_-]+)\/buzz\.bookhive\.book\/([A-Za-z0-9._~:-]{1,128})$/.exec(uri);
  if (!match || ['.', '..'].includes(match[2])) throw new Error('Expected a DID-based BookHive book record URI');
  return { repo: match[1], rkey: match[2] };
}

export function shelfView(books, lists, items) {
  const identity = new Map();
  for (const book of books) {
    if (book.value.$type !== bookType) continue;
    const { identifiers, hiveId } = book.value;
    for (const [key, id] of Object.entries({ ...identifiers, hiveId })) {
      if (id && ['hiveId', 'isbn10', 'isbn13'].includes(key)) identity.set(`${key}:${id}`, book);
    }
  }
  return lists.filter((entry) => entry.value.$type === shelfType).map((list) => {
    const matched = items.filter(({ value }) => value.$type === itemType
      && value.creativeWorkType === 'book' && value.listUri === list.uri);
    const resolved = matched.map(({ value }) => {
      for (const key of ['hiveId', 'isbn13', 'isbn10']) {
        const book = identity.get(`${key}:${value.identifiers?.[key]}`);
        if (book) return book;
      }
      return undefined;
    });
    const unmatched = matched.flatMap(({ value }, index) => (resolved[index] ? [] : [{
      title: value.title || 'Unresolved book', author: value.mainCredit,
    }]));
    return { name: list.value.name, uri: list.uri, books: [...new Set(resolved.filter(Boolean))], unmatched };
  });
}

export function bookReview(value, stars, review) {
  if (value.$type !== bookType
      || (stars !== undefined && (!Number.isInteger(stars) || stars < 1 || stars > 10))
      || typeof review !== 'string' || review.length > 15_000) {
    throw new Error('Invalid BookHive rating or review');
  }
  const { stars: _oldStars, review: _oldReview, ...record } = value;
  return { ...record, ...(stars !== undefined && { stars }), ...(review && { review }) };
}

// The caller supplies the PDS verified for the member DID. Resolve it outside
// this module and apply the deployment's outbound network policy before use.
export function bookHivePds({ repo, pds, fetch: run = fetch }) {
  const origin = new URL(pds);
  if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') {
    throw new Error('Expected a verified HTTPS PDS origin');
  }
  async function call(method, fields) {
    const url = new URL(`/xrpc/com.atproto.repo.${method}`, origin);
    url.search = new URLSearchParams({ ...fields, repo });
    const response = await run(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`BookHive record read failed (${response.status})`);
    return response.json();
  }
  async function collection(nsid) {
    const records = [];
    let cursor;
    for (let page = 0; page < 10; page += 1) {
      const result = await call('listRecords', { collection: nsid, limit: '100', ...(cursor && { cursor }) });
      records.push(...result.records.filter(({ uri, value }) => uri.startsWith(`at://${repo}/${nsid}/`) && value.$type === nsid));
      if (!result.cursor) return { records, truncated: false };
      cursor = result.cursor;
    }
    return { records, truncated: true };
  }
  return {
    async book(uri) {
      const parsed = bookReference(uri);
      if (parsed.repo !== repo) throw new Error('Book reference belongs to a different repository');
      const record = await call('getRecord', { collection: bookType, rkey: parsed.rkey });
      if (record.uri !== uri || record.value.$type !== bookType) throw new Error('Unexpected BookHive record returned');
      return record;
    },
    async books() {
      const { records, truncated } = await collection(bookType);
      return { statuses: records, truncated };
    },
    async shelves() {
      const [books, lists, items] = await Promise.all([bookType, shelfType, itemType].map(collection));
      return { statuses: books.records, shelves: shelfView(books.records, lists.records, items.records),
        truncated: books.truncated || lists.truncated || items.truncated };
    },
  };
}
