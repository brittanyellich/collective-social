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

test('read diagnostics count only the viewer own rows by rejection reason, without bodies or URIs', async () => {
  const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
  const actor = 'did:plc:author';
  const { space } = clubSpaceTarget(group, { discussion: true });
  const value = { $type: clubResponseCollection, section: 'section-1', text: 'Private', createdAt: '2026-12-15T18:00:00.000Z' };
  const rows = [
    { repo: actor, uri: `${space}/${actor}/${clubResponseCollection}/ok`, value },
    { repo: actor, uri: `ats://${group}/x/${actor}/${clubResponseCollection}/bad`, value },
    { repo: actor, uri: `${space}/${actor}/${clubResponseCollection}/sec`, value: { ...value, section: 'section-2' } },
    { repo: actor, uri: `${space}/${actor}/${clubResponseCollection}/schema`, value: { ...value, createdAt: 'nope' } },
    { repo: 'did:plc:other', uri: `${space}/did:plc:other/${clubResponseCollection}/x`, value },
  ];
  const events = [];
  const thread = spaceClubDiscussion({ actor, discussion: true, diagnose: event => events.push(event),
    membership: async () => ({ did: actor }),
    readAgenda: async () => ({ club: { sections: [{ id: 'section-1', name: 'One' }] } }),
    records: async ({ collection }) => collection === clubResponseCollection ? rows : [] });
  await thread(group, 'section-1');
  assert.deepEqual(events, [{ phase: 'discussion-read', rowsTotal: 5, ownRowsTotal: 4, ownAccepted: 1,
    rejected: { uriPrefix: 1, rkey: 0, segments: 0, schema: 1, section: 1 } }]);
  assert.doesNotMatch(JSON.stringify(events), /Private|did:plc|at:space/);
});
