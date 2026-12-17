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
  config.clubSpace = { group, rehearsal: true, readLists: true, writeItems: true };
  const checked = [];
  // Stewards are the group's live admins; the fixture admin is `actor`.
  const rehearsal = await createPilotIssuer(config, { isSteward: async did => { checked.push(did); return did === actor; } });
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
    assert.deepEqual(checked, ['did:plc:outsider', actor]);
    await assert.rejects(club.begin('did:plc:outsider', group), { status: 403 });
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

test('MCP club reads are opt-in and pinned to the configured club group', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-club-issuer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:group';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', clientCallback: 'http://127.0.0.1:55172/callback',
    filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.groups = { listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } } };
  config.clubSpace = { group, setupScheduleSpace: true, readAgenda: true };

  const off = await createPilotIssuer(config);
  assert.equal(off.clubAgenda, undefined);
  assert.doesNotMatch(off.clientMetadata.scope, /listSpaceRecords/);
  await off.close();

  await assert.rejects(createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, readAgenda: false, mcpRead: true } }));
  await assert.rejects(createPilotIssuer({ ...config, audiences: ['did:web:elsewhere.test#atgrp'], clubSpace: { ...config.clubSpace, mcpRead: true } }));

  await assert.rejects(createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, mcpRead: true, mcpSuggestions: true } }), /MCP suggestions/);
  const withSuggestions = await createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, mcpRead: true, discussionSpace: true, suggestions: true, mcpSuggestions: true } });
  try {
    assert.equal(withSuggestions.club.suggestionWrites.length, 2);
    assert.match(withSuggestions.club.suggestionWrites[1], /group.suggestion&action=delete$/);
    await assert.rejects((await withSuggestions.clubSuggestions({ actor: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' })).list(group));
  } finally {
    await withSuggestions.close();
  }
  const on = await createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, mcpRead: true } });
  try {
    assert.match(on.clientMetadata.scope, /listSpaceRecords\?aud=did%3Aweb%3Ahost.test%23atgrp/);
    assert.deepEqual(on.club, { audience: 'did:web:host.test#atgrp', spaceWrites: [], suggestionWrites: [] });
    assert.equal(on.clubSuggestions, undefined);
    assert.equal(on.clubDiscussion, undefined);
    assert.throws(() => on.clubAgenda({ actor: 'did:plc:member', group: 'did:plc:other' }), { status: 404 });
    // Without a club PDS grant the member's read is refused before any Group Host call.
    await assert.rejects(on.clubAgenda({ actor: 'did:plc:member', group }), { status: 403 });
  } finally {
    await on.close();
  }
});

test('the rehearsal item pilot runs alongside the production schedule Space and MCP club reads', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-item-schedule-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:group';
  const steward = 'did:plc:steward';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', browser: 'https://browser.test',
    clientCallback: 'http://127.0.0.1:55172/callback', filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.clubSpace = { group, setupScheduleSpace: true, readAgenda: true, scheduleFirstMeeting: true,
    mcpRead: true, rehearsal: true, readLists: true, writeItems: true };
  const issuer = await createPilotIssuer(config, { isSteward: async did => did === steward });
  try {
    const { club } = issuer.browser;
    assert.match(club.metadata.scope, /skey=book-club-schedule/);
    assert.ok(club.meeting);
    assert.match(club.item.metadata.scope, /skey=book-club-rehearsal&collection=app.collectivesocial.group.listitem&action=create$/);
    assert.ok(issuer.clubAgenda);
    assert.equal(club.discussion, undefined);
    assert.equal(await issuer.rehearsalLists({ actor: 'did:plc:outsider' }), undefined);
    // No item grant yet: the steward can read but not add.
    assert.equal((await issuer.rehearsalLists({ actor: steward })).addGroupListItem, undefined);
  } finally {
    await issuer.close();
  }
});

test('the discussion Space setup is opt-in and steward-only', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-discussion-setup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:group';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', browser: 'https://browser.test',
    clientCallback: 'http://127.0.0.1:55172/callback', filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.clubSpace = { group, setupScheduleSpace: true, readAgenda: true, discussionSpace: true };
  const issuer = await createPilotIssuer(config);
  try {
    const { discussion } = issuer.browser.club;
    assert.equal(discussion.metadata.redirect_uris[0], 'https://browser.test/browser/club-space/discussion/callback');
    assert.equal(discussion.metadata.scope, 'atproto space:app.collectivesocial.group.space?authority=did%3Aplc%3Agroup&skey=book-club-discussion&action=read_self&manage=create');
    await assert.rejects(discussion.begin('did:plc:member', group), { status: 403 });
    await assert.rejects(discussion.begin('did:plc:steward', 'did:plc:other'), { status: 403 });
  } finally {
    await issuer.close();
  }
  await assert.rejects(createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, discussionSpace: false, suggestions: true } }), /Suggestions/);
  const suggestions = await createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, suggestions: true } });
  try {
    const service = await suggestions.browser.club.suggestions('did:plc:aaaaaaaaaaaaaaaaaaaaaaaa');
    assert.deepEqual(Object.keys(service).sort(), ['list', 'suggest', 'withdraw']);
    await assert.rejects(service.suggest(group, { source: { kind: 'link', url: 'https://example.org/', title: 'Ex' }, requestId: 'suggest-0001' }));
  } finally {
    await suggestions.close();
  }
  const reads = await createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, readDiscussion: true, writeDiscussion: true } });
  try {
    assert.ok(reads.browser.club.readThread && reads.browser.club.writeThread);
  } finally {
    await reads.close();
  }
  // Schedule mode without the discussion Space keeps discussion off.
  const off = await createPilotIssuer({ ...config, clubSpace: { ...config.clubSpace, discussionSpace: false, readDiscussion: true, writeDiscussion: true } });
  try {
    assert.equal(off.browser.club.readThread, undefined);
  } finally {
    await off.close();
  }
});

