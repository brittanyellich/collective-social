import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

function httpsUrl(value) {
  const url = value && URL.parse(value);
  if (url?.protocol !== 'https:' || url.username || url.password || url.hash) {
    throw new TypeError('Expected a pinned HTTPS OAuth URL');
  }
  return url;
}

const formEncode = (value) => new URLSearchParams({ value }).toString().slice('value='.length);

// The issuer must assign person DIDs as subjects for this resource. A
// client-credentials grant is never usable because it has no person subject.
// Inspect every request so a revoked token is rejected on the next call.
export function mcpIntrospection({
  issuer, resource, endpoint, clientId, clientSecret, fetch = globalThis.fetch, now = Date.now,
}) {
  httpsUrl(issuer);
  const resourceUrl = httpsUrl(resource);
  if (resourceUrl.pathname !== '/mcp' || resourceUrl.search) throw new TypeError('Expected the canonical MCP resource');
  const endpointUrl = httpsUrl(endpoint);
  if (!clientId || !clientSecret) throw new TypeError('Expected introspection client credentials');
  const basic = btoa(`${formEncode(clientId)}:${formEncode(clientSecret)}`);

  return async function authenticate(authorization) {
    const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization ?? '')?.[1];
    if (!token || token.length > 8192) return;

    let result;
    try {
      const response = await fetch(endpointUrl, {
        method: 'POST',
        headers: { authorization: `Basic ${basic}`, 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, token_type_hint: 'access_token' }),
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error('Introspection failed');
      result = await response.json();
    } catch {
      throw new RequestError(503, 'MCP authorization service unavailable');
    }

    const audiences = Array.isArray(result?.aud) ? result.aud : [result?.aud];
    const timestamp = Math.floor(now() / 1000);
    if (result?.active !== true || result.iss !== issuer
      || audiences.length !== 1 || audiences[0] !== resource || !Number.isInteger(result.exp) || result.exp <= timestamp
      || (result.nbf !== undefined && (!Number.isInteger(result.nbf) || result.nbf > timestamp))
      || !/^bearer$/i.test(result.token_type)
      || result.cnf !== undefined || result.subject_type !== 'person'
      || typeof result.sub !== 'string' || !groupDid.test(result.sub) || typeof result.scope !== 'string') return;
    return { actor: result.sub, subjectType: 'person', scopes: result.scope.split(' ').filter(Boolean), expiresAt: result.exp };
  };
}
