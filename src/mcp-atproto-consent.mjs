import { groupDid } from './group-directory.mjs';
import { scopeList } from './scope-list.mjs';
import { groupPdsScopes } from './pds-service-auth.mjs';

const cookie = '__Host-collective-pds';
const nonce = /^[a-f0-9]{64}$/;
const responseHeaders = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' };

function redirect(location, value) {
  const age = value ? 600 : 0;
  return new Response(null, { status: 303, headers: {
    ...responseHeaders, location, 'set-cookie': `${cookie}=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Lax`,
  } });
}

// The issuer calls begin after it verifies the person and the pending MCP
// interaction. clientFor partitions SDK state by attempt and rejects writes
// to its session store for any other DID.
export function mcpAtprotoConsent({ callbackUrl, audiences, pending, clientFor, finish }) {
  const callback = new URL(callbackUrl);
  if (callback.protocol !== 'https:' || callback.username || callback.password || callback.search || callback.hash) {
    throw new TypeError('Expected an HTTPS AT Protocol callback');
  }

  return {
    async begin({ actor, interaction, join = true, directory = false, memberships = false, club = [], spaceWrites = [] }) {
      if (!groupDid.test(actor) || typeof interaction !== 'string' || !interaction) {
        throw new TypeError('Expected a verified person and pending MCP interaction');
      }
      const attempt = Array.from(crypto.getRandomValues(new Uint8Array(32)),
        (byte) => byte.toString(16).padStart(2, '0')).join('');
      const scope = groupPdsScopes(audiences, { directory, joinAccess: join, memberships, club, spaceWrites });
      const client = clientFor({ actor, attempt, scope });
      const authorization = await client.authorize(actor, { scope, state: attempt, redirect_uri: callback.href });
      await pending.set(attempt, { actor, interaction, scope });
      return redirect(authorization.href, attempt);
    },
    async callback(request) {
      const url = new URL(request.url);
      if (request.method !== 'GET' || url.origin !== callback.origin || url.pathname !== callback.pathname) {
        return new Response(null, { status: 404, headers: responseHeaders });
      }
      const failed = () => new Response('AT Protocol consent could not be completed. Start the MCP connection again.',
        { status: 400, headers: responseHeaders });
      const attempt = (request.headers.get('cookie') ?? '').split(';')
        .map((pair) => pair.trim()).find((pair) => pair.startsWith(cookie + '='))?.slice(cookie.length + 1);
      if (!nonce.test(attempt ?? '') || !url.searchParams.has('state')) return failed();
      const record = await pending.take(attempt);
      if (!record) return failed();
      try {
        const { session, state } = await clientFor({ actor: record.actor, attempt, scope: record.scope })
          .callback(url.searchParams, { redirect_uri: callback.href });
        if (state !== attempt || session.did !== record.actor) return failed();
        const info = await session.getTokenInfo();
        if (info.sub !== record.actor) return failed();
        const granted = new Set(scopeList(info.scope));
        if (!record.scope.split(' ').every((permission) => granted.has(permission))) return failed();
        const resume = new URL(await finish({ interaction: record.interaction, actor: record.actor }), callback);
        if (resume.origin !== callback.origin || resume.username || resume.password) return failed();
        return redirect(resume.href, '');
      } catch {
        return failed();
      }
    },
  };
}
