import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { clubProgressCollection, clubResponseCollection, spaceClubDiscussion } from '../src/space-club-discussion.mjs';

test('private discussion uses the record owner and hides spoilers, including their replies', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const author = 'did:plc:author';
  const { space } = clubSpaceTarget(group);
  const timestamp = '2026-12-07T01:00:00Z';
  const root = `${space}/${author}/${clubResponseCollection}/root`;
  const note = { $type: clubResponseCollection, section: 'opening', createdAt: timestamp, text: 'Spoiler' };
  let finished = false;
  let readCount = 0;
  const thread = spaceClubDiscussion({ actor,
    membership: async ({ group: target }) => target === group ? { did: actor } : undefined,
    readAgenda: async () => ({ club: { sections: [{ id: 'opening', name: 'Opening' }] } }),
    records: async ({ collection, uri }) => {
      readCount += 1;
      if (collection === clubProgressCollection) return [
        { repo: actor, uri, value: { $type: collection, section: 'opening', finished, updatedAt: timestamp } },
      ];
      return [
        { uri: root, repo: author, value: { ...note, actor: 'did:plc:spoofed', spoiler: true } },
        { uri: `${space}/${actor}/${collection}/reply`, repo: actor, value: { ...note, parent: root, text: 'Reply' } },
        { uri: `${space}/${actor}/${collection}/bad`, repo: actor, value: { ...note, parent: root + '-other' } },
      ];
    },
  });
  await assert.rejects(thread('did:plc:other', 'opening'), { status: 404 });
  assert.equal(readCount, 0);
  assert.deepEqual((await thread(group, 'opening')).posts, []);
  finished = true;
  const read = await thread(group, 'opening');
  assert.deepEqual(read.posts.map(({ actor: did, text }) => [did, text]), [[author, 'Spoiler'], [actor, 'Reply']]);
  assert.equal(read.finished, true);
});

test('MCP discussion read and write scopes are separate', async () => {
  const { mcpDirectoryBinding, discussionReadScope, discussionWriteScope } = await import('../src/mcp-directory-binding.mjs');
  const actor = 'did:plc:member';
  let scopes = ['collective:mcp', discussionReadScope];
  let writes = 0;
  const binding = mcpDirectoryBinding({ directory: {},
    authenticate: async () => ({ actor, subjectType: 'person', scopes }),
    clubDiscussion: grant => {
      assert.equal(grant.actor, actor);
      return { thread: async () => ({ posts: [] }), post: async () => { writes += 1; return { actor }; },
        finishSection: async () => ({ finished: true }) };
    },
  });
  const call = (operation, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp' }, body: JSON.stringify({ operation, args }),
  }));
  const args = ['did:plc:club', 'opening', { text: 'Test reply' }];
  assert.ok((await (await call('viewer')).json()).mcpTools.includes('collective_discussion'));
  assert.equal((await call('post', args)).status, 403);
  scopes = ['collective:mcp', discussionWriteScope];
  assert.equal((await call('post', args)).status, 403);
  scopes.push(discussionReadScope);
  assert.ok((await (await call('viewer')).json()).mcpTools.includes('collective_finish_section'));
  assert.deepEqual(await (await call('post', args)).json(), { actor });
  assert.equal(writes, 1);
});

test('existing responses appear for their author and members without relying on the host field filter', async () => {
  const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  const author = 'did:plc:author';
  const member = 'did:plc:member';
  const { space } = clubSpaceTarget(group, { discussion: true });
  // A record in the shape the writer saves: sha-256 rkey, section id, no spoiler.
  const rkey = 'a'.repeat(64);
  const saved = { uri: `${space}/${author}/${clubResponseCollection}/${rkey}`, repo: author,
    value: { $type: clubResponseCollection, section: 'section-1', text: 'x', createdAt: '2026-12-15T18:00:00.000Z' } };
  const other = { uri: `${space}/${author}/${clubResponseCollection}/${'b'.repeat(64)}`, repo: author,
    value: { ...saved.value, section: 'section-2' } };
  const queries = [];
  const reader = actor => spaceClubDiscussion({ actor, discussion: true,
    membership: async () => ({ did: actor }),
    readAgenda: async () => ({ club: { sections: [{ id: 'section-1', name: 'Chapter One' }, { id: 'section-2', name: 'Two' }] } }),
    // A host whose field index misses member-written records.
    records: async query => {
      queries.push(query);
      if (query.field) return [];
      return query.collection === clubResponseCollection ? [saved, other] : [];
    },
  });
  for (const actor of [author, member]) {
    const thread = await reader(actor)(group, 'section-1');
    assert.deepEqual(thread.posts.map(post => [post.ref, post.actor]), [[saved.uri, author]]);
    assert.equal(thread.finished, false);
  }
  assert.ok(queries.every(query => query.space === space && !query.field));
});


