import { randomBytes } from 'node:crypto';
import { clubSpaceTarget, provisionClubSpace } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

export function clubSpaceConsent({ origin, hostOrigin, group, attempts, clientFor, canProvision, report = () => {} }) {
  const redirectUri = new URL('/browser/club-space/callback', origin).href;
  const { scope } = clubSpaceTarget(group);
  const validState = /^[a-zA-Z0-9_-]{22,128}$/;

  return {
    async begin(actor, target) {
      if (!groupDid.test(actor ?? '') || target !== group || !await canProvision(actor, group)) {
        throw new RequestError(403, 'Space creation requires group administrator permission');
      }
      const state = randomBytes(32).toString('base64url');
      const { url, callbackState } = await clientFor(state).authorize(group, {
        scope: 'atproto ' + scope, state, redirect_uri: redirectUri,
      });
      if (url.origin !== hostOrigin) throw new RequestError(502, 'Unexpected Group Host authorization server');
      if (!validState.test(callbackState ?? '')) throw new RequestError(502, 'Group Host callback state unavailable');
      await attempts.set(callbackState, { actor, applicationState: state, expires: Date.now() + 600_000 });
      return url;
    },
    async complete(actor, params) {
      const state = params.get('state');
      report('callback', {
        hasState: !!state, stateLength: state?.length ?? 0, issuerMatches: params.get('iss') === hostOrigin,
        hasCode: params.has('code'), refused: params.has('error'),
      });
      if (!validState.test(state ?? '') || params.get('iss') !== hostOrigin) {
        throw new RequestError(403, 'Group Space approval is invalid');
      }
      // Only the initiating signed-in browser may consume the single-use attempt.
      const issued = await attempts.get(state);
      report('attempt', { found: !!issued, memberMatches: issued?.actor === actor });
      if (!issued || issued.actor !== actor || issued.expires <= Date.now()) {
        throw new RequestError(403, 'Group Space approval expired or belongs to another account');
      }
      const saved = await attempts.take(state);
      if (!saved || !await canProvision(actor, group)) throw new RequestError(403, 'Group Space approval is no longer valid');
      let result;
      try {
        result = await clientFor(saved.applicationState).callback(params, { redirect_uri: redirectUri });
      } catch (error) {
        report('exchange-failed', { oauthError: error?.name === 'OAuthResponseError' });
        throw error;
      }
      const { session, state: callbackState, approver } = result;
      try {
        const token = await session.getTokenInfo();
        const audienceMatches = typeof token.aud === 'string' && URL.parse(token.aud)?.href === new URL(hostOrigin).href;
        report('grant', {
          stateMatches: callbackState === saved.applicationState, memberMatches: approver === actor,
          issuerMatches: token.iss === hostOrigin, audienceMatches,
        });
        if (callbackState !== saved.applicationState || approver !== actor || token.iss !== hostOrigin || !audienceMatches) {
          throw new RequestError(403, 'Group Space approval did not match this browser and host');
        }
        try {
          return await provisionClubSpace({ group, session });
        } catch (error) {
          report('space-failed', { status: error instanceof RequestError ? error.status : 502 });
          throw error;
        }
      } finally {
        await session.signOut();
      }
    },
  };
}
