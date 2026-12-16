import { randomBytes } from 'node:crypto';
import { clubSpaceTarget, provisionClubSpace } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

export function clubSpaceConsent({ origin, hostOrigin, group, attempts, clientFor, canProvision, rehearsal = false, schedule = false,
  callbackPath = '/browser/club-space/callback',
  scope = 'atproto ' + clubSpaceTarget(group, { rehearsal, schedule }).scope,
  retainSession = false,
  afterApproval = ({ session }) => provisionClubSpace({ group, session, rehearsal, schedule }),
}) {
  const redirectUri = new URL(callbackPath, origin).href;
  const validState = /^[a-zA-Z0-9_-]{22,128}$/;

  return {
    async begin(actor, target, intent) {
      if (!groupDid.test(actor ?? '') || target !== group || !await canProvision(actor, group)) {
        throw new RequestError(403, 'Space creation requires group administrator permission');
      }
      const state = randomBytes(32).toString('base64url');
      const { url, callbackState } = await clientFor(state).authorize(group, {
        scope: typeof scope === 'function' ? scope(intent) : scope, state, redirect_uri: redirectUri,
      });
      if (url.origin !== hostOrigin) throw new RequestError(502, 'Unexpected Group Host authorization server');
      if (!validState.test(callbackState ?? '')) throw new RequestError(502, 'Group Host callback state unavailable');
      await attempts.set(callbackState, { actor, applicationState: state, ...(intent && { intent }), expires: Date.now() + 600_000 });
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
      const { session, state: callbackState, approver } = await clientFor(saved.applicationState).callback(params, { redirect_uri: redirectUri });
      let installed = false;
      try {
        const token = await session.getTokenInfo();
        if (approver !== actor) {
          throw Object.assign(new RequestError(403, 'Group approval came from another Grain account'), { reason: 'account' });
        }
        if (callbackState !== saved.applicationState || token.iss !== hostOrigin || typeof token.aud !== 'string' || URL.parse(token.aud)?.href !== new URL(hostOrigin).href) {
          throw new RequestError(403, 'Group Space approval did not match this browser and host');
        }
        const approved = await afterApproval({ session, approver, actor, intent: saved.intent });
        installed = true;
        return approved;
      } finally {
        if (!retainSession || !installed) await session.signOut();
      }
    },
  };
}
