import { Provider, errors } from 'oidc-provider';

// Inbound MCP refresh policy. The refresh token family keeps the issue time of
// its first token (oidc-provider's `iiat`, set at code exchange right after
// consent), so the absolute deadline is never moved by rotation.
export const refreshIdle = 30 * 24 * 60 * 60;
export const refreshAbsolute = 90 * 24 * 60 * 60;
export const accessTtl = 60 * 60;
export const rotationGrace = 30;

const seconds = () => Math.floor(Date.now() / 1000);

export const refreshCapable = client => !!client?.grantTypeAllowed?.('refresh_token');

// True only when the person's consent put offline_access on the grant.
export function offlineGrant(grant) {
  return !!grant && grant.getOIDCScopeFiltered(new Set(['offline_access'])) === 'offline_access';
}

// The consent step: resource scopes the person approved, plus openid when
// requested and offline_access for refresh-capable clients. offline_access is
// only added next to resource scopes the grant really holds.
export function applyConsent(grant, { resource, scopes, client, requested }) {
  if (scopes.length) grant.addResourceScope(resource, scopes.join(' '));
  const held = !!grant.resources?.[resource];
  const oidc = [];
  if (requested.has('openid')) oidc.push('openid');
  if (held && refreshCapable(client)) oidc.push('offline_access');
  if (oidc.length) grant.addOIDCScope(oidc.join(' '));
  return grant;
}

function familyDeadline(token) {
  return Number.isInteger(token?.iiat) ? token.iiat + refreshAbsolute : undefined;
}

export function refreshConfiguration() {
  return {
    // Clients don't have to ask for offline_access, or send prompt=consent:
    // refresh tokens follow the consented grant.
    issueRefreshToken: (ctx, client) => refreshCapable(client) && offlineGrant(ctx.oidc.entities.Grant),
    expiresWithSession: ctx => !(refreshCapable(ctx.oidc.client) && offlineGrant(ctx.oidc.entities.Grant)),
    rotateRefreshToken: () => true,
    ttl: {
      Grant: refreshAbsolute + 60 * 60,
      RefreshToken(_ctx, token) {
        const remaining = familyDeadline(token) - seconds();
        if (!(remaining > 0)) throw new errors.InvalidGrant('refresh token is expired');
        return Math.min(refreshIdle, remaining);
      },
      AccessToken(ctx) {
        const deadline = familyDeadline(ctx?.oidc?.entities.RefreshToken);
        return deadline === undefined ? accessTtl : Math.max(1, Math.min(accessTtl, deadline - seconds()));
      },
    },
  };
}

// Durable adapter wrapper: a same-client duplicate use of a just-rotated
// refresh token gets a safe error instead of revoking the family. Later reuse
// reaches oidc-provider's replay handling, which revokes the grant.
export function refreshAdapter(Base) {
  return class RefreshAdapter extends Base {
    async find(id) {
      const payload = await super.find(id);
      if (this.model !== 'RefreshToken' || !payload?.consumed) return payload;
      const ctx = Provider.ctx;
      if (ctx?.oidc?.route === 'token' && ctx.oidc.params?.grant_type === 'refresh_token'
        && ctx.oidc.client?.clientId === payload.clientId && seconds() - payload.consumed <= rotationGrace) {
        throw new errors.InvalidGrant('refresh token was just rotated; use the latest refresh token');
      }
      return payload;
    }
  };
}

// If a rotation's successor or access token could not be stored, release the
// predecessor so the client can retry, and drop any half-written successor.
export function refreshRecovery(provider) {
  return async (ctx, next) => {
    await next();
    const rotated = ctx.oidc?.entities?.RotatedRefreshToken;
    if (ctx.status < 500 || !rotated) return;
    const successor = ctx.oidc.entities.RefreshToken;
    try {
      if (successor && successor !== rotated && successor.jti) await provider.RefreshToken.adapter.destroy(successor.jti);
      await provider.RefreshToken.adapter.release(rotated.jti);
    } catch {
      // The predecessor stays consumed; the client must reconnect.
    }
  };
}
