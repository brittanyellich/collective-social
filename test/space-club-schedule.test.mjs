import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEvent } from '../src/club-meeting.mjs';
import { agendaCollection } from '../src/space-club-agenda.mjs';
import { createFirstMeeting, firstMeetingProposal, firstMeetingScope } from '../src/space-club-schedule.mjs';

for (const key of ['book-club', 'book-club-schedule']) {
  test(`meeting creation and retry stay in ${key}`, async () => {
    const schedule = key === 'book-club-schedule';
    const group = 'did:plc:club';
    const actor = 'did:plc:steward';
    const origin = 'https://host.test';
    const book = 'at://did:plc:catalog/buzz.bookhive.book/edition';
    const cid = 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq';
    const proposalInput = { input: { book, name: 'First meetup', startsAt: '2026-12-11T18:00:00-08:00',
      sectionName: 'Opening', startPage: 3, endPage: 21, location: { kind: 'in-person', place: 'Central Library' } },
      meetingKey: '3n3ungtvsp2s3', now: '2026-12-07T01:00:00Z',
      readBook: async uri => ({ uri, cid, value: { $type: 'buzz.bookhive.book' } }),
    };
    const { agenda, meeting } = await firstMeetingProposal(proposalInput);
    assert.deepEqual(agenda.book, { uri: book, cid });
    await assert.rejects(firstMeetingProposal({ ...proposalInput,
      readBook: async () => ({ uri: book + '-wrong', cid, value: { $type: 'buzz.bookhive.book' } }) }), { status: 502 });
    let writes = 0;
    let saved;
    let admin = true;
    const session = { did: group, getTokenInfo: async () => ({ sub: group, iss: origin, aud: origin + '/',
      scope: 'atproto ' + firstMeetingScope(group, { schedule }).join(' ') }),
      async fetchHandler(path, init) {
        assert.equal(path, '/xrpc/com.atproto.space.applyWrites');
        const body = JSON.parse(init.body);
        assert.equal(body.repo, group);
      assert.equal(body.space, `at:space/${group}/app.collectivesocial.group.space/${key}`);
        assert.deepEqual(body.writes.map(item => [item.$type, item.collection, item.rkey]), [
          ['com.atproto.space.applyWrites#create', calendarEvent, agenda.meetingKey],
          ['com.atproto.space.applyWrites#create', agendaCollection, 'self'],
        ]);
        writes += 1;
        saved = { list: [agenda.book], club: { bookUri: agenda.book.uri, meeting,
          eventKey: agenda.meetingKey, current: agenda.section.id, sections: [{ ...agenda.section, range: 'Pages 3–21' }] } };
        throw new Error('Dropped response after atomic write');
      } };
    const input = { schedule, group, actor, approver: actor, origin, session, proposal: { agenda, meeting },
      membership: async () => ({ did: actor, roles: admin ? ['admin'] : ['member'] }),
      readAgenda: async () => saved ?? { list: [] } };
    await assert.rejects(createFirstMeeting({ ...input, schedule: !schedule }), { status: 403 });
    assert.equal((await createFirstMeeting(input)).club.meeting.name, 'First meetup');
    assert.deepEqual(await createFirstMeeting(input), saved);
    await assert.rejects(createFirstMeeting({ ...input, proposal: { agenda, meeting: { ...meeting, name: 'Changed' } } }), { status: 409 });
    const next = await firstMeetingProposal({ ...proposalInput, meetingKey: '3n3ungtvsp2s4',
      input: { ...proposalInput.input, name: 'Second meetup', startsAt: '2026-12-18T18:00:00-08:00',
        sectionName: 'Second chunk', startPage: 22, endPage: 35, location: { kind: 'online', url: 'https://meet.test/2' } } });
    saved.club.meetings = [{ eventKey: agenda.meetingKey, meeting,
      section: { ...agenda.section, range: 'Pages 3–21' } }];
    const appendSession = { ...session, async fetchHandler(path, init) {
      assert.equal(path, '/xrpc/com.atproto.space.applyWrites');
      const { writes: operations } = JSON.parse(init.body);
      assert.deepEqual(operations.map(write => [write.collection, write.rkey]), [
        [calendarEvent, next.agenda.meetingKey], [agendaCollection, next.agenda.meetingKey],
      ]);
      writes += 1;
      saved.club.sections.push({ ...next.agenda.section, range: 'Pages 22–35' });
      saved.club.meetings.push({ eventKey: next.agenda.meetingKey, meeting: next.meeting, section: saved.club.sections.at(-1) });
      return new Response(null, { status: 200 });
    } };
    const append = { ...input, session: appendSession, append: true, proposal: next };
    await createFirstMeeting(append);
    await createFirstMeeting(append);
    assert.equal(saved.club.meetings.length, 2);
    assert.equal(saved.club.eventKey, agenda.meetingKey);
    admin = false;
    await assert.rejects(createFirstMeeting(input), { status: 403 });
    assert.equal(writes, 2);
  });
}
