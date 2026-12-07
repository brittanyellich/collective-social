import { closeSync, constants, fstatSync, openSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { resolve } from 'node:path';
import { deserialize, serialize } from 'node:v8';

// A single issuer process owns this database. Use a private persistent
// volume. The SQLite file contains ciphertext produced by oauthStore.
export function openPrivateIssuerDb(filename) {
  if (typeof filename !== 'string' || !filename || filename === ':memory:') {
    throw new TypeError('Expected a persistent issuer database path');
  }
  const path = resolve(filename);
  const fd = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error('Issuer database must be a private regular file');
  } finally {
    closeSync(fd);
  }

  return new DatabaseSync(path);
}

export const issuerStateSchema = `
  CREATE TABLE IF NOT EXISTS oauth_state (
    key TEXT PRIMARY KEY,
    value BLOB NOT NULL
  ) STRICT
`;

export function openIssuerStorage(filename) {
  const db = openPrivateIssuerDb(filename);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.exec(issuerStateSchema);
    return issuerStorage(db);
  } catch (error) {
    db.close();
    throw error;
  }
}

export function issuerStorage(db) {
  const read = db.prepare('SELECT hex(value) AS value FROM oauth_state WHERE key = ?');
  const put = db.prepare('INSERT INTO oauth_state VALUES (?, unhex(?)) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  const remove = db.prepare('DELETE FROM oauth_state WHERE key = ?');
  const take = db.prepare('DELETE FROM oauth_state WHERE key = ? RETURNING hex(value) AS value');
  function decode(row) {
    if (!row) return;
    const { iv, ciphertext } = deserialize(Buffer.from(row.value, 'hex'));
    return { iv: new Uint8Array(iv), ciphertext: new Uint8Array(ciphertext) };
  }
  return {
    get: async (key) => decode(await read.get(key)),
    put: (key, { iv, ciphertext }) => put.run(key, serialize({
      iv: new Uint8Array(iv), ciphertext: new Uint8Array(ciphertext),
    }).toString('hex')),
    delete: (key) => remove.run(key),
    take: async (key) => decode(await take.get(key)),
    close: () => db.close(),
  };
}
