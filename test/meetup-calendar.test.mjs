import assert from 'node:assert/strict';
import test from 'node:test';
import worker from '../src/worker.mjs';

test('calendar download requires club access and exports only the requested meetup', async t => {
  const group = 'did:plc:club';
  const eventKey = '3n3ungtvsp2s3';
  const origin = 'https://collective.test';
  const env = { BROWSER_ORIGIN: origin, GROUPS_ORIGIN: 'https://auth.collective.test',
    GROUPS_SERVICE_KEY: 'fixture-service-key' };
  const meeting = { name: 'Chapters 1, 2; 📚'.repeat(10),
    startsAt: '2026-12-18T09:00:00-08:00', createdAt: '2026-12-07T20:00:00Z' };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.searchParams.get('view'), 'group');
    const requested = url.searchParams.get('group');
    if (!init.headers.get('cookie')) return new Response(null, { status: 401 });
    if (requested !== group || init.headers.get('cookie') !== 'session=member') return new Response(null, { status: 404 });
    return Response.json({ group: { id: group, club: { meetings: [{ eventKey, meeting,
      section: { name: 'Opening', range: 'Pages 3–21' } }] } } });
  });
  const request = (target, key, cookie) => worker.fetch(new Request(
    `${origin}/groups/${encodeURIComponent(target)}/meetups/${key}.ics`, { headers: cookie ? { cookie } : {} }), env);
  assert.equal((await request(group, eventKey)).status, 303);
  assert.equal((await request(group, eventKey, 'session=outsider')).status, 404);
  assert.equal((await request('did:plc:other', eventKey, 'session=member')).status, 404);
  assert.equal((await request(group, '3n3ungtvsp2s4', 'session=member')).status, 404);
  const download = await request(group, eventKey, 'session=member');
  assert.equal(download.status, 200);
  assert.equal(download.headers.get('content-type'), 'text/calendar; charset=utf-8');
  assert.equal(download.headers.get('cache-control'), 'no-store');
  const data = await download.text();
  assert.ok(data.split('\r\n').every(line => new TextEncoder().encode(line).length <= 75));
  const unfolded = data.replaceAll('\r\n ', '');
  assert.ok(unfolded.includes('DTSTART:20261218T170000Z'));
  assert.ok(unfolded.includes('SUMMARY:Chapters 1\\, 2\\; 📚'));
  assert.ok(unfolded.includes('DESCRIPTION:Opening · Pages 3–21'));
});
