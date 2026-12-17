import test from 'node:test';
import assert from 'node:assert/strict';
import { mcp, resolveGroupInput } from '../src/mcp.mjs';
import { RequestError } from '../src/state.mjs';

const did = 'did:plc:overcommittedgroup000000';
const handle = 'overcommitted.example';

function service({ discover, members = [did] } = {}) {
  const seen = [];
  return {
    seen,
    viewer: () => ({ id: 'maya' }),
    groups: async () => [],
    discoverGroups: discover ?? (async ({ query }) => ({ groups: [{ id: did, name: 'Overcommitted', handle }]
      .filter(group => [group.id, group.handle].some(value => value.includes(query))) })),
    async group(id) {
      seen.push(id);
      if (!members.includes(id)) throw new RequestError(403, 'Not a member');
      return { id, name: 'Overcommitted' };
    },
  };
}

async function call(svc, group) {
  const response = await mcp(new Request('https://collective.test/mcp', { method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'collective_group', arguments: { group } } }) }), svc);
  return (await response.json()).result;
}

test('handle and DID give identical results and services see only the DID', async () => {
  const svc = service();
  const byDid = await call(svc, did);
  const byHandle = await call(svc, handle);
  const byAt = await call(svc, '@Overcommitted.Example');
  assert.deepEqual(byHandle, byDid);
  assert.deepEqual(byAt, byDid);
  assert.equal(byDid.isError, undefined);
  assert.deepEqual(svc.seen, [did, did, did]);
});

test('bare handles up to 253 characters pass schema validation', async () => {
  const long = `${'a'.repeat(63)}.${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(53)}.example`;
  assert.equal(long.length, 253);
  const svc = service({ discover: async () => ({ groups: [{ id: did, handle: long }] }) });
  assert.equal((await call(svc, long)).isError, undefined);
  assert.deepEqual(svc.seen, [did]);
});

test('membership is still checked against the resolved DID', async () => {
  const svc = service({ members: [] });
  const result = await call(svc, handle);
  assert.equal(result.isError, true);
  assert.equal(result.content[0].text, 'Not a member');
  assert.deepEqual(svc.seen, [did]);
});

test('invalid handles are rejected before resolution', async () => {
  let calls = 0;
  const svc = service({ discover: async () => { calls += 1; return { groups: [] }; } });
  for (const bad of ['bad_handle.example', '-x.example', 'x.1example', '@', 'a..b']) {
    await assert.rejects(resolveGroupInput(svc, bad), /Invalid group handle/);
  }
  assert.equal(calls, 0);
  assert.equal((await call(svc, 'bad_handle.example')).content[0].text, 'Invalid group handle');
});

test('a DID whose verified handle differs from the input is rejected', async () => {
  const svc = service({ discover: async ({ query }) => query === handle
    ? { groups: [{ id: did, handle }] } : { groups: [{ id: did, handle: 'someone-else.example' }] } });
  const result = await call(svc, handle);
  assert.equal(result.content[0].text, 'Group handle does not match the verified group');
  assert.deepEqual(svc.seen, []);
});

test('partial handle matches are never guessed', async () => {
  const svc = service({ discover: async () => ({ groups: [{ id: did, handle: 'overcommitted.example.org' }] }) });
  assert.equal((await call(svc, handle)).content[0].text, 'Group handle not found');
  assert.deepEqual(svc.seen, []);
});

test('resolver failure or incomplete directory gives a clear error', async () => {
  const failing = service({ discover: async () => { throw new Error('host down'); } });
  assert.equal((await call(failing, handle)).content[0].text, 'Group handle resolver unavailable');
  const partial = service({ discover: async () => ({ groups: [], incomplete: true }) });
  assert.equal((await call(partial, handle)).content[0].text, 'Group handle resolver unavailable');
  const none = service();
  delete none.discoverGroups;
  assert.equal((await call(none, handle)).content[0].text, 'Group handle resolver unavailable');
  assert.deepEqual([...failing.seen, ...partial.seen, ...none.seen], []);
});

test('ambiguous handles are rejected', async () => {
  const svc = service({ discover: async () => ({ groups: [{ id: did, handle }, { id: 'did:plc:other', handle }] }) });
  assert.equal((await call(svc, handle)).content[0].text, 'Group handle is ambiguous');
});

test('demo keys and DIDs pass through unchanged', async () => {
  const svc = service({ discover: async () => { throw new Error('unused'); } });
  assert.equal(await resolveGroupInput(svc, 'overcommitted'), 'overcommitted');
  assert.equal(await resolveGroupInput(svc, did), did);
});
