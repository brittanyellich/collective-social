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
  let wrongEventOwner = false;
  let wrongEdition = false;
  let reads = 0;
  const read = spaceClubAgenda({ actor,
    membership: async ({ group: target }) => target === group ? { did: actor } : undefined,
    records: async ({ space: target, collection, uri }) => {
      reads += 1;
      assert.equal(target, space);
      assert.equal(uri, `${space}/${group}/${collection}/${collection === agendaCollection ? 'self' : plan.meetingKey}`);
      if (collection === agendaCollection) return [{ repo: group, uri, value: plan }];
      return [{ repo: wrongEventOwner ? 'did:plc:other' : group, uri, value: calendar }];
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
