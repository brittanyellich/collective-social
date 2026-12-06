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

export function openIssuerStorage(filename) {
  const db = openPrivateIssuerDb(filename);
  try {
    db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS oauth_state (
        key TEXT PRIMARY KEY,
        value BLOB NOT NULL
      ) STRICT;
    `);
    const read = db.prepare('SELECT value FROM oauth_state WHERE key = ?');
    const put = db.prepare('INSERT INTO oauth_state VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
    const remove = db.prepare('DELETE FROM oauth_state WHERE key = ?');
    const take = db.prepare('DELETE FROM oauth_state WHERE key = ? RETURNING value');
    function decode(row) {
      if (!row) return;
      const { iv, ciphertext } = deserialize(row.value);
      return { iv: new Uint8Array(iv), ciphertext: new Uint8Array(ciphertext) };
    }
    return {
      get: (key) => decode(read.get(key)),
      put: (key, { iv, ciphertext }) => put.run(key, serialize({
        iv: new Uint8Array(iv), ciphertext: new Uint8Array(ciphertext),
      })),
      delete: (key) => remove.run(key),
      take: (key) => decode(take.get(key)),
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
