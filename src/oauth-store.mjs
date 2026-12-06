const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Storage implements the Durable Object storage get/put/delete interface.
// Run SDK refresh and storage use under the SDK's per-session request lock.
export function oauthStore({ storage, secret, clientId, kind, now = Date.now }) {
  if (!(secret instanceof Uint8Array) || secret.length !== 32 || !clientId
    || !['mcp-pds-session', 'mcp-pds-state'].includes(kind)) throw new TypeError('Invalid OAuth store config');
  const encryptionKey = crypto.subtle.importKey('raw', secret, 'AES-GCM', false, ['encrypt', 'decrypt']);
  const namespace = JSON.stringify([1, clientId, kind]);
  const expires = kind === 'mcp-pds-state';
  const storageKey = (id) => JSON.stringify([namespace, id]);
  const parameters = (key, iv) => ({ name: 'AES-GCM', iv, additionalData: encoder.encode(key) });

  return {
    async set(id, value) {
      const key = storageKey(id);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const clear = encoder.encode(JSON.stringify({ value, ...(expires && { until: now() + 600_000 }) }));
      const ciphertext = await crypto.subtle.encrypt(parameters(key, iv), await encryptionKey, clear);
      await storage.put(key, { iv, ciphertext });
    },
    async get(id) {
      const key = storageKey(id);
      const row = await storage.get(key);
      if (!row) return;
      const clear = await crypto.subtle.decrypt(parameters(key, row.iv), await encryptionKey, row.ciphertext);
      const { value, until } = JSON.parse(decoder.decode(clear));
      if (!expires || until > now()) return value;
    },
    async del(id) {
      await storage.delete(storageKey(id));
    },
  };
}
