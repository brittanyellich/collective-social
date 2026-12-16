import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { containerEnv, issuerConfig, issuerSecrets } from '../src/issuer-config.mjs';
import { createPilotIssuer } from '../src/pilot-issuer.mjs';
import { oauthStore } from '../src/oauth-store.mjs';
import { generateIssuerSecrets } from '../scripts/generate-issuer-secrets.mjs';

const committed = JSON.parse(readFileSync(new URL('../config/issuer.json', import.meta.url), 'utf8'));

test('the committed issuer config has no secrets and boots with generated ones', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-config-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const secrets = generateIssuerSecrets();
  assert.deepEqual(Object.keys(secrets).sort(), Object.keys(issuerSecrets).sort());
  const { d1, ...local } = committed;
  assert.ok(d1.database);
  const config = issuerConfig({ ...local, filename: join(directory, 'issuer.sqlite') }, secrets);
  assert.equal(config.introspection.client_id, 'collective-mcp-verifier');
  assert.equal(config.introspection.client_secret, secrets.ISSUER_INTROSPECTION_SECRET);
  assert.equal(Buffer.from(config.storageKey, 'base64').length, 32);
  const issuer = await createPilotIssuer(config);
  try {
    assert.match(issuer.clientMetadata.scope, /group\.suggestion&action=delete/);
    assert.equal(issuer.club.suggestionWrites.length, 2);
    assert.ok(issuer.browser.club.suggestions);
  } finally {
    await issuer.close();
  }
});

test('secrets are refused in the committed file and required from the environment', () => {
  const secrets = generateIssuerSecrets();
  assert.throws(() => issuerConfig({ ...committed, storageKey: 'x' }, secrets), /storageKey/);
  assert.throws(() => issuerConfig({ ...committed, introspection: { client_id: 'a', client_secret: 'b' } }, secrets), /client_secret/);
  const { GROUPS_SERVICE_KEY, ...partial } = secrets;
  assert.throws(() => issuerConfig(committed, partial), /GROUPS_SERVICE_KEY/);
  assert.throws(() => issuerConfig(committed, { ...secrets, ISSUER_JWKS: 'nope' }), /ISSUER_JWKS must be JSON/);
  const withClient = issuerConfig(committed, { ...secrets, ISSUER_CLIENT_SECRETS: JSON.stringify({ 'collective-mcp-pilot': 's' }) });
  assert.equal(withClient.clients[0].client_secret, 's');
});

test('the container gets the committed config path and each secret', () => {
  const env = containerEnv({ ...generateIssuerSecrets(), ISSUER_D1_TOKEN: 'd1', ISSUER_CONFIG_JSON: 'legacy', OTHER: 'x' });
  assert.equal(env.COLLECTIVE_ISSUER_PUBLIC_CONFIG, '/app/config/issuer.json');
  assert.equal(env.COLLECTIVE_ISSUER_D1_TOKEN, 'd1');
  assert.equal(env.OTHER, undefined);
  assert.equal(env.ISSUER_CONFIG_JSON, undefined);
  assert.ok(env.ISSUER_PDS_KEYSET);
});

test('rows written under an old storage key read as absent', async () => {
  const rows = new Map();
  const storage = { get: async key => rows.get(key), put: async (key, value) => rows.set(key, value), delete: async key => rows.delete(key),
    take: async key => { const row = rows.get(key); rows.delete(key); return row; } };
  const old = oauthStore({ storage, secret: new Uint8Array(32).fill(1), clientId: 'c', kind: 'browser-session' });
  await old.set('id', { actor: 'did:plc:x' });
  const fresh = oauthStore({ storage, secret: new Uint8Array(32).fill(2), clientId: 'c', kind: 'browser-session' });
  assert.equal(await fresh.get('id'), undefined);
  await fresh.set('id', { actor: 'did:plc:y' });
  assert.deepEqual(await fresh.get('id'), { actor: 'did:plc:y' });
});
