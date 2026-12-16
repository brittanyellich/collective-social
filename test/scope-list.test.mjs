import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeScope, scopeList } from '../src/scope-list.mjs';
import { signInView } from '../src/view.mjs';

const requested = 'space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=create';
const rpc = 'rpc:org.atgrp.internal.getGroup?aud=did%3Aweb%3Agroups.grain.social%23atgrp';

test('scopes the PDS returns in its own normal form match the requested ones', () => {
  // The PDS formats with readable DIDs, as in @atproto/oauth-scopes.
  const granted = 'atproto ' + decodeURIComponent(requested).replace('#', '%23') + ' rpc:org.atgrp.internal.getGroup?aud=did:web:groups.grain.social%23atgrp';
  assert.deepEqual(scopeList(granted), ['atproto', requested, rpc]);
  assert.equal(normalizeScope(requested), requested);
  assert.deepEqual(scopeList(undefined), []);
});

test('the sign-in page says what went wrong', () => {
  assert.match(signInView({ failed: true, reason: 'permissions' }), /did not grant all the permissions/);
  assert.match(signInView({ failed: true, reason: 'toString' }), /Please try again/);
});
