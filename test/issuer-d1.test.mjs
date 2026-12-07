import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openIssuerD1 } from '../src/issuer-d1.mjs';
import { openIssuerGrants } from '../src/issuer-grants.mjs';
import { issuerStorage } from '../src/issuer-storage.mjs';
import { oauthStore } from '../src/oauth-store.mjs';

test('D1 transport preserves encrypted sessions and revocation across issuer replacement', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-d1-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const filename = join(directory, 'fixture.sqlite');
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const issuer = 'https://issuer.test';
  const fixture = { account: 'a'.repeat(32), database: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', token: 'fixture-token' };

  // Execute the actual SQL against one persistent SQLite database. The
  // transport double models D1's JSON envelope and string parameters.
  async function fetcher(url, { headers, body, redirect }) {
    assert.match(url, /^https:\/\/api\.cloudflare\.com\//);
    assert.equal(headers.authorization, 'Bearer fixture-token');
    assert.equal(redirect, 'error');
    const { sql, params } = JSON.parse(body);
    assert(params.every(param => typeof param === 'string'));
    const db = new DatabaseSync(filename);
    try {
      if (sql.trimStart().startsWith('CREATE TABLE')) {
        db.exec(sql);
        return Response.json({ success: true, result: [{ success: true }] });
      }
      const statement = db.prepare(sql);
      const result = /^(SELECT|.* RETURNING )/is.test(sql.trim()) ?
        { results: statement.all(...params) } : { meta: statement.run(...params) };
      return Response.json({ success: true, result: [{ success: true, ...result }] });
    } finally {
      db.close();
    }
  }

  async function restart() {
    const database = await openIssuerD1(fixture, fetcher);
    const grants = openIssuerGrants({ issuer, secret, database });
    const browser = oauthStore({ storage: issuerStorage(database), secret, clientId: issuer, kind: 'browser-session' });
    return { browser, access: new grants.Adapter('AccessToken'), refresh: new grants.Adapter('RefreshToken') };
  }

  const first = await restart();
  await first.browser.set('session', { actor: 'fixture-member' });
  await first.browser.set('one-time', { code: 'fixture-code' });
  await first.access.upsert('access', { grantId: 'fixture-grant' }, 600);
  await first.refresh.upsert('refresh', { grantId: 'fixture-grant' }, 600);

  assert.equal(readFileSync(filename).includes('fixture-member'), false);
  assert.equal(readFileSync(filename).includes('fixture-grant'), false);

  const second = await restart();
  const concurrent = await restart();
  assert.deepEqual(await second.browser.get('session'), { actor: 'fixture-member' });
  assert.deepEqual((await Promise.all([second.browser.take('one-time'), concurrent.browser.take('one-time')])).filter(Boolean),
    [{ code: 'fixture-code' }]);
  assert.deepEqual(await second.access.find('access'), { grantId: 'fixture-grant' });
  await second.access.revokeByGrantId('fixture-grant');

  const third = await restart();
  assert.equal(await third.browser.get('one-time'), undefined);
  assert.equal(await third.access.find('access'), undefined);
  assert.equal(await third.refresh.find('refresh'), undefined);
  assert.deepEqual(await third.browser.get('session'), { actor: 'fixture-member' });
});
