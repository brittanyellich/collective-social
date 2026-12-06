import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { declaration, openGroupIndex } from '../src/group-index.mjs';
import { groupDirectory } from '../src/group-directory.mjs';

const group = 'did:plc:indexed';
const type = 'network.bsky.jetstream.subscribeEvents#';
const record = { $type: declaration };
const sample = { did: group, collection: declaration, rkey: 'self', record };
const commit = (seq, operation) => ({ $type: 'message', payload: {
  $type: type + 'commit', seq, did: group, collection: declaration, rkey: 'self', operation, record,
} });
const account = (seq, active) => ({ $type: 'message', payload: {
  $type: type + 'account', seq, did: group, active,
} });

test('public declaration index seeds, resumes, and respects live deletes', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'collective-index-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const filename = join(dir, 'index.sqlite');
  const fetch = async (url) => {
    if (url.hostname === 'ufos-api.microcosm.blue') {
      assert.equal(url.searchParams.get('collection'), declaration);
      return Response.json([sample, { ...sample, did: 'did:plc:wrongkey', rkey: 'other' }]);
    }
    assert.equal(url.hostname, 'slingshot.microcosm.blue');
    assert.equal(url.searchParams.get('identifier'), group);
    return Response.json({ did: group, pds: 'https://host.test' });
  };
  const first = openGroupIndex(filename, { fetch });
  try {
    assert.equal(await first.seed(), 1);
    assert.deepEqual(first.candidates().dids, [group]);
    first.apply(account(10, false));
    assert.deepEqual(first.candidates().dids, []);
    first.apply(account(11, true));
    first.apply(commit(12, 'delete'));
  } finally { first.close(); }
  const reopened = openGroupIndex(filename, { fetch });
  t.after(() => reopened.close());
  assert.equal(reopened.subscription().searchParams.get('cursor'), '12');
  assert.equal(await reopened.seed(), 0);
  reopened.apply(commit(11, 'create'));
  assert.deepEqual(reopened.candidates().dids, []);
  reopened.apply(commit(13, 'create'));
  assert.equal(await reopened.hostFor(group, []), undefined);
  const host = { origin: 'https://host.test', audience: 'did:web:host.test#atgrp' };
  const directory = groupDirectory({
    listings: new Map(), hosts: [host], index: reopened, directoryActor: 'did:plc:directory',
    credential: async () => 'service-auth',
    fetch: async (url) => url.pathname.endsWith('getRecord')
      ? Response.json({ uri: `at://${group}/${declaration}/self`, value: record })
      : Response.json({ group: { did: group, handle: 'group.test', displayName: 'Sci-Fi Readers', joinPolicy: 'open',
        viewer: { member: false, roles: [] } } }),
  });
  assert.equal((await directory.discoverGroups({ query: 'sci-fi' })).groups[0].id, group);
  assert.deepEqual((await directory.discoverGroups({ query: 'unrelated' })).groups, []);
});
