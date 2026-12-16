import assert from 'node:assert/strict';
import test from 'node:test';
import { createReadingPlan, proposeReadingPlan } from '../src/club-reading-plan.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { agendaCollection, spaceClubAgenda } from '../src/space-club-agenda.mjs';
import { createFirstMeeting, firstMeetingProposal, firstMeetingScope } from '../src/space-club-schedule.mjs';

test('a steward saves a club book and sections before scheduling a meetup', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:steward';
  const origin = 'https://host.test';
  const book = 'at://did:plc:catalog/buzz.bookhive.book/edition';
  const edition = { uri: book, cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
    value: { $type: 'buzz.bookhive.book', title: 'Club book', authors: 'Author' } };
  const plan = await proposeReadingPlan({ book, sections: 'Opening | 1-20\nSecond chapter' }, async () => edition);
  await assert.rejects(proposeReadingPlan({ book, sections: 'Opening | 20-1' }, async () => edition));
  const rows = [];
  const { space } = clubSpaceTarget(group, { schedule: true });
  const membership = async () => ({ did: actor, roles: ['admin'] });
  const readAgenda = spaceClubAgenda({ actor, membership, schedule: true, readBook: async () => edition,
    records: async ({ space: target, collection }) => {
      assert.equal(target, space);
      return rows.filter(row => row.collection === collection);
    } });
  function save(collection, rkey, value) {
    rows.push({ repo: group, collection, uri: `${space}/${group}/${collection}/${rkey}`, value });
  }
  const scopes = firstMeetingScope(group, { schedule: true });
  const session = { did: group,
    getTokenInfo: async () => ({ sub: group, iss: origin, aud: origin + '/', scope: scopes.join(' ') }),
    async fetchHandler(path, request) {
      const body = JSON.parse(request.body);
      assert.equal(body.space, space);
      if (path.endsWith('.createRecord')) {
        assert.equal(body.collection, agendaCollection);
        assert.equal(body.rkey, 'reading-plan');
        save(body.collection, body.rkey, body.record);
        throw new Error('Response lost after plan persisted');
      }
      assert.equal(path, '/xrpc/com.atproto.space.applyWrites');
      for (const write of body.writes) save(write.collection, write.rkey, write.value);
      return new Response(null, { status: 200 });
    } };
  const services = { group, actor, session, membership, readAgenda };
  await assert.rejects(createReadingPlan({ ...services, plan,
    membership: async () => ({ did: actor, roles: ['member'] }) }), { status: 403 });
  await createReadingPlan({ ...services, plan });
  await createReadingPlan({ ...services, plan });
  assert.equal(rows.length, 1);
  const before = await readAgenda(group);
  assert.equal(before.club.bookUri, book);
  assert.deepEqual(before.club.meetings, []);
  assert.equal(before.club.sections.length, 2);
  const proposal = await firstMeetingProposal({ readBook: async () => edition, meetingKey: '3n3ungtvsp2s3',
    input: { book, name: 'First meetup', sectionName: 'Opening', location: { kind: 'online', url: 'https://meet.test/club' }, startsAt: '2026-12-18T09:00:00-08:00' } });
  await assert.rejects(createFirstMeeting({ ...services, origin, approver: actor, schedule: true, proposal }), { status: 409 });
  proposal.agenda.section = plan.sections[0];
  const saved = await createFirstMeeting({ ...services, origin, approver: actor, schedule: true, proposal });
  assert.equal(saved.club.meetings.length, 1);
  assert.equal(saved.club.sections.length, 2);
  assert.equal(saved.club.meetings[0].section.range, 'Pages 1–20');
});
