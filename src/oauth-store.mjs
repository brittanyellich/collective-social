const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Storage implements the Durable Object storage get/put/delete interface.
// Run SDK refresh and storage use under the SDK's per-session request lock.
export function oauthStore({ storage, secret, clientId, kind, partition = null, now = Date.now }) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32 || !clientId
    || !['mcp-pds-session', 'mcp-pds-state', 'mcp-pds-consent', 'mcp-pds-completed', 'browser-pds-session', 'browser-pds-state', 'browser-attempt', 'browser-session',
      'club-oauth-state', 'club-oauth-session', 'club-consent', 'club-setup-receipt'].includes(kind)) throw new TypeError('Invalid OAuth store config');
  const encryptionKey = crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const namespace = JSON.stringify(partition === null ? [1, clientId, kind] : [1, clientId, kind, partition]);
  const lifetime = kind === 'browser-session' ? 400 * 86_400_000
    : kind.endsWith('pds-session') || kind === 'club-setup-receipt' ? undefined : 600_000;
  const storageKey = (id) => JSON.stringify([namespace, id]);
  const parameters = (key, iv) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(key) });

  async function open(key, row) {
    if (!row) return;
    let clear;
    try {
      clear = await crypto.subtle.decrypt(parameters(key, row.iv), await encryptionKey, row.ciphertext);
    } catch {
      // Rows written under a previous storage key read as absent and get overwritten.
      return;
    }
    const { value, until } = JSON.parse(decoder.decode(clear));
    if (!lifetime || until > now()) return value;
  }

  return {
    async set(id, value) {
      const key = storageKey(id);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const clear = encoder.encode(JSON.stringify({ value, ...(lifetime && { until: now() + lifetime }) }));
      const ciphertext = await crypto.subtle.encrypt(parameters(key, iv), await encryptionKey, clear);
      await storage.put(key, { iv, ciphertext });
    },
    async get(id) {
      const key = storageKey(id);
      return open(key, await storage.get(key));
    },
    async take(id) {
      const key = storageKey(id);
      const row = storage.take ? await storage.take(key) : await storage.transaction(async (txn) => {
        const saved = await txn.get(key);
        if (saved) await txn.delete(key);
        return saved;
      });
      return open(key, row);
    },
    async del(id) {
      await storage.delete(storageKey(id));
    },
  };
}


// The SDK may try to revoke an existing session before persisting the
// callback result. Scope lookup and deletion as well as writes.
export function subjectSessionStore(store, subject) {
  return {
    get: (id) => id === subject ? store.get(id) : undefined,
    del: (id) => id === subject ? store.del(id) : undefined,
    async set(id, value) {
      if (id !== subject) throw new Error('Unexpected OAuth account');
      await store.set(id, value);
    },
  };
}
