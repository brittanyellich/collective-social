import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openIssuerGrants } from '../src/issuer-grants.mjs';

test('issuer grants persist and revoke the related tokens after reopening', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-grants-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'private.sqlite');
  let now = 30_000;
  const config = { filename, issuer: 'https://issuer.test',
    secret: crypto.getRandomValues(new Uint8Array(32)), now: () => now };
  const first = openIssuerGrants(config);
  try {
    const token = new first.Adapter('AccessToken');
    await token.upsert('opaque-token-fixture', { grantId: 'mcp-grant', secret: 'issuer-payload-fixture' }, 60);
    await token.upsert('browser-token', { grantId: 'browser-grant' }, 60);
    await new first.Adapter('RefreshToken').upsert('mcp-refresh', { grantId: 'mcp-grant' }, 60);
    const code = new first.Adapter('AuthorizationCode');
    await code.upsert('mcp-code', { grantId: 'mcp-grant' }, 60);
    await code.consume('mcp-code');
    await new first.Adapter('Session').upsert('session-id', { uid: 'session-uid' }, 1);
  } finally { first.close(); }
  const bytes = readFileSync(filename);
  assert.equal(bytes.includes('opaque-token-fixture'), false);
  assert.equal(bytes.includes('issuer-payload-fixture'), false);

  const reopened = openIssuerGrants(config);
  try {
    const access = new reopened.Adapter('AccessToken');
    const code = new reopened.Adapter('AuthorizationCode');
    const session = new reopened.Adapter('Session');
    assert.equal((await access.find('opaque-token-fixture')).secret, 'issuer-payload-fixture');
    assert.equal((await code.find('mcp-code')).consumed, 30);
    assert.deepEqual(await session.findByUid('session-uid'), { uid: 'session-uid' });
    now += 1000;
    assert.equal(await session.findByUid('session-uid'), undefined);
    assert.equal(reopened.prune().changes, 1);
    await code.revokeByGrantId('mcp-grant');
    assert.equal(await access.find('opaque-token-fixture'), undefined);
    assert.equal(await code.find('mcp-code'), undefined);
    assert.equal(await new reopened.Adapter('RefreshToken').find('mcp-refresh'), undefined);
    assert.deepEqual(await access.find('browser-token'), { grantId: 'browser-grant' });
  } finally { reopened.close(); }
});
