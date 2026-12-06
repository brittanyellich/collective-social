import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openIssuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';

test('encrypted issuer state survives database reopen and can only be consumed once', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-issuer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'issuer.sqlite');
  const config = { clientId: 'https://issuer.test/client.json',
    secret: crypto.getRandomValues(new Uint8Array(32)), kind: 'mcp-pds-completed' };
  const first = openIssuerStorage(filename);
  try {
    await oauthStore({ ...config, storage: first }).set('pending-123', { token: 'plaintext-fixture-secret' });
  } finally {
    first.close();
  }
  assert.equal(readFileSync(filename).includes('plaintext-fixture-secret'), false);
  const second = openIssuerStorage(filename);
  const third = openIssuerStorage(filename);
  try {
    const stores = [second, third].map(storage => oauthStore({ ...config, storage }));
    const results = await Promise.all(stores.map(store => store.take('pending-123')));
    assert.deepEqual(results.filter(Boolean), [{ token: 'plaintext-fixture-secret' }]);
    assert.equal(await stores[0].get('pending-123'), undefined);
  } finally {
    second.close();
    third.close();
  }
});
