import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import { openPrivateIssuerDb } from './issuer-storage.mjs';

export const issuerGrantSchema = `
  CREATE TABLE IF NOT EXISTS issuer_grants (
    model TEXT NOT NULL, key TEXT NOT NULL, payload BLOB NOT NULL,
    grant_id TEXT, uid TEXT, user_code TEXT, expires INTEGER, consumed INTEGER,
    PRIMARY KEY (model, key)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS issuer_grant_members ON issuer_grants (grant_id);
  CREATE INDEX IF NOT EXISTS issuer_grant_uid ON issuer_grants (model, uid);
  CREATE INDEX IF NOT EXISTS issuer_grant_user_code ON issuer_grants (model, user_code);
  CREATE INDEX IF NOT EXISTS issuer_grant_expiry ON issuer_grants (expires);
`;

// Thrown when another request already claimed a one-time artifact.
export class ConsumeConflict extends Error {
  constructor() {
    super('Already consumed');
    this.name = 'ConsumeConflict';
  }
}

export function openIssuerGrants({ filename, database, secret, issuer, now = Date.now }) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32 || !issuer) {
    throw new TypeError('Expected issuer and 32-byte storage secret');
  }
  const payloadKey = Buffer.from(hkdfSync('sha256', secret, issuer, 'collective issuer payload', 32));
  const indexKey = Buffer.from(hkdfSync('sha256', secret, issuer, 'collective issuer index', 32));
  const index = (kind, id) => createHmac('sha256', indexKey).update(JSON.stringify([kind, id])).digest('hex');
  const db = database ?? openPrivateIssuerDb(filename);
  try {
    if (!database) {
      db.exec('PRAGMA busy_timeout = 5000');
      db.exec(issuerGrantSchema);
    }
    const active = '(expires IS NULL OR expires > ?)';
    const find = db.prepare(`SELECT model, key, hex(payload) AS payload, consumed FROM issuer_grants WHERE model = ? AND key = ? AND ${active}`);
    const findUid = db.prepare(`SELECT model, key, hex(payload) AS payload, consumed FROM issuer_grants WHERE model = ? AND uid = ? AND ${active}`);
    const findCode = db.prepare(`SELECT model, key, hex(payload) AS payload, consumed FROM issuer_grants WHERE model = ? AND user_code = ? AND ${active}`);
    // One-time claim: only the request that flips consumed from NULL wins.
    const consume = db.prepare(`UPDATE issuer_grants SET consumed = ? WHERE model = ? AND key = ? AND consumed IS NULL AND ${active}`);
    const release = db.prepare('UPDATE issuer_grants SET consumed = NULL WHERE model = ? AND key = ?');
    const destroy = db.prepare('DELETE FROM issuer_grants WHERE model = ? AND key = ?');
    const revoke = db.prepare('DELETE FROM issuer_grants WHERE grant_id = ?');
    const prune = db.prepare('DELETE FROM issuer_grants WHERE expires <= ?');
    const count = db.prepare(`SELECT count(*) AS n FROM issuer_grants WHERE model = ? AND ${active}`);
    const store = db.prepare(`
      INSERT INTO issuer_grants (model, key, payload, grant_id, uid, user_code, expires, consumed)
      VALUES (?, ?, unhex(?), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''))
      ON CONFLICT (model, key) DO UPDATE SET payload = excluded.payload, grant_id = excluded.grant_id,
        uid = excluded.uid, user_code = excluded.user_code, expires = excluded.expires,
        consumed = COALESCE(issuer_grants.consumed, excluded.consumed)
    `);
    const seconds = () => Math.floor(now() / 1000);
    const aad = (model, key) => Buffer.from(JSON.stringify([issuer, model, key]));

    function decode(row) {
      if (!row) return;
      const bytes = Buffer.from(row.payload, 'hex');
      const decipher = createDecipheriv('aes-256-gcm', payloadKey, bytes.subarray(0, 12));
      decipher.setAAD(aad(row.model, row.key));
      decipher.setAuthTag(bytes.subarray(12, 28));
      const payload = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]));
      if (row.consumed !== null) payload.consumed = row.consumed;
      return payload;
    }

    class Adapter {
      constructor(model) {
        this.model = model;
      }

      async upsert(id, payload, expiresIn) {
        const key = index(this.model, id);
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', payloadKey, iv);
        cipher.setAAD(aad(this.model, key));
        const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload)), cipher.final()]);
        await store.run(this.model, key, Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('hex'),
          payload.grantId ? index('grant', payload.grantId) : '',
          payload.uid ? index('uid', payload.uid) : '',
          payload.userCode ? index('code', payload.userCode) : '',
          Number.isFinite(expiresIn) ? now() + expiresIn * 1000 : '', payload.consumed ?? '');
      }

      async find(id) { return decode(await find.get(this.model, index(this.model, id), now())); }
      async findByUid(uid) { return decode(await findUid.get(this.model, index('uid', uid), now())); }
      async findByUserCode(code) { return decode(await findCode.get(this.model, index('code', code), now())); }
      async consume(id) {
        const result = await consume.run(seconds(), this.model, index(this.model, id), now());
        if (Number(result?.changes) !== 1) throw new ConsumeConflict();
      }
      // Undoes a rotation whose successor could not be stored.
      async release(id) { await release.run(this.model, index(this.model, id)); }
      async destroy(id) { await destroy.run(this.model, index(this.model, id)); }
      async revokeByGrantId(grantId) { await revoke.run(index('grant', grantId)); }
    }

    return { Adapter, prune: () => prune.run(now()), count: async model => Number((await count.get(model, now()))?.n ?? 0), close: () => db.close() };
  } catch (error) {
    db.close();
    throw error;
  }
}
