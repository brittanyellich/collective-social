import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSectionProgress } from '../src/club-section-progress.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { clubProgressCollection } from '../src/space-club-discussion.mjs';

test('club completion counts only current members with matching private records', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:alice';
  const bob = 'did:plc:bob';
  const outsider = 'did:plc:outsider';
  const section = 'opening';
  const { space } = clubSpaceTarget(group);
  const row = (repo, finished, updatedAt, location = space) => ({
    repo, uri: `${location}/${repo}/${clubProgressCollection}/${section}`,
    value: { $type: clubProgressCollection, section, finished, updatedAt },
  });
  let reads = 0;
  const adapter = { async records(args) {
    reads += 1;
    assert.deepEqual(args, { actor, group, space, collection: clubProgressCollection });
    return [
      { repo: bob, uri: `${space}/${bob}/${clubProgressCollection}/later`, value: { $type: clubProgressCollection, section: 'later', finished: true, updatedAt: '2026-12-10T00:00:00Z' } },
      { repo: bob, uri: `${space}/${bob}/${clubProgressCollection}/${section}`, value: { $type: clubProgressCollection, section: 'later', finished: true, updatedAt: '2026-12-10T00:00:00Z' } },
      row(actor, true, '2026-12-08T00:00:00Z'),
      row(bob, false, '2026-12-08T00:00:00Z'),
      row(bob, true, '2026-12-07T00:00:00Z'),
      row(outsider, true, '2026-12-08T00:00:00Z'),
      row(bob, true, '2026-12-09T00:00:00Z', clubSpaceTarget('did:plc:other').space),
    ];
  } };
  assert.equal(await clubSectionProgress({ actor: outsider, group, section, roster: [actor, bob] }, adapter), undefined);
  assert.equal(reads, 0);
  assert.deepEqual(await clubSectionProgress({ actor, group, section, roster: [actor, bob, bob] }, adapter),
    { total: 2, finished: [actor] });
});

test('progress is counted even when the host returns nothing for a field filter, and failures throw', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:alice';
  const bob = 'did:plc:bob';
  const { space } = clubSpaceTarget(group);
  const value = section => ({ $type: clubProgressCollection, section, finished: true, updatedAt: '2026-12-08T00:00:00Z' });
  const grain = { async records({ field }) {
    if (field) return [];
    return [{ repo: bob, uri: `${space}/${bob}/${clubProgressCollection}/opening`, value: value('opening') },
      { repo: actor, uri: `${space}/${actor}/${clubProgressCollection}/later`, value: value('later') }];
  } };
  assert.deepEqual(await clubSectionProgress({ actor, group, section: 'opening', roster: [actor, bob] }, grain),
    { total: 2, finished: [bob] });
  const capped = { async records() { throw new Error('Group Host returned too many pages'); } };
  await assert.rejects(clubSectionProgress({ actor, group, section: 'opening', roster: [actor, bob] }, capped));
});
