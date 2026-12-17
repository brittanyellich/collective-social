import assert from 'node:assert/strict';
import test from 'node:test';
import { clubResponseCollection, clubProgressCollection } from '../src/space-club-discussion.mjs';
import { createDiscussionScope, spaceClubDiscussionWriter } from '../src/space-club-discussion-write.mjs';

test('member discussion writes use their own PDS, enforce the parent and preserve retry identity', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const rows = [];
  let approved = true;
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope: [
    createDiscussionScope(group, clubResponseCollection), createDiscussionScope(group, clubProgressCollection),
  ].join(' ') }), async fetchHandler(path, init) {
    assert.equal(path, '/xrpc/com.atproto.space.createRecord');
    const { repo, space, collection, rkey, record } = JSON.parse(init.body);
    assert.equal(repo, actor);
    rows.push({ repo, uri: `${space}/${actor}/${collection}/${rkey}`, value: record });
    throw new Error('Lost response');
  } };
  const writer = spaceClubDiscussionWriter({ actor, session,
    canWriteSpace: async () => approved, readThread: async () => ({ posts: [] }),
    records: async ({ uri }) => rows.filter(item => item.uri === uri) });
  const input = { text: 'Test note', requestId: 'discussion-1' };
  const first = await writer.post(group, 'opening', input);
  assert.deepEqual(await writer.post(group, 'opening', input), first);
  assert.equal(rows.length, 1);
  await assert.rejects(writer.post(group, 'opening', { ...input, text: 'Other note' }), { status: 409 });
  await assert.rejects(writer.post(group, 'opening', { ...input, parent: 'at:space/other' }), { status: 404 });
  assert.equal((await writer.finishSection(group, 'opening')).finished, true);
  await writer.finishSection(group, 'opening');
  approved = false;
  await assert.rejects(writer.post(group, 'opening', input), { status: 403 });
  assert.equal(rows.length, 2);
});

test('discussion-Space writes go to book-club-discussion and the reader lets members write there', async () => {
  const { clubSpaceReader } = await import('../src/club-space-reader.mjs');
  const { clubSpaceTarget } = await import('../src/club-space.mjs');
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const scope = createDiscussionScope(group, clubResponseCollection, { discussion: true });
  assert.match(scope, /skey=book-club-discussion&collection=app.collectivesocial.group.response&action=create$/);
  const policy = { $type: 'org.atgrp.policy', publicRead: false, grants: [{ role: 'member', read: true, write: true }] };
  const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
  const stored = [{ repo: group, uri: `${space}/${group}/com.atproto.space.policy/self`, value: { $type: 'com.atproto.space.policy', policy } }];
  const reader = clubSpaceReader({ group, host, discussion: true, credential: async () => 'fixture',
    async fetch(url) {
      if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor }, roles: [{ role: 'member' }] }] });
      assert.equal(url.searchParams.get('space'), space);
      return Response.json({ records: stored.filter(row => row.uri === url.searchParams.get('uri')) });
    } });
  assert.equal(await reader.canWriteSpace({ actor, group, space, collection: clubResponseCollection }), true);
  // The discussion reader serves only discussion collections and never the old club Space.
  await assert.rejects(reader.records({ actor, group, space, collection: 'app.collectivesocial.group.listitem' }), { status: 404 });
  assert.equal(await reader.canWriteSpace({ actor, group, space: clubSpaceTarget(group).space, collection: clubResponseCollection }), false);
  const written = [];
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor, scope }), async fetchHandler(path, init) {
    const body = JSON.parse(init.body);
    written.push(body.space);
    return Response.json({ uri: `${body.space}/${actor}/${body.collection}/${body.rkey}`, cid: 'bafy' });
  } };
  const writer = spaceClubDiscussionWriter({ actor, session, discussion: true, ...reader,
    readThread: async () => ({ posts: [] }) });
  await writer.post(group, 'opening', { text: 'Hello', requestId: 'discussion-space-1' });
  assert.deepEqual(written, [space]);
  // A grant for the old read-only Space doesn't authorize discussion-Space writes.
  const old = spaceClubDiscussionWriter({ actor, discussion: true, ...reader, readThread: async () => ({ posts: [] }),
    session: { ...session, getTokenInfo: async () => ({ sub: actor, scope: createDiscussionScope(group, clubResponseCollection) }) } });
  await assert.rejects(old.post(group, 'opening', { text: 'Hello', requestId: 'discussion-space-2' }), { status: 403 });
});

test('write diagnostics compare own-PDS and Group Host copies with redacted fields only', async () => {
  const { clubSpaceTarget } = await import('../src/club-space.mjs');
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const saved = new Map();
  const session = { did: actor, getTokenInfo: async () => ({ sub: actor,
    scope: createDiscussionScope(group, clubResponseCollection, { discussion: true }) }), async fetchHandler(path, init) {
    if (path.startsWith('/xrpc/com.atproto.space.getRecord?')) {
      const q = new URLSearchParams(path.split('?')[1]);
      assert.equal(init.method, 'GET');
      assert.deepEqual([q.get('space'), q.get('repo'), q.get('collection')], [space, actor, clubResponseCollection]);
      const uri = `${space}/${actor}/${clubResponseCollection}/${q.get('rkey')}`;
      return saved.has(uri) ? Response.json({ uri, cid: 'bafyx', value: saved.get(uri) }) : new Response(null, { status: 404 });
    }
    const { collection, rkey, record } = JSON.parse(init.body);
    const uri = `${space}/${actor}/${collection}/${rkey}`;
    saved.set(uri, record);
    return Response.json({ uri, cid: 'bafyx' });
  } };
  const events = [];
  // A Group Host index that has not picked up the member's record.
  const writer = spaceClubDiscussionWriter({ actor, session, discussion: true, diagnose: event => events.push(event),
    canWriteSpace: async () => true, readThread: async () => ({ posts: [] }), records: async () => [] });
  await writer.post(group, 'section-1', { text: 'Secret words', requestId: 'diag-0001' });
  assert.deepEqual(events, [{ phase: 'discussion-write', collection: clubResponseCollection, verifiedBy: 'pds-ack',
    ownStatus: 200, ownRecordFound: true, ownUriCanonicalMatch: true, ownCidMatch: true, ownSectionMatch: true,
    grainRowsTotal: 0, grainRowFound: false, grainOwnRows: 0 }]);
  assert.doesNotMatch(JSON.stringify(events), /Secret|at:space|did:plc/);
  // Diagnostics never fail the write.
  const broken = spaceClubDiscussionWriter({ actor, session, discussion: true, diagnose: () => { throw new Error('x'); },
    canWriteSpace: async () => true, readThread: async () => ({ posts: [] }), records: async () => [] });
  assert.ok((await broken.post(group, 'section-1', { text: 'Again', requestId: 'diag-0002' })).uri);
});
