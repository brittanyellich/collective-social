import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEvent } from '../src/club-meeting.mjs';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { agendaCollection, spaceClubAgenda } from '../src/space-club-agenda.mjs';
import { groupView } from '../src/view.mjs';

test('private club overview resolves only the selected group’s event and exact edition', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  const { space } = clubSpaceTarget(group);
  const book = { uri: 'at://did:plc:catalog/buzz.bookhive.book/edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
    value: { $type: 'buzz.bookhive.book', title: 'Test edition', authors: 'Test author', hiveId: 'bk_test' } };
  const plan = { $type: agendaCollection, book: { uri: book.uri, cid: book.cid }, meetingKey: '3n3ungtvsp2s3',
    section: { id: 'opening', name: 'Opening chapters', startPage: 3, endPage: 21 } };
  const calendar = { $type: calendarEvent, startsAt: '2026-12-11T18:00:00-08:00',
    createdAt: '2026-12-07T01:00:00Z', name: 'First meetup' };
  const nextPlan = { ...plan, meetingKey: '3n3ungtvsp2s4',
    section: { id: 'next', name: 'Second chunk', startPage: 22, endPage: 35 } };
  const nextEvent = { ...calendar, name: 'Second meetup', startsAt: '2026-12-18T18:00:00-08:00' };
  let clock = Date.parse('2026-12-07T01:00:00Z');
  let wrongEventOwner = false;
  let wrongEdition = false;
  let reads = 0;
  const read = spaceClubAgenda({ actor, now: () => clock,
    membership: async ({ group: target }) => target === group ? { did: actor } : undefined,
    records: async ({ space: target, collection, uri }) => {
      reads += 1;
      assert.equal(target, space);
      assert.equal(uri, undefined);
      const row = (repo, key, value) => ({ repo, uri: `${space}/${group}/${collection}/${key}`, value });
      if (collection === agendaCollection) return [
        row(group, 'self', plan), row(group, nextPlan.meetingKey, nextPlan),
        row('did:plc:other', '3n3ungtvsp2s5', { ...nextPlan, meetingKey: '3n3ungtvsp2s5' }),
      ];
      return [row(wrongEventOwner ? 'did:plc:other' : group, plan.meetingKey, calendar),
        row(group, nextPlan.meetingKey, nextEvent)];

    },
    readBook: async () => ({ ...book, cid: wrongEdition ? 'wrong' : book.cid }),
  });
  await assert.rejects(read('did:plc:other'), { status: 404 });
  assert.equal(reads, 0);
  const result = await read(group);
  assert.equal(result.club.bookUri, book.uri);
  const page = groupView({ id: group, name: 'Book club', reading: [], ...result }, undefined, { readOnly: true });
  assert.match(page, /Test edition.*Opening chapters.*Pages 3–21.*First meetup/s);
  assert.match(page, /bookhive\.buzz\/books\/bk_test/);
  assert.doesNotMatch(page, /Open discussion/);
  assert.deepEqual(result.club.meetings.map(entry => entry.meeting.name), ['First meetup', 'Second meetup']);
  assert.match(page, /Second chunk.*Pages 22–35.*Dec 18/s);
  clock = Date.parse('2026-12-12T01:00:00-08:00');
  assert.equal((await read(group)).club.current, 'next');
  wrongEventOwner = true;
  await assert.rejects(read(group), /Club meeting is unavailable/);
  wrongEventOwner = false;
  wrongEdition = true;
  await assert.rejects(read(group), /BookHive edition is unavailable/);
});


test('MCP only advertises and reads the private agenda under explicit consent', async () => {
  const { mcpDirectoryBinding, clubAgendaScope } = await import('../src/mcp-directory-binding.mjs');
  const group = 'did:plc:club';
  const actor = 'did:plc:reader';
  let consent = false;
  let reads = 0;
  const binding = mcpDirectoryBinding({
    directory: {},
    authenticate: async () => ({ subjectType: 'person', actor, scopes: ['collective:mcp', ...(consent ? [clubAgendaScope] : [])] }),
    clubAgenda: async context => {
      reads += 1;
      assert.deepEqual(context, { actor, group });
      return { club: { current: 'opening' } };
    },
  });
  const call = (operation, args = []) => binding.fetch(new Request('https://issuer.test/collective', {
    method: 'POST', headers: { 'x-collective-channel': 'mcp' }, body: JSON.stringify({ operation, args }),
  }));
  assert.equal((await call('group', [group])).status, 403);
  assert.ok(!(await (await call('viewer')).json()).mcpTools.includes('collective_group'));
  assert.equal(reads, 0);
  consent = true;
  assert.ok((await (await call('viewer')).json()).mcpTools.includes('collective_group'));
  assert.deepEqual(await (await call('group', [group])).json(), { club: { current: 'opening' } });
  assert.equal(reads, 1);
});

