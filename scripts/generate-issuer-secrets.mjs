// One-time: generate fresh issuer secrets and set each one as a Worker secret.
// Usage: node scripts/generate-issuer-secrets.mjs [--dry-run] [--out <file>]
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const kid = new Date().toISOString().slice(0, 10).replaceAll('-', '');
const secret = () => randomBytes(32).toString('base64url');
const jwk = (type, options, id, alg) => ({ ...generateKeyPairSync(type, options).privateKey.export({ format: 'jwk' }), kid: id, alg });

export function generateIssuerSecrets() {
  return {
    ISSUER_STORAGE_KEY: randomBytes(32).toString('base64'),
    ISSUER_COOKIE_KEYS: JSON.stringify([secret()]),
    ISSUER_JWKS: JSON.stringify({ keys: [jwk('rsa', { modulusLength: 2048 }, `collective-issuer-${kid}`, 'RS256')] }),
    ISSUER_PDS_KEYSET: JSON.stringify([jwk('ec', { namedCurve: 'P-256' }, `collective-atproto-${kid}`, 'ES256')]),
    ISSUER_BROWSER_PDS_KEYSET: JSON.stringify([jwk('ec', { namedCurve: 'P-256' }, `collective-browser-atproto-${kid}`, 'ES256')]),
    ISSUER_INTROSPECTION_SECRET: secret(),
    GROUPS_SERVICE_KEY: secret(),
  };
}

function put(name, value, config) {
  execFileSync('npx', ['wrangler', 'secret', 'put', name, '--config', config], { input: value, stdio: ['pipe', 'inherit', 'inherit'] });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const out = args.includes('--out') ? args[args.indexOf('--out') + 1] : join(homedir(), `collective-issuer-secrets-${kid}.json`);
  const secrets = generateIssuerSecrets();
  // wx: never overwrite an earlier backup. 0600: owner only.
  writeFileSync(out, JSON.stringify(secrets, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  process.stdout.write(`Wrote the new secrets to ${out} (owner-only).\n`);
  if (dryRun) {
    process.stdout.write('Dry run: no Worker secrets were changed.\n');
  } else {
    for (const [name, value] of Object.entries(secrets)) {
      put(name, value, 'wrangler.issuer.jsonc');
      process.stdout.write(`Set ${name} on collective-social-issuer.\n`);
    }
    // The website Worker authenticates to the issuer with the same key.
    put('GROUPS_SERVICE_KEY', secrets.GROUPS_SERVICE_KEY, 'wrangler.browser.jsonc');
    process.stdout.write('Set GROUPS_SERVICE_KEY on collective-social-browser.\n');
  }
  process.stdout.write(`\nNow save every value in ${out} to 1Password (one item, "Collective issuer secrets"),\n`
    + 'then delete the file: rm ' + out + '\n'
    + 'Cloudflare cannot show these values again. ISSUER_D1_TOKEN is unchanged.\n');
}
