import assert from 'node:assert/strict';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { groupListCollection, groupListRecord } from '../src/group-list-records.mjs';
import { spaceGroupLists } from '../src/space-group-lists.mjs';
import worker from '../src/worker.mjs';

test('Space-backed list added by MCP appears once in the browser and stays private', async t => {
  const group = 'did:plc:bookclub';
  const actor = 'did:plc:member';
  const origin = 'https://collective.test';
  const { space } = clubSpaceTarget(group);
  const list = { uri: `${space}/${group}/${groupListCollection}/suggestions`, cid: 'fixture-list',
    repo: group, value: groupListRecord({ name: 'Suggestions', policy: { kind: 'anyMember' } }) };
  const rows = [list];
  let member = true;
  const binding = { async fetch(url, init) {
    const { operation, args } = JSON.parse(init.body);
    const caller = init.headers.get('authorization') === 'Bearer member'
      || init.headers.get('cookie') === 'fixture=member' ? actor : 'did:plc:outsider';
    if (operation === 'viewer') return Response.json({ id: caller, name: 'Reader', groupLists: true,
      mcpTools: ['collective_group_lists', 'collective_group_list', 'collective_add_list_item'] });
    if (operation === 'group') return Response.json({ id: group, name: 'Book Club' });
    const service = spaceGroupLists({ actor: caller,
      membership: async ({ actor: did, group: requested }) => member && did === actor && requested === group
        ? { did, roles: ['member'] } : undefined,
      records: async ({ space: requested, collection, uri, field, equals }) => {
        assert.equal(requested, space);
        return rows.filter(row => row.value.$type === collection && (!uri || row.uri === uri)
          && (!field || row.value[field] === equals));
      },
      resolveSource: async () => ({ title: 'Test Edition', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq' }),
      createEntry: async ({ collection, rkey, record, expectedList }) => {
        assert.deepEqual(expectedList, { uri: list.uri, cid: list.cid });
        const uri = `${space}/${group}/${collection}/${rkey}`;
        rows.push({ uri, cid: 'fixture-entry', repo: group, value: record });
        throw new Error('Simulated response lost after the commit');
      },
    });
    try { return Response.json(await service[operation](...args)); }
    catch (error) { return new Response(null, { status: error.status ?? 500 }); }
  } };
  const env = { GROUPS: binding, MCP_ORIGIN: origin, MCP_ISSUER: 'https://issuer.test' };
  const fetch = (input, init) => worker.fetch(new Request(input, init), env);
  const client = new Client({ name: 'space-list-test', version: '1' });
  t.after(() => client.close());
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', origin), {
    fetch, requestInit: { headers: { authorization: 'Bearer member' } },
  }));
  const add = args => client.callTool({ name: 'collective_add_list_item', arguments: args });
  const args = { group, list: 'suggestions', retryId: 'fixture-add-1',
    source: { kind: 'book', uri: 'at://did:plc:public/buzz.bookhive.book/edition' } };
  const first = await add(args);
  assert.equal(first.structuredContent.contributor, actor);
  assert.deepEqual((await add(args)).structuredContent, first.structuredContent);
  assert.equal(rows.length, 2);
  assert.equal((await add({ ...args, group: 'did:plc:other' })).isError, true);
  const page = async cookie => fetch(`${origin}/groups/${encodeURIComponent(group)}/lists`, { headers: { cookie } });
  assert.match(await (await page('fixture=member')).text(), /Suggestions.*Test Edition/s);
  assert.equal((await page('fixture=outsider')).status, 404);
  list.value = groupListRecord({ name: 'Suggestions', policy: { kind: 'selectedRoles', roles: ['admin'] } });
  assert.equal((await add({ ...args, retryId: 'fixture-add-2' })).isError, true);
  member = false;
  assert.equal((await page('fixture=member')).status, 404);
  assert.equal(rows.length, 2);
});