test('a warm agenda cache still requires each caller’s live membership and Space-record read', async () => {
  const group = 'did:plc:club';
  const { space } = clubSpaceTarget(group);
  const book = { uri: 'at://did:plc:catalog/buzz.bookhive.book/edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
    value: { $type: 'buzz.bookhive.book', title: 'Test edition', authors: 'Test author' } };
  const plan = { $type: agendaCollection, book: { uri: book.uri, cid: book.cid }, meetingKey: '3n3ungtvsp2s3',
    section: { id: 'opening', name: 'Opening', startPage: 1, endPage: 9 } };
  const event = { $type: calendarEvent, name: 'Meetup', startsAt: '2026-12-30T18:00:00-08:00', createdAt: '2026-12-01T00:00:00Z' };
  const members = new Set(['did:plc:a', 'did:plc:b', 'did:plc:norecords', 'did:plc:nocalendar', 'did:plc:filtered']);
  const reads = { [agendaCollection]: [], [calendarEvent]: [] };
  let bookReads = 0;
  let revoked = false;
  const cache = new Map();
  const reader = actor => spaceClubAgenda({ actor, cache,
    membership: async ({ actor: who }) => {
      if (revoked) throw Object.assign(new Error('grant revoked'), { status: 403 });
      return members.has(who) ? { did: who } : undefined;
    },
    records: async ({ actor: who, collection }) => {
      // This member holds listMembers but not the listSpaceRecords permission.
      if (who === 'did:plc:norecords') throw Object.assign(new Error('Group Host permission missing'), { status: 403 });
      // Agenda allowed, calendar denied or filtered out.
      if (who === 'did:plc:nocalendar' && collection === calendarEvent) throw Object.assign(new Error('denied'), { status: 403 });
      if (who === 'did:plc:filtered' && collection === calendarEvent) { reads[collection].push(who); return []; }
      reads[collection].push(who);
      return collection === agendaCollection ? [{ repo: group, uri: `${space}/${group}/${collection}/self`, value: plan }]
        : [{ repo: group, uri: `${space}/${group}/${collection}/${plan.meetingKey}`, value: event }];
    },
    readBook: async () => { bookReads += 1; return book; },
  });
  assert.equal((await reader('did:plc:a')(group)).club.bookUri, book.uri);
  assert.equal((await reader('did:plc:b')(group)).club.bookUri, book.uri);
  // Warm cache: b made its own agenda and calendar reads; only the public book was reused.
  assert.deepEqual(reads[agendaCollection], ['did:plc:a', 'did:plc:b']);
  assert.deepEqual(reads[calendarEvent], ['did:plc:a', 'did:plc:b']);
  assert.equal(bookReads, 1);
  // A current member without the Space-record permission is refused despite the warm cache.
  await assert.rejects(reader('did:plc:norecords')(group), { status: 403 });
  // Agenda allowed but calendar denied or filtered: never served the cached meeting.
  await assert.rejects(reader('did:plc:nocalendar')(group), { status: 403 });
  await assert.rejects(reader('did:plc:filtered')(group), { status: 502 });
  members.delete('did:plc:b');
  await assert.rejects(reader('did:plc:b')(group), { status: 404 });
  await assert.rejects(reader('did:plc:outsider')(group), { status: 404 });
  revoked = true;
  await assert.rejects(reader('did:plc:a')(group), { status: 403 });
  assert.deepEqual(reads[agendaCollection], ['did:plc:a', 'did:plc:b', 'did:plc:nocalendar', 'did:plc:filtered']);
});

test('a failed book lookup does not evict the lookup that replaced it', async () => {
  const group = 'did:plc:club';
  const { space } = clubSpaceTarget(group);
  const book = { uri: 'at://did:plc:catalog/buzz.bookhive.book/edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq',
    value: { $type: 'buzz.bookhive.book', title: 'Test edition', authors: 'Test author' } };
  const plan = { $type: agendaCollection, book: { uri: book.uri, cid: book.cid }, meetingKey: '3n3ungtvsp2s3',
    section: { id: 'opening', name: 'Opening', startPage: 1, endPage: 9 } };
  const event = { $type: calendarEvent, name: 'Meetup', startsAt: '2026-12-30T18:00:00-08:00', createdAt: '2026-12-01T00:00:00Z' };
  const cache = new Map();
  let fail;
  let bookReads = 0;
  const reader = spaceClubAgenda({ actor: 'did:plc:a', cache, cacheTtl: 1,
    membership: async () => ({ did: 'did:plc:a' }),
    records: async ({ collection }) => collection === agendaCollection
      ? [{ repo: group, uri: `${space}/${group}/${collection}/self`, value: plan }]
      : [{ repo: group, uri: `${space}/${group}/${collection}/${plan.meetingKey}`, value: event }],
    readBook: () => { bookReads += 1; return bookReads === 1 ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve(book); },
  });
  const first = reader(group).catch(() => 'failed');
  await new Promise(resolve => setTimeout(resolve, 5));
  await reader(group);
  const [key] = cache.keys();
  const second = cache.get(key);
  fail(new Error('timeout'));
  assert.equal(await first, 'failed');
  assert.equal(cache.get(key), second);
});