test('MCP discussion is opt-in, needs the discussion Space and asks the member PDS only for discussion writes', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-mcp-discussion-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:group';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', clientCallback: 'http://127.0.0.1:55172/callback',
    filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.groups = { listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } } };
  const clubSpace = { group, setupScheduleSpace: true, readAgenda: true, mcpRead: true, mcpDiscussion: true };
  await assert.rejects(createPilotIssuer({ ...config, clubSpace }), /discussion Space/);
  await assert.rejects(createPilotIssuer({ ...config, clubSpace: { ...clubSpace, mcpRead: false, discussionSpace: true } }));

  const readOnly = await createPilotIssuer({ ...config, clubSpace: { ...clubSpace, discussionSpace: true } });
  try {
    const service = readOnly.clubDiscussion({ actor: 'did:plc:member' });
    assert.deepEqual(Object.keys(service), ['thread']);
    assert.doesNotMatch(readOnly.clientMetadata.scope, /action=create/);
    assert.throws(() => service.thread('did:plc:other', 'opening'), { status: 404 });
  } finally {
    await readOnly.close();
  }
  const write = await createPilotIssuer({ ...config, clubSpace: { ...clubSpace, discussionSpace: true, mcpDiscussionWrite: true } });
  try {
    const service = write.clubDiscussion({ actor: 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa' });
    assert.deepEqual(Object.keys(service).sort(), ['finishSection', 'post', 'thread']);
    assert.deepEqual(write.club.spaceWrites.map(scope => new URL('x:' + scope.split('?')[1].replace(/^/, '?')).searchParams.get('collection')),
      ['app.collectivesocial.group.response', 'app.collectivesocial.group.progress']);
    for (const scope of write.club.spaceWrites) {
      assert.match(scope, /skey=book-club-discussion&/);
      assert.ok(write.clientMetadata.scope.split(' ').includes(scope));
    }
    // No club PDS grant: the member is refused before any Group Host write.
    await assert.rejects(service.post(group, 'opening', { text: 'Hi', requestId: 'mcp-1' }), { status: 403 });
  } finally {
    await write.close();
  }
});

test('the owner PDS diagnostic has its own read_self client, pinned to the Overcommitted club', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'collective-diag-issuer-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const input = join(directory, 'input.json');
  const output = join(directory, 'issuer.json');
  const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  writeFileSync(input, JSON.stringify({
    issuer: 'https://issuer.test', worker: 'https://mcp.test', browser: 'https://browser.test',
    clientCallback: 'http://127.0.0.1:55172/callback', filename: join(directory, 'issuer.sqlite'),
    listings: { [group]: { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } },
  }));
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/init-mcp-preview.mjs', import.meta.url)), input, output]);
  const config = JSON.parse(readFileSync(output, 'utf8'));
  config.clubSpace = { group };
  const off = await createPilotIssuer(config);
  try {
    assert.equal(off.browser.pdsDiagnostic, undefined);
  } finally {
    await off.close();
  }
  config.clubSpace.pdsDiagnostic = { enabled: false };
  const issuer = await createPilotIssuer(config);
  try {
    const { pdsDiagnostic, metadata } = issuer.browser;
    assert.equal(pdsDiagnostic.active(), false);
    assert.equal(pdsDiagnostic.metadata.client_id, 'https://issuer.test/browser/space-diagnostic/client.json');
    assert.deepEqual(pdsDiagnostic.metadata.redirect_uris, ['https://browser.test/browser/space-diagnostic/callback']);
    assert.deepEqual(pdsDiagnostic.metadata.grant_types, ['authorization_code']);
    assert.equal(pdsDiagnostic.metadata.scope, 'atproto space:app.collectivesocial.group.space?authority=did:plc:bnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=read_self');
    assert.notEqual(pdsDiagnostic.metadata.client_id, metadata.client_id);
  } finally {
    await issuer.close();
  }
  await assert.rejects(createPilotIssuer({ ...config, clubSpace: { group: 'did:plc:group', pdsDiagnostic: { enabled: false } },
    groups: { listings: { 'did:plc:group': { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' } } } }), /pinned to the Overcommitted club/);
});
