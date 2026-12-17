import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { groupDid } from '../src/group-directory.mjs';
import { groupPdsScopes } from '../src/pds-service-auth.mjs';

function origin(value) {
  const url = typeof value === 'string' && URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.origin !== value) throw new Error('Expected an exact HTTPS origin');
  return value;
}

function callback(value) {
  const url = typeof value === 'string' && URL.parse(value);
  if (!url || url.username || url.password || url.hash) throw new Error('Invalid MCP client callback');
  if (url.protocol !== 'https:' && (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('Expected HTTPS or a loopback MCP callback');
  }
  return url.href;
}

function prepare(input) {
  const issuer = origin(input.issuer);
  const worker = origin(input.worker);
  if (issuer === worker) throw new Error('Use distinct issuer and Worker origins');
  if (typeof input.filename !== 'string' || !isAbsolute(input.filename)) {
    throw new Error('Use an absolute SQLite path on private storage');
  }
  const entries = Object.entries(input.listings ?? {});
  if (!entries.length || entries.some(([did]) => !groupDid.test(did))) throw new Error('Expected opted-in group DIDs');
  for (const [, host] of entries) origin(host.origin);
  const audiences = [...new Set(entries.map(([, host]) => host.audience))];
  groupPdsScopes(audiences);
  const clientCallback = callback(input.clientCallback);
  const port = input.port ?? 4400;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid loopback port');
  const secret = () => randomBytes(32).toString('base64url');
  const jwk = (type, options, kid, alg) => ({
    ...generateKeyPairSync(type, options).privateKey.export({ format: 'jwk' }), kid, alg,
  });
  return {
    issuer,
    resource: worker + '/mcp',
    port,
    trustProxy: true,
    filename: input.filename,
    storageKey: secret(),
    cookieKeys: [secret()],
    groupsServiceKey: secret(),
    issuerJwks: { keys: [jwk('rsa', { modulusLength: 2048 }, 'collective-issuer', 'RS256')] },
    pdsKeyset: [jwk('ec', { namedCurve: 'P-256' }, 'collective-atproto', 'ES256')],
    ...(input.browser && { browserOrigin: origin(input.browser),
      browserPdsKeyset: [jwk('ec', { namedCurve: 'P-256' }, 'collective-browser-atproto', 'ES256')] }),
    audiences,
    groups: { listings: input.listings },
    publicGroupIndex: true,
    clients: [{ client_id: 'collective-mcp-pilot', redirect_uris: [clientCallback],
      token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }],
    introspection: { client_id: 'collective-mcp-verifier', client_secret: secret() },
  };
}

const [inputs, output, ...extra] = process.argv.slice(2);
if (!inputs || !output || extra.length) {
  process.stderr.write('Usage: node scripts/init-mcp-preview.mjs approved-inputs.json private-issuer.json\n');
  process.exit(2);
}
try {
  const config = prepare(JSON.parse(readFileSync(inputs, 'utf8')));
  writeFileSync(output, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write('Created a private issuer configuration.\n');
} catch (error) {
  const message = error instanceof SyntaxError ? 'Invalid input JSON' :
    error.code === 'EEXIST' ? 'Output already exists. Reuse it to preserve existing keys.' : error.message;
  process.stderr.write(message + '\n');
  process.exitCode = 1;
}