test('one validator reason drives both the response filter and the diagnostic counts; malformed rows are counted, not thrown', async () => {
  const { discussionDiagnostic, responseRowReason } = await import('../src/space-club-discussion.mjs');
  const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  const actor = 'did:plc:author';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const value = { $type: clubResponseCollection, section: 'section-1', text: 'Private', createdAt: '2026-12-15T18:00:00.000Z' };
  const at = (repo, key) => `${space}/${repo}/${clubResponseCollection}/${key}`;
  const rows = [
    { repo: actor, uri: at(actor, 'ok'), value },
    { repo: 'did:plc:other', uri: at('did:plc:other', 'ok'), value },
    { repo: actor, uri: `ats://${group}/x/${actor}/${clubResponseCollection}/bad`, value },
    { repo: actor, uri: at(actor, 'sec'), value: { ...value, section: 'section-2' } },
    { repo: actor, uri: at(actor, 'schema'), value: { ...value, createdAt: 'nope' } },
    { repo: actor, uri: at(actor, 'bad key!'), value },
    { repo: actor, uri: at(actor, 'a/b'), value },
    { uri: at(actor, 'norepo'), value },
    { repo: 'not-a-did', uri: 'x', value },
    { repo: actor, uri: 42, value },
    null, 'row',
  ];
  const make = (diagnose, list = rows) => spaceClubDiscussion({ actor, discussion: true,
    membership: async () => ({ did: actor }),
    readAgenda: async () => ({ club: { sections: [{ id: 'section-1', name: 'One' }] } }),
    records: async ({ collection }) => collection === clubResponseCollection ? list : [] })(group, 'section-1', { diagnose });
  const safe = rows;
  const thread = await make(true, safe);
  const expected = safe.filter(row => responseRowReason(row, space, 'section-1') === 'accepted');
  assert.deepEqual(thread.posts.map(post => post.ref), expected.map(row => row.uri));
  const diag = thread[discussionDiagnostic];
  assert.equal(diag.all.accepted, thread.posts.length);
  assert.deepEqual(diag.own, { accepted: 1, badRow: 0, missingRepo: 0, badRepo: 0, uriPrefix: 2, badRkey: 1, uriShape: 1,
    schema: 1, sectionMismatch: 1, diagError: 0 });
  assert.deepEqual([diag.all.missingRepo, diag.all.badRepo, diag.all.badRow, diag.rowsTotal, diag.ownVisible], [1, 1, 2, safe.length, 1]);
  assert.equal(JSON.stringify(thread).includes('discussion-read'), false);
  assert.doesNotMatch(JSON.stringify(diag), /Private|did:plc|at:space/);
  // Off by default: no diagnostic work attached.
  assert.equal((await make(false, safe))[discussionDiagnostic], undefined);
});

test('diagnostics are active only for the configured actor, group and section inside a 24 hour window', async () => {
  const { discussionDiagnosticsActive } = await import('../src/space-club-discussion.mjs');
  const now = Date.parse('2026-12-16T12:00:00Z');
  const config = { actor: 'did:plc:author', group: 'did:plc:club', section: 'section-1', until: '2026-12-16T18:00:00Z' };
  const viewer = { actor: 'did:plc:author', group: 'did:plc:club', section: 'section-1' };
  assert.equal(discussionDiagnosticsActive(config, viewer, now), true);
  for (const other of [{ actor: 'did:plc:member' }, { section: 'section-2' }, { group: 'did:plc:else' }]) {
    assert.equal(discussionDiagnosticsActive(config, { ...viewer, ...other }, now), false);
  }
  for (const until of ['2026-12-16T11:59:59Z', '2026-12-17T12:00:01Z', 'soon', undefined]) {
    assert.equal(discussionDiagnosticsActive({ ...config, until }, viewer, now), false, String(until));
  }
  for (const value of [undefined, true, null, { ...config, actor: undefined }]) {
    assert.equal(discussionDiagnosticsActive(value, { ...viewer, actor: undefined }, now), false);
  }
});
