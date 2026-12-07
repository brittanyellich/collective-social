import { randomBytes } from 'node:crypto';
import { clubSpaceTarget, provisionClubSpace } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

export function clubSpaceConsent({ origin, hostOrigin, group, attempts, clientFor, canProvision }) {
  const redirectUri = new URL('/browser/club-space/callback', origin).href;
  const { scope } = clubSpaceTarget(group);
  const validState = /^[a-zA-Z0-9_-]{43}$/;

  return {
    async begin(actor, target) {
      if (!groupDid.test(actor ?? '') || target !== group || !await canProvision(actor, group)) {
        throw new RequestError(403, 'Space creation requires group administrator permission');
      }
      const state = randomBytes(32).toString('base64url');
      const url = await clientFor(state).authorize(group, {
        scope: 'atproto ' + scope, state, redirect_uri: redirectUri,
      });
      if (url.origin !== hostOrigin) throw new RequestError(502, 'Unexpected Group Host authorization server');
      await attempts.set(state, { actor, expires: Date.now() + 600_000 });
      return url;
    },
    async complete(actor, params) {
      const state = params.get('state');
      if (!validState.test(state ?? '') || params.get('iss') !== hostOrigin) {
        throw new RequestError(403, 'Group Space approval is invalid');
      }
      // Only the initiating signed-in browser may consume the single-use attempt.
      const issued = await attempts.get(state);
      if (!issued || issued.actor !== actor || issued.expires <= Date.now()) {
        throw new RequestError(403, 'Group Space approval expired or belongs to another account');
      }
      const saved = await attempts.take(state);
      if (!saved || !await canProvision(actor, group)) throw new RequestError(403, 'Group Space approval is no longer valid');
      const { session, state: callbackState, approver } = await clientFor(state).callback(params, { redirect_uri: redirectUri });
      try {
        const token = await session.getTokenInfo();
        if (callbackState !== state || approver !== actor || token.iss !== hostOrigin || token.aud !== hostOrigin) {
          throw new RequestError(403, 'Group Space approval did not match this browser and host');
        }
        return await provisionClubSpace({ group, session });
      } finally {
        await session.signOut();
      }
    },
  };
}
