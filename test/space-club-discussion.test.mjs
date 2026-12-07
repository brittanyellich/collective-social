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
