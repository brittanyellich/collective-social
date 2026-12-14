import { mcpAtprotoConsent } from './mcp-atproto-consent.mjs';

const interactionId = /^[A-Za-z0-9_-]{1,160}$/;

// Call these hooks from the issuer's authenticated interaction handler.
// The issuer supplies its own interaction ID and verified person DID.
export function mcpIssuerBridge({ interactionPath, completed, ...consentOptions }) {
  const consent = mcpAtprotoConsent({
    ...consentOptions,
    async finish({ interaction, actor }) {
      await completed.set(interaction, { actor });
      return interactionPath(interaction);
    },
  });

  return {
    async begin({ uid, accountId, join, directory, memberships, club, spaceWrites }) {
      if (!interactionId.test(uid ?? '')) throw new TypeError('Invalid issuer interaction');
      return consent.begin({ actor: accountId, interaction: uid, join, directory, memberships, club, spaceWrites });
    },
    callback: consent.callback,
    async resumeLogin(uid) {
      if (!interactionId.test(uid ?? '')) return;
      return (await completed.take(uid))?.actor;
    },
    async resume({ uid, accountId }) {
      if (!interactionId.test(uid ?? '')) return false;
      const result = await completed.take(uid);
      return result !== undefined && result.actor === accountId;
    },
  };
}
