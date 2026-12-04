import { readFileSync } from 'node:fs';
import { Lexicons, jsonToLex } from '@atproto/lexicon';
import { bookHivePds, bookReference, bookType, itemType, shelfType } from '../src/bookhive.mjs';

const [uri, pds] = process.argv.slice(2);
if (!uri || !pds) throw new Error('Usage: node scripts/check-bookhive.mjs AT_URI VERIFIED_PDS_ORIGIN');
const lexicons = new Lexicons(['book', 'defs', 'popfeedList', 'popfeedListItem'].map((name) =>
  JSON.parse(readFileSync(new URL(`../lexicons/${name}.json`, import.meta.url)))));
const { repo } = bookReference(uri);
const validated = new Set();
const incompatible = {};
const allowed = new Set([bookType, shelfType, itemType]);
function check(row) {
  const type = row.value?.$type;
  if (!allowed.has(type)) return;
  try {
    lexicons.assertValidRecord(type, jsonToLex(row.value));
    validated.add(type);
  } catch (error) {
    (incompatible[type] ??= []).push(error.message);
  }
}
const client = bookHivePds({ pds, repo, async fetch(url, options) {
  const response = await fetch(url, options);
  if (response.ok) {
    const result = await response.clone().json();
    for (const row of result.records ?? [result]) check(row);
  }
  return response;
} });
const record = await client.book(uri);
lexicons.assertValidRecord(bookType, jsonToLex(record.value));
const { statuses, shelves, truncated } = await client.shelves();
console.log(JSON.stringify({
  record: { uri, cid: record.cid, type: record.value.$type, title: record.value.title },
  validatedRecordTypes: [...validated].sort(),
  incompatible: Object.fromEntries(Object.entries(incompatible).map(([type, errors]) =>
    [type, { count: errors.length, reasons: [...new Set(errors)] }])),
  library: { statusRecords: statuses.length, shelves: shelves.length, truncated },
}, null, 2));
