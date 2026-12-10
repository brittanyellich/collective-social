import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';
import { meetingStart } from '../src/club-setup-fields.mjs';

test('meetup times use the chosen time zone and reject DST gaps and repeats', () => {
  assert.equal(meetingStart('2026-12-18T09:00', 'America/Los_Angeles'), '2026-12-18T17:00:00.000Z');
  assert.equal(meetingStart('2026-07-18T09:00', 'America/Los_Angeles'), '2026-07-18T16:00:00.000Z');
  assert.equal(meetingStart('2026-07-18T09:00', 'Asia/Kolkata'), '2026-07-18T03:30:00.000Z');
  assert.throws(() => meetingStart('2026-03-08T02:30', 'America/Los_Angeles'), { status: 400 });
  assert.throws(() => meetingStart('2026-11-01T01:30', 'America/Los_Angeles'), { status: 400 });
  assert.throws(() => meetingStart('2026-02-30T09:00', 'UTC'), { status: 400 });
  assert.throws(() => meetingStart('2026-12-18T09:00', 'Bad/Zone'), { status: 400 });
});

test('the organizer form forwards ordered section rows through the existing consent route', async t => {
  const origin = 'https://collective.test';
  const group = 'did:plc:club';
  const book = 'at://did:plc:catalog/buzz.bookhive.book/edition';
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://issuer.test', GROUPS_SERVICE_KEY: 'fixture' };
  const forwarded = t.mock.method(globalThis, 'fetch', async (target, options) => {
    if (target.pathname === '/browser/read') {
      return Response.json({ canSetReadingPlan: true, scheduleSpace: true,
        viewer: { id: 'did:plc:steward', name: 'Steward' },
        group: { id: group, name: 'Club', list: [], reading: [] },
        bookChoices: [{ uri: book, title: 'Selected book', authors: 'Author' }] });
    }
    assert.equal(target.pathname, '/browser/club-space/meeting/begin');
    const fields = new URLSearchParams(options.body);
    assert.equal(fields.get('book'), book);
    assert.deepEqual(JSON.parse(fields.get('sectionRows')), [
      { name: 'Opening', startPage: '1', endPage: '20' },
      { name: 'Chapter 2', startPage: '', endPage: '' },
    ]);
    return Response.redirect('https://grain.test/authorize', 303);
  });
  const page = await worker.fetch(new Request(origin + '/groups/' + encodeURIComponent(group) + '/club'), env);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Selected book · Author/);
  const body = new URLSearchParams({ group, action: 'plan', book });
  for (const values of [['Opening', '1', '20'], ['Chapter 2', '', '']]) {
    ['sectionTitle', 'sectionFirst', 'sectionLast'].forEach((key, index) => body.append(key, values[index]));
  }
  const request = () => worker.fetch(new Request(origin + '/browser/club-space/meeting/begin', {
    method: 'POST', headers: { origin }, body,
  }), env);
  assert.equal((await request()).status, 303);
  body.append('sectionFirst', '21');
  assert.equal((await request()).status, 400);
  assert.equal(forwarded.mock.callCount(), 2);
});
