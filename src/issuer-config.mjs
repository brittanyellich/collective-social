// The committed issuer config holds everything public. Each secret comes from
// its own environment variable (a Worker secret in production).

// The container trusts only this header for the client address. The ingress
// Worker sets it from Cloudflare's CF-Connecting-IP and drops any client copy.
export const clientAddressHeader = 'x-collective-client-ip';

export const issuerSecrets = {
  ISSUER_STORAGE_KEY: { path: ['storageKey'] },
  ISSUER_COOKIE_KEYS: { path: ['cookieKeys'], json: true },
  ISSUER_JWKS: { path: ['issuerJwks'], json: true },
  ISSUER_PDS_KEYSET: { path: ['pdsKeyset'], json: true },
  ISSUER_BROWSER_PDS_KEYSET: { path: ['browserPdsKeyset'], json: true, optional: true },
  ISSUER_INTROSPECTION_SECRET: { path: ['introspection', 'client_secret'] },
  GROUPS_SERVICE_KEY: { path: ['groupsServiceKey'] },
};

const secretFields = ['storageKey', 'cookieKeys', 'issuerJwks', 'pdsKeyset', 'browserPdsKeyset', 'groupsServiceKey', 'd1.token'];

export function issuerConfig(publicConfig, env) {
  const config = structuredClone(publicConfig);
  const leaked = secretFields.filter(field => field.split('.').reduce((value, key) => value?.[key], config) !== undefined);
  if (config.introspection?.client_secret !== undefined) leaked.push('introspection.client_secret');
  if (config.clients?.some(client => client.client_secret !== undefined)) leaked.push('clients[].client_secret');
  if (leaked.length) throw new TypeError('Keep secrets out of the committed issuer config: ' + leaked.join(', '));
  const missing = [];
  for (const [name, { path, json, optional }] of Object.entries(issuerSecrets)) {
    const raw = env[name];
    if (!raw) {
      if (!optional || (name === 'ISSUER_BROWSER_PDS_KEYSET' && config.browserOrigin)) missing.push(name);
      continue;
    }
    let value = raw;
    if (json) {
      try {
        value = JSON.parse(raw);
      } catch {
        throw new TypeError(name + ' must be JSON');
      }
    }
    const parent = path.slice(0, -1).reduce((target, key) => (target[key] ??= {}), config);
    parent[path.at(-1)] = value;
  }
  if (missing.length) throw new TypeError('Missing issuer secrets: ' + missing.join(', '));
  if (env.ISSUER_CLIENT_SECRETS) {
    const secrets = JSON.parse(env.ISSUER_CLIENT_SECRETS);
    config.clients = config.clients.map(client => secrets[client.client_id] ? { ...client, client_secret: secrets[client.client_id] } : client);
  }
  return config;
}

// The committed config ships in the image; each secret is its own Worker secret.
export function containerEnv(env) {
  const secrets = Object.fromEntries(Object.keys(issuerSecrets).filter(name => env[name]).map(name => [name, env[name]]));
  return { COLLECTIVE_ISSUER_PUBLIC_CONFIG: '/app/config/issuer.json', COLLECTIVE_ISSUER_D1_TOKEN: env.ISSUER_D1_TOKEN,
    ...(env.ISSUER_CLIENT_SECRETS && { ISSUER_CLIENT_SECRETS: env.ISSUER_CLIENT_SECRETS }), ...secrets };
}
