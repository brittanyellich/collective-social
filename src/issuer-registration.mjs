import { RequestError } from './state.mjs';

export const defaultRegistrationHosts = ['claude.ai', 'claude.com', 'chatgpt.com', 'agent.meta.ai'];
export const registrationPolicies = ['open', 'allowlist'];
const loopbacks = new Set(['127.0.0.1', '[::1]', 'localhost']);
const grantTypes = ['authorization_code', 'refresh_token'];

function invalid(message) {
  return new RequestError(400, message);
}

// A public HTTPS hostname in canonical lowercase LDH form: no IP literals,
// single labels, trailing dots, punycode labels or wildcards.
function publicHost(host, reserved) {
  const labels = host.split('.');
  if (labels.length < 2 || labels.some(label => !/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(label) || label.startsWith('xn--'))) return false;
  if (/^[0-9]+$/.test(labels.at(-1))) return false;
  return !reserved.some(name => host === name || host.endsWith('.' + name));
}

// RFC 7591 registration is open, so accept only public PKCE clients. The
// "open" policy allows any canonical public HTTPS redirect; "allowlist" keeps
// redirects to approved hosts. Loopback HTTP is always allowed as native.
export function registrationMetadata(body, { policy = 'open', httpsHosts = defaultRegistrationHosts, reservedHosts = [] } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('Expected client metadata');
  const { redirect_uris: uris, token_endpoint_auth_method: auth = 'none', client_name: name } = body;
  if (!Array.isArray(uris) || uris.length < 1 || uris.length > 5) throw invalid('Expected one to five redirect_uris');
  let native = false;
  const redirects = uris.map(value => {
    const url = typeof value === 'string' && value.length <= 512 && URL.parse(value);
    if (!url || url.username || url.password || url.hash || /[#*\\\s]/u.test(value) || url.href !== value) throw invalid('Invalid redirect_uri');
    if (url.protocol === 'http:' && loopbacks.has(url.hostname)) {
      native = true;
      return url.href;
    }
    if (url.protocol === 'https:' && !url.port && (policy === 'open' ? publicHost(url.hostname, reservedHosts)
      : httpsHosts.includes(url.hostname))) return url.href;
    throw invalid(policy === 'open' ? 'redirect_uri must use a public HTTPS host or a loopback address'
      : 'redirect_uri must use an approved HTTPS host or a loopback address');
  });
  if (auth !== 'none') throw invalid('Only public clients with PKCE can register');
  const grants = body.grant_types ?? grantTypes;
  if (!Array.isArray(grants) || grantTypes.some(grant => !grants.includes(grant)) || grants.some(grant => !grantTypes.includes(grant))) {
    throw invalid('Clients must use the authorization_code and refresh_token grants');
  }
  const responses = body.response_types ?? ['code'];
  if (!Array.isArray(responses) || responses.length !== 1 || responses[0] !== 'code') throw invalid('Only the code response type is supported');
  const clientName = typeof name === 'string' ? name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) : '';
  return {
    redirect_uris: redirects, application_type: native ? 'native' : 'web', token_endpoint_auth_method: 'none',
    grant_types: [...new Set(grants)], response_types: ['code'], ...(clientName && { client_name: clientName }),
  };
}

// Fixed-window registration limits per client address and across the issuer.
export function registrationLimiter({ perAddress = 10, total = 200, windowMs = 3_600_000, now = Date.now } = {}) {
  let start = now(), all = 0, seen = new Map();
  return address => {
    if (now() - start >= windowMs) {
      start = now(); all = 0; seen = new Map();
    }
    const used = seen.get(address) ?? 0;
    if (used >= perAddress || all >= total) return false;
    seen.set(address, used + 1);
    all += 1;
    return true;
  };
}

// Caps stored clients. The stored count is read once per refresh window; each
// reservation is counted synchronously, so parallel registrations in this
// process can't all pass the same check. Failed registrations still count
// until the next refresh, which errs towards refusing.
export function registrationCapacity({ count, max, refreshMs = 600_000, now = Date.now }) {
  let base, loaded = 0, reserved = 0;
  return async () => {
    if (!base || now() - loaded >= refreshMs) {
      loaded = now();
      reserved = 0;
      base = count();
    }
    let stored;
    try {
      stored = await base;
    } catch (error) {
      base = undefined;
      throw error;
    }
    if (stored + reserved >= max) return false;
    reserved += 1;
    return true;
  };
}

// Reads and checks a Node registration request before oidc-provider sees it.
// Returns an error body (with an HTTP status), or replaces the request body
// with the checked metadata. `allow` applies rate limits keyed by `address`
// (no address shares one key) and `reserve` claims a stored-client slot.
export async function screenRegistration(req, { allow, address, reserve, ...options } = {}) {
  if (allow && !allow((address ? address(req) : req.socket?.remoteAddress) || 'unknown')) {
    return { status: 429, error: 'temporarily_unavailable', error_description: 'Too many client registrations, try again later' };
  }
  if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    return { status: 400, error: 'invalid_client_metadata', error_description: 'Expected application/json' };
  }
  let text = '';
  for await (const chunk of req) {
    text += chunk;
    if (text.length > 8192) return { status: 400, error: 'invalid_client_metadata', error_description: 'Client metadata too large' };
  }
  let metadata;
  try {
    metadata = JSON.stringify(registrationMetadata(JSON.parse(text), options));
  } catch (error) {
    const known = error instanceof RequestError;
    return { status: 400, error: known && error.message.includes('redirect_uri') ? 'invalid_redirect_uri' : 'invalid_client_metadata',
      error_description: known ? error.message : 'Expected JSON client metadata' };
  }
  if (reserve && !await reserve()) {
    return { status: 503, error: 'temporarily_unavailable', error_description: 'Client registration is full, try again later' };
  }
  req.body = metadata;
  req.headers['content-length'] = String(Buffer.byteLength(metadata));
}

export function registrationFormActions(enabled) {
  return enabled ? ['http://127.0.0.1:*', 'http://localhost:*', 'http://[::1]:*'] : [];
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

// MCP consent copy. Dynamically registered clients choose their own names, so
// label them unverified and always show where the code will be sent.
export function consentPage({ client, redirectUri, staticClients, action, durable = false }) {
  const url = URL.parse(String(redirectUri ?? ''));
  const local = url?.protocol === 'http:' && loopbacks.has(url.hostname);
  const host = url?.host ?? 'unknown';
  const verified = !!client && (!staticClients || staticClients.has(client.clientId));
  const name = client?.clientName || host;
  const app = verified ? 'App: <strong>' + escapeHtml(name) + '</strong>.'
    : 'App: <strong>Unverified app</strong> calling itself “' + escapeHtml(name) + '”. Collective has not checked who runs it.';
  const destination = local ? 'an app on this device (<strong>' + escapeHtml(host) + '</strong>)' : '<strong>' + escapeHtml(host) + '</strong>';
  return '<!doctype html><title>Collective Social consent</title><h1>Connect your MCP client</h1>'
    + '<p>' + app + ' After you approve, you return to ' + destination + '. Only continue if you started this connection.</p>'
    + (durable ? '<p>The app stays connected until you disconnect it, or until it goes unused for 30 days, and for 90 days at most. It gets no more access than listed here.</p>' : '')
    + '<form method="post"><button>' + escapeHtml(action) + '</button></form>';
}
