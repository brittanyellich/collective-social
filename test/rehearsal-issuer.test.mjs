import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPilotIssuer } from '../src/pilot-issuer.mjs';

test('issuer starts with separate, opt-in Space and rehearsal item OAuth clients', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-item-issuer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:group';
  const actor = 'did:plc:steward';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', browser: 'https://browser.test',
    clientCallback: 'http://127.0.0.1:55172/callback', filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.clubSpace = { group, steward: actor, rehearsal: true, readLists: true, writeItems: true };
  const rehearsal = await createPilotIssuer(config);
  try {
    const { metadata, club } = rehearsal.browser;
    assert.match(metadata.scope, /listSpaceRecords/);
    assert.match(club.metadata.scope, /skey=book-club-rehearsal.*manage=create/);
    assert.match(club.write.metadata.scope, /collection=app.collectivesocial.group.list&action=create$/);
    assert.match(club.item.metadata.scope, /collection=app.collectivesocial.group.listitem&action=create$/);
    assert.equal(club.item.metadata.redirect_uris[0], 'https://browser.test/browser/club-space/item/callback');
    assert.equal(new Set([metadata.client_id, club.metadata.client_id, club.write.metadata.client_id, club.item.metadata.client_id]).size, 4);
    assert.equal(await rehearsal.rehearsalLists({ actor: 'did:plc:outsider' }), undefined);
    assert.equal((await rehearsal.rehearsalLists({ actor })).addGroupListItem, undefined);
  } finally {
    await rehearsal.close();
  }
  config.clubSpace.writeItems = false;
  const disabled = await createPilotIssuer(config);
  try {
    assert.equal(disabled.browser.club.item, undefined);
    assert.equal(disabled.rehearsalLists, undefined);
  } finally {
    await disabled.close();
  }
});
