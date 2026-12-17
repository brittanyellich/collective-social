import { Provider, errors } from 'oidc-provider';
import { ConsumeConflict } from './issuer-grants.mjs';

// Inbound MCP refresh policy. Every MCP connection is durable or fails: clients
// must support refresh tokens and the grant must hold offline_access. The
// refresh token family keeps the issue time of its first token
// (oidc-provider's `iiat`, set at code exchange right after consent), so the
// absolute deadline is never moved by rotation.
export const refreshIdle = 30 * 24 * 60 * 60;
export const refreshAbsolute = 90 * 24 * 60 * 60;
export const accessTtl = 60 * 60;
export const rotationGrace = 30;
export const retryAfter = 1;

const seconds = () => Math.floor(Date.now() / 1000);
const refreshRequired = 'This app must support refresh tokens to connect';

export const refreshCapable = client => !!client?.grantTypeAllowed?.('refresh_token');

// True only when the person's consent put offline_access on the grant.
export function offlineGrant(grant) {
  return !!grant && grant.getOIDCScopeFiltered(new Set(['offline_access'])) === 'offline_access';
}

// Static clients are checked at startup so a bad config fails loudly.
export function assertRefreshClients(clients) {
  const missing = clients.filter(client => !client.grant_types?.includes('refresh_token')).map(client => client.client_id);
  if (missing.length) throw new TypeError('MCP clients must allow refresh_token grants: ' + missing.join(', '));
}

// The consent step: resource scopes the person approved, plus openid when
// requested and offline_access for refresh-capable clients. offline_access is
// only added next to resource scopes the grant really holds.
export function applyConsent(grant, { resource, scopes, client, requested }) {
  if (scopes.length) grant.addResourceScope(resource, scopes.join(' '));
  const oidc = [];
  if (requested.has('openid')) oidc.push('openid');
  if (grant.resources?.[resource] && refreshCapable(client)) oidc.push('offline_access');
  if (oidc.length) grant.addOIDCScope(oidc.join(' '));
  return grant;
}

function familyDeadline(token) {
  return Number.isInteger(token?.iiat) ? token.iiat + refreshAbsolute : undefined;
}

function retryRefresh() {
  const error = new errors.TemporarilyUnavailable('refresh token is being rotated; retry shortly');
  error.status = error.statusCode = 503;
  return error;
}

export function refreshConfiguration() {
  return {
    // Clients don't have to ask for offline_access or send prompt=consent:
    // refresh tokens follow the consented grant, and a code exchange without
    // one fails before any token is returned.
    issueRefreshToken(ctx, client) {
      if (!refreshCapable(client)) throw new errors.UnauthorizedClient(refreshRequired);
      if (!offlineGrant(ctx.oidc.entities.Grant)) {
        throw Object.assign(new errors.InvalidGrant(), { error_description: 'consent does not cover a lasting connection; connect again' });
      }
      return true;
    },
    expiresWithSession: ctx => !(refreshCapable(ctx.oidc.client) && offlineGrant(ctx.oidc.entities.Grant)),
    // Grants from before durable refresh lack offline_access: ask for consent
    // again instead of silently issuing a code for them.
    async loadExistingGrant(ctx) {
      const fresh = ctx.oidc.result?.consent?.grantId;
      const id = fresh || ctx.oidc.session.grantIdFor(ctx.oidc.client.clientId);
      const grant = id ? await ctx.oidc.provider.Grant.find(id) : undefined;
      return grant && !fresh && !offlineGrant(grant) ? undefined : grant;
    },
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

// The one-time artifact each token request claimed, so recovery only ever
// releases its own claim.
const claims = new WeakMap();

// Durable adapter wrapper. consume() is an atomic conditional claim; the
// loser of a concurrent refresh is told to retry before anything is minted.
// A same-client duplicate of a just-rotated token also gets a retryable 503;
// later reuse reaches oidc-provider's replay handling, which revokes the grant.
export function refreshAdapter(Base) {
  return class RefreshAdapter extends Base {
    async find(id) {
      const payload = await super.find(id);
      if (this.model !== 'RefreshToken' || !payload?.consumed) return payload;
      const ctx = Provider.ctx;
      if (ctx?.oidc?.route === 'token' && ctx.oidc.params?.grant_type === 'refresh_token'
        && ctx.oidc.client?.clientId === payload.clientId && seconds() - payload.consumed <= rotationGrace) {
        throw retryRefresh();
      }
      return payload;
    }

    async consume(id) {
      try {
        await super.consume(id);
      } catch (error) {
        if (!(error instanceof ConsumeConflict)) throw error;
        if (this.model === 'RefreshToken') throw retryRefresh();
        throw new errors.InvalidGrant('grant already used');
      }
      const ctx = Provider.ctx;
      if (ctx) claims.set(ctx, { model: this.model, id });
    }
  };
}

// After a failed token request: drop any access token or successor it stored,
// and release the refresh token it claimed only once that cleanup worked, so
// the client can retry. Also adds Retry-After to rotation retries.
export function refreshRecovery(provider) {
  return async (ctx, next) => {
    await next();
    if (ctx.status === 503 && ctx.body?.error === 'temporarily_unavailable') ctx.set('retry-after', String(retryAfter));
    if (ctx.status < 400 || ctx.oidc?.route !== 'token') return;
    const { AccessToken: access, RefreshToken: successor, RotatedRefreshToken: rotated } = ctx.oidc.entities ?? {};
    const claim = claims.get(ctx);
    try {
      if (access?.jti) await provider.AccessToken.adapter.destroy(access.jti);
      if (claim?.model !== 'RefreshToken' || rotated?.jti !== claim.id) return;
      if (successor?.jti && successor !== rotated) await provider.RefreshToken.adapter.destroy(successor.jti);
      await provider.RefreshToken.adapter.release(claim.id);
    } catch {
      // The predecessor stays consumed; the client must reconnect.
    }
  };
}

// Rejects authorization requests from clients that can't hold a refresh token.
export function refreshAuthorization(provider) {
  return async (ctx, next) => {
    if (ctx.path === '/auth' && ctx.method === 'GET') {
      const clientId = ctx.query.client_id;
      const client = typeof clientId === 'string' ? await provider.Client.find(clientId).catch(() => undefined) : undefined;
      if (client && !refreshCapable(client)) {
        ctx.status = 400;
        ctx.set('cache-control', 'no-store');
        ctx.body = { error: 'unauthorized_client', error_description: refreshRequired };
        return;
      }
    }
    await next();
  };
}
