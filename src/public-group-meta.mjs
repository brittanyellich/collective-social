import { P256Keypair } from '@atproto/crypto';
import { createSpaceSigHeaders, parseSpaceToken } from '@atproto/space';
import { RequestError } from './state.mjs';

export function publicGroupMeta({ fetch = globalThis.fetch } = {}) {
  async function request(host, method, { params, ...init } = {}) {
    const url = new URL('/xrpc/' + method, host.origin);
    if (params) url.search = new URLSearchParams(params);
    const response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(5000) });
    const answer = await response.json();
    if (response.ok) return answer;
    if (response.status === 404 || ['SpaceNotFound', 'SpaceDeleted', 'RepoDeactivated'].includes(answer.error)) return;
    throw new RequestError(502, 'Public group metadata unavailable');
  }
  return async function readPublicMeta(host, did) {
    const space = `at:space/${did}/org.atgrp.meta/self`;
    const keypair = await P256Keypair.create();
    const authorized = await request(host, 'com.atproto.space.authorizeSpaceSync', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ space, credentialKey: keypair.did() }),
    });
    if (!authorized) return;
    const { payload } = parseSpaceToken('credential', authorized.credential);
    if (payload.iss !== did || payload.sub !== space || payload.cnf?.kid !== keypair.did()) {
      throw new RequestError(502, 'Public Space credential mismatch');
    }
    const { headers } = await createSpaceSigHeaders({
      authorization: 'Atproto-Space-Credential ' + authorized.credential, audience: did, keypair,
    });
    async function record(collection) {
      const result = await request(host, 'com.atproto.space.listRecords',
        { headers, params: { repo: did, space, collection, limit: 20 } });
      return result?.records.find(item => item.collection === collection && item.rkey === 'self'
        && item.value?.$type === collection)?.value;
    }
    const [about, config, identity] = await Promise.all([
      record('org.atgrp.about'), record('org.atgrp.config'),
      request(host, 'com.atproto.repo.describeRepo', { params: { repo: did } }),
    ]);
    if (!config || identity?.did !== did || typeof identity.handle !== 'string') return;
    return { handle: identity.handle, displayName: about?.displayName, joinPolicy: config.joinPolicy };
  };
}
