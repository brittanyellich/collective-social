import { RequestError } from './state.mjs';

export const defaultRegistrationHosts = ['claude.ai', 'claude.com', 'chatgpt.com'];
// Exact HTTPS callbacks approved for clients whose hosts are not approved wholesale.
export const defaultRegistrationRedirects = ['https://agent.meta.ai/api/hatch/oauth/callback'];
const loopbacks = new Set(['127.0.0.1', '[::1]', 'localhost']);
const grantTypes = ['authorization_code', 'refresh_token'];

function invalid(message) {
  return new RequestError(400, message);
}

// RFC 7591 registration is open, so accept only public PKCE clients whose
// redirects return to an approved HTTPS host or to the person's own machine.
export function registrationMetadata(body, { httpsHosts = defaultRegistrationHosts, httpsRedirects = defaultRegistrationRedirects } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected client metadata');
  const { redirect_uris: uris, token_endpoint_auth_method: auth = 'none', client_name: name } = body;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5) throw invalid('Expected one to five redirect_uris');
  let native = false;
  const redirects = uris.map(value => {
    const url = typeof value === 'string' && value.length <= 512 && URL.parse(value);
    if (!url || url.username || url.password || url.hash || value.includes('#')) throw invalid('Invalid redirect_uri');
    if (url.protocol === 'http:' && loopbacks.has(url.hostname)) {
      native = true;
      return url.href;
    }
    if (httpsRedirects.includes(value)) return value;
    if (url.protocol === 'https:' && !url.port && httpsHosts.includes(url.hostname)) return url.href;
    throw invalid('redirect_uri must use an approved HTTPS host or a loopback address');
  });
  if (auth !== 'none') throw invalid('Only public clients with PKCE can register');
  const grants = body.grant_types ?? grantTypes;
  if (!Array.isArray(grants) || !grants.includes('authorization_code') || grants.some(grant => !grantTypes.includes(grant))) {
    throw invalid('Only authorization_code and refresh_token grants are supported');
  }
  const responses = body.response_types ?? ['code'];
  if (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== 'code') throw invalid('Only the code response type is supported');
  const clientName = typeof name === 'string' ? name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '';
  return {
    redirect_uris: redirects, application_type: native ? 'native' : 'web', token_endpoint_auth_method: 'none',
    grant_types: [...new Set(grants)], response_types: ['code'], ...(clientName && { client_name: clientName }),
  };
}

// Reads and checks a Node registration request before oidc-provider sees it.
// Returns an error body, or replaces the request body with the checked metadata.
export async function screenRegistration(req, options) {
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    return { error: 'invalid_client_metadata', error_description: 'Expected application/json' };
  }
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 8192) return { error: 'invalid_client_metadata', error_description: 'Client metadata too large' };
  }
  try {
    const metadata = JSON.stringify(registrationMetadata(JSON.parse(text), options));
    req.body = metadata;
    req.headers['content-length'] = String(Buffer.byteLength(metadata));
  } catch (error) {
    const known = error instanceof RequestError;
    return { error: known && error.message.includes('redirect_uri') ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      error_description: known ? error.message : 'Expected JSON client metadata' };
  }
}

export function registrationFormActions(enabled) {
  return enabled ? ['http://127.0.0.1:*', 'http://localhost:*', 'http://[::1]:*'] : [];
}
