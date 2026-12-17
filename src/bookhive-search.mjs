import { readJson, upstreamFetch } from './upstream.mjs';
import { coverUrl } from './book-cover.mjs';

// BookHive's public catalog search. Only the query leaves our origin; covers are
// served through our own /covers proxy, never from the catalog's image hosts.
const searchUrl = 'https://bookhive.buzz/xrpc/buzz.bookhive.searchBooks';
const hiveId = /^bk_[A-Za-z0-9_-]{1,128}$/;
const text = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : '';

export function bookQuery(value) {
  const query = String(value ?? '').trim().replace(/\s+/g, ' ');
  return query.length >= 2 && query.length <= 100 && !/[\u0000-\u001f]/.test(query) ? query : undefined;
}

export async function searchBooks(value, { fetch = globalThis.fetch } = {}) {
  const query = bookQuery(value);
  if (!query) return [];
  const body = await readJson(await upstreamFetch(fetch, `${searchUrl}?${new URLSearchParams({ q: query, limit: '12' })}`), 512_000);
  if (!Array.isArray(body?.books)) throw new Error('Book search unavailable');
  const seen = new Set();
  return body.books.flatMap(book => {
    if (!hiveId.test(book?.id ?? '') || seen.has(book.id) || !text(book.title, 1)) return [];
    seen.add(book.id);
    return [{ hiveId: book.id, title: text(book.title, 300), authors: text(book.authors, 300), cover: coverUrl(book.id) }];
  }).slice(0, 12);
}
