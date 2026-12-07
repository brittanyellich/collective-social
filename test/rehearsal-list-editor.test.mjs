import assert from 'node:assert/strict';
import test from 'node:test';
import { clubSpaceTarget } from '../src/club-space.mjs';
import { groupListCollection, groupListItemCollection, groupListRecord } from '../src/group-list-records.mjs';
import { clubSpaceConsent } from '../src/club-space-consent.mjs';
import { editRehearsalList, rehearsalListEditScopes } from '../src/rehearsal-list-editor.mjs';

test('scoped browser consent renames the existing rehearsal list and adds a book only once', async () => {
  const group = 'did:plc:club';
  const actor = 'did:plc:steward';
  const origin = 'https://host.test';
  const { space } = clubSpaceTarget(group, { rehearsal: true });
  const prefix = `${space}/${group}/`;
  const listUri = prefix + groupListCollection + '/space-rehearsal';
  const policy = { kind: 'specificPeople', people: [actor] };
  const rows = new Map([[listUri, { uri: listUri, cid: 'list-original', repo: group,
    value: groupListRecord({ name: 'Collective test list', policy }) }]]);
  const writes = [];
  const scopes = rehearsalListEditScopes(group);
  let scope;
  let admin = true;
  let sequence = 0;
  let revoked = 0;
  let state;
  let currentCallback;
  const pending = new Map();
  const consent = clubSpaceConsent({
    origin: 'https://app.test', hostOrigin: origin, group,
    callbackPath: '/browser/club-space/edit/callback',
    attempts: { set: (key, value) => pending.set(key, value), get: key => pending.get(key),
      take(key) { const value = pending.get(key); pending.delete(key); return value; } },
    scope: intent => 'atproto ' + scopes[intent.action === 'rename' ? 0 : 1],
    canProvision: did => did === actor,
    clientFor: () => ({
      authorize(did, options) {
        assert.equal(did, group);
        scope = options.scope;
        state = options.state;
        currentCallback = String(++sequence).padStart(22, 'a');
        return { url: new URL('/authorize', origin), callbackState: currentCallback };
      },
      callback() {
        return { state, approver: actor, session: { did: group,
          getTokenInfo: async () => ({ sub: group, aud: origin, iss: origin, scope }),
          async fetchHandler(path, options) {
            const { collection, rkey, repo, record, space: requested } = JSON.parse(options.body);
            assert.equal(repo, group);
            assert.equal(requested, space);
            const uri = prefix + collection + '/' + rkey;
            const method = path.split('.').at(-1);
            assert.equal(method, uri === listUri ? 'putRecord' : 'createRecord');
            const cid = 'changed-' + writes.length;
            writes.push(uri);
            rows.set(uri, { uri, cid, value: record, repo });
            return Response.json({ uri, cid });
          },
          signOut: async () => { revoked++; },
        } };
      },
    }),
    afterApproval: ({ intent, ...approval }) => editRehearsalList({
      ...approval, group, steward: actor, origin,
      membership: async () => ({ did: actor, roles: admin ? ['admin'] : ['member'] }),
      records: async ({ collection, uri, field, equals }) => [...rows.values()]
        .filter(row => row.value.$type === collection && (!uri || row.uri === uri) && (!field || row.value[field] === equals)),
      resolveSource: async () => ({ title: 'Fixture Book', cid: 'bafyreihj3atvf43auv436hjr74rdgmg7tijx3x3aw7u72f47hpucngjfhq' }),
    }, intent),
  });
  async function submit(intent) {
    await consent.begin(actor, group, intent);
    return consent.complete(actor, new URLSearchParams({ state: currentCallback, iss: origin }));
  }

  const name = 'Future book club books';
  assert.equal((await submit({ action: 'rename', name })).uri, listUri);
  assert.deepEqual(rows.get(listUri).value, groupListRecord({ name, policy }));
  await assert.rejects(consent.complete(actor, new URLSearchParams({ state: currentCallback, iss: origin })), /expired/);
  const add = { action: 'add', uri: 'at://did:plc:catalog/buzz.bookhive.book/fixture', retryId: 'fixture-add-1' };
  const entry = await submit(add);
  assert.deepEqual(await submit(add), entry);
  assert.equal(rows.get(entry.uri).value.$type, groupListItemCollection);
  assert.equal(rows.get(entry.uri).value.contributor, actor);
  assert.deepEqual(writes, [listUri, entry.uri]);
  await assert.rejects(consent.begin('did:plc:outsider', group, add), /administrator/);
  await assert.rejects(consent.begin(actor, 'did:plc:other', add), /administrator/);
  admin = false;
  await assert.rejects(submit({ action: 'rename', name: 'Unauthorized rename' }), /admin role/);
  assert.equal(rows.get(listUri).value.name, name);
  assert.equal(revoked, 4);
});
