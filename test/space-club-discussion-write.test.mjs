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
