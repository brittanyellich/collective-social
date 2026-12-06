import { openPrivateIssuerDb } from './issuer-storage.mjs';
import { groupDid } from './group-directory.mjs';

export const declaration = 'org.atgrp.declaration';
const samples = 'https://ufos-api.microcosm.blue/records';
const identity = 'https://slingshot.microcosm.blue/xrpc/com.bad-example.identity.resolveMiniDoc';
const stream = 'wss://jetstream.us-east.bsky.network/xrpc/network.bsky.jetstream.subscribeEvents';
const eventType = 'network.bsky.jetstream.subscribeEvents#';
const isDeclaration = (record) => record?.$type === declaration;

function subscribeUrl(cursor) {
  const url = new URL(stream);
  url.searchParams.append('collections', declaration);
  url.searchParams.append('kinds', 'commit');
  url.searchParams.append('kinds', 'account');
  if (cursor !== undefined) url.searchParams.set('cursor', cursor);
  return url;
}

export function openGroupIndex(filename, { fetch = globalThis.fetch } = {}) {
  const db = openPrivateIssuerDb(filename);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS public_group_candidates (
      did TEXT PRIMARY KEY, declared INTEGER, active INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE TABLE IF NOT EXISTS public_group_stream (
      source TEXT PRIMARY KEY, cursor INTEGER NOT NULL
    ) STRICT;
  `);
  const seed = db.prepare(`
    INSERT INTO public_group_candidates (did, declared) VALUES (?, 1)
    ON CONFLICT(did) DO UPDATE SET declared = 1 WHERE declared IS NULL
  `);
  const declare = db.prepare(`
    INSERT INTO public_group_candidates (did, declared) VALUES (?, ?)
    ON CONFLICT(did) DO UPDATE SET declared = excluded.declared
  `);
  const updateAccount = db.prepare('UPDATE public_group_candidates SET active = ? WHERE did = ?');
  const getCursor = db.prepare('SELECT cursor FROM public_group_stream WHERE source = ?');
  const setCursor = db.prepare(`
    INSERT INTO public_group_stream VALUES (?, ?) ON CONFLICT(source) DO UPDATE SET cursor = excluded.cursor
  `);
  const list = db.prepare(`
    SELECT did FROM public_group_candidates WHERE declared = 1 AND active = 1 AND did > ?
    ORDER BY did LIMIT ?
  `);
  const has = db.prepare('SELECT 1 FROM public_group_candidates WHERE did = ? AND declared = 1 AND active = 1');
  const cursor = () => getCursor.get(stream)?.cursor;
  function transact(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    cursor,
    subscription: () => subscribeUrl(cursor()),
    apply(frame) {
      const event = frame?.$type === 'message' ? frame.payload : undefined;
      if (!event || !Number.isSafeInteger(event.seq) || event.seq < 0 || !groupDid.test(event.did)) return;
      transact(() => {
        if (event.seq <= (cursor() ?? -1)) return;
        if (event.$type === eventType + 'commit' && event.collection === declaration && event.rkey === 'self') {
          const { operation, record } = event;
          if (operation === 'delete') declare.run(event.did, 0);
          if (operation === 'create' || operation === 'update') declare.run(event.did, Number(isDeclaration(record)));
        } else if (event.$type === eventType + 'account' && typeof event.active === 'boolean') {
          updateAccount.run(Number(event.active), event.did);
        }
        setCursor.run(stream, event.seq);
      });
    },
    async seed() {
      const url = new URL(samples);
      url.searchParams.set('collection', declaration);
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('Microcosm declaration samples unavailable');
      const records = await response.json();
      return transact(() => {
        let accepted = 0;
        for (const row of records) {
          if (row.collection === declaration && row.rkey === 'self' && groupDid.test(row.did) && isDeclaration(row.record)) {
            accepted += seed.run(row.did).changes;
          }
        }
        return accepted;
      });
    },
    candidates(after = '', limit = 30) {
      const rows = list.all(after, limit + 1);
      return { dids: rows.slice(0, limit).map(row => row.did),
        nextCursor: rows.length > limit ? rows[limit - 1].did : undefined };
    },
    async hostFor(did, hosts) {
      if (!has.get(did)) return;
      const url = new URL(identity);
      url.searchParams.set('identifier', did);
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Group identity unavailable');
      const result = await response.json();
      const pds = URL.parse(result.pds);
      if (result.did !== did || pds?.protocol !== 'https:' || pds.username || pds.password
        || pds.href !== pds.origin + '/') return;
      return hosts.find(host => host.origin === pds.origin);
    },
    close: () => db.close(),
  };
}

export function syncGroupIndex(index, { warn = () => {}, Socket = WebSocket } = {}) {
  let stopped = false;
  let connection;
  let retry;
  let delay = 1000;
  function connect() {
    if (stopped) return;
    connection = new Socket(index.subscription(), 'xrpc.v1.json');
    connection.addEventListener('message', ({ data }) => {
      if (stopped) return;
      try {
        const frame = JSON.parse(data);
        if (frame.$type === 'error') {
          warn('Group declaration stream rejected the request');
          connection.close();
          return;
        }
        index.apply(frame);
        delay = 1000;
      } catch {
        warn('Group declaration stream could not save an event');
        connection.close();
      }
    });
    connection.addEventListener('error', () => warn('Group declaration stream unavailable'));
    connection.addEventListener('close', () => {
      if (stopped) return;
      retry = setTimeout(connect, delay).unref();
      delay = Math.min(delay * 2, 60_000);
    });
  }
  connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    connection?.close();
  };
}
