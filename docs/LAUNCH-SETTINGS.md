# Production config, secrets and deploy

Collective deploys like Brittany's other apps. Config lives in the repo. Only real secrets are Worker secrets. A GitHub Actions workflow, run by hand, does the deploy.

## Where each setting lives

| What | Where |
| --- | --- |
| Issuer URLs, Group Host listing and audience, `clubSpace` group and flags (stewards are the group's live Grain admins), registered clients (without secrets), D1 account and database IDs | `config/issuer.json` (committed, copied into the issuer image) |
| `MCP_CLUB_READ`, `MCP_DISCUSSION`, `MCP_SUGGESTIONS`, origins | `wrangler.browser.jsonc` `vars` |
| Issuer secrets (below) | Worker secrets on `collective-social-issuer`, one per value |
| `GROUPS_SERVICE_KEY` | Worker secret on **both** `collective-social-issuer` and `collective-social-browser` (same value) |
| `CLOUDFLARE_API_TOKEN` (secret), `CLOUDFLARE_ACCOUNT_ID` (variable) | GitHub environment `production` |

The website Worker `collective-social-browser` also serves `/mcp`. `wrangler.jsonc` is the demo Worker and isn't deployed.

The old `ISSUER_CONFIG_JSON` secret isn't read any more. After a successful deploy, Brittany may delete it with `npx wrangler secret delete ISSUER_CONFIG_JSON --config wrangler.issuer.jsonc`.

## Issuer secrets

The old values are lost, so all of them are regenerated once by `scripts/generate-issuer-secrets.mjs`.

| Secret | What it is | What regenerating it breaks |
| --- | --- | --- |
| `ISSUER_STORAGE_KEY` | 32-byte AES key that encrypts issuer storage in D1 | Everything stored before: website sessions, MCP grants and tokens, and members' saved PDS sessions. Old rows read as absent and get overwritten, so nothing errors, but **everyone signs in again** and **MCP clients reconnect**. |
| `ISSUER_COOKIE_KEYS` | Signs the issuer's sign-in and consent cookies | Sign-ins in progress during the deploy must start again. |
| `ISSUER_JWKS` | RSA key that signs the issuer's ID tokens | Nothing extra (MCP access tokens are opaque and already reset by the storage key). |
| `ISSUER_PDS_KEYSET` | ES256 key for the MCP AT Protocol client (`/atproto/jwks.json`) | MCP PDS grants. Members approve the PDS permission again on reconnect. New key IDs avoid stale PDS caches. |
| `ISSUER_BROWSER_PDS_KEYSET` | ES256 key for the website AT Protocol client (`/browser/atproto/jwks.json`) | Website PDS sessions. Members sign in again. |
| `ISSUER_INTROSPECTION_SECRET` | Secret for the issuer's internal token-check client `collective-mcp-verifier` | Nothing outside the issuer. |
| `GROUPS_SERVICE_KEY` | Shared key the website Worker uses to call the issuer | Must match on both Workers. The script sets both. |
| `ISSUER_D1_TOKEN` | Cloudflare API token for D1 | **Not regenerated**. It is still set. Replace it only if it is lost or expired. |
| `ISSUER_CLIENT_SECRETS` (optional) | JSON `{ "client_id": "secret" }` for confidential pre-registered clients | None are configured. The committed client is public (PKCE), and new MCP clients self-register. |

Steward-created Spaces, group lists and members' records are not affected. They live on the Group Host and members' PDSes.

## One-time setup (Brittany)

1. Merge the PR. In GitHub → Settings → Environments, create `production` with secret `CLOUDFLARE_API_TOKEN` and variable `CLOUDFLARE_ACCOUNT_ID` (`adf874842159d9b3330e115c709d28fd`). The token needs Workers Scripts edit, Workers Routes/Custom Domains edit on `collectivesocial.app`, Containers edit and Cloudflare Images/registry push (the same scopes as crate-projects).
2. Check the values marked "please confirm" in the PR description in `config/issuer.json`.
3. Generate and set secrets, from a checkout of `main`, logged in with `npx wrangler login`:
   ```sh
   npm ci
   node scripts/generate-issuer-secrets.mjs
   ```
   It writes `~/collective-issuer-secrets-<date>.json` (owner-only), sets the seven issuer secrets plus `GROUPS_SERVICE_KEY` on the website Worker. **Save every value in 1Password**, then delete the file. Use `--dry-run` to only write the file.
   Until the next deploy, the running issuer keeps using the old `ISSUER_CONFIG_JSON`, and only the website's `GROUPS_SERVICE_KEY` changes. So MCP group tools fail between this step and step 4. Do steps 3 and 4 together.
4. GitHub → Actions → **Deploy Collective** → Run workflow on `main`.

## Deploy (every time after that)

Actions → **Deploy Collective** → Run workflow. It runs the tests, deploys the issuer (Docker image build), then the website Worker with `--keep-vars`, then retries `scripts/smoke-launch.sh` for about five minutes.

## Roll back

- **Website:** `npx wrangler rollback --config wrangler.browser.jsonc`.
- **Issuer:** `npx wrangler rollback <version-id> --config wrangler.issuer.jsonc`. Get the ID from `npx wrangler deployments list --config wrangler.issuer.jsonc`.
- **Config:** revert the commit and run the workflow again. Turning flags off deletes no records.
- **Secrets:** restore the previous values from 1Password with `npx wrangler secret put <NAME> --config wrangler.issuer.jsonc`. The first rollout has no full rollback: the old values are lost, and the website's old `GROUPS_SERVICE_KEY` is replaced. If it fails, fix forward (rerun the script or correct `config/issuer.json`, then run the workflow again).

## After the first deploy

1. Steward: website → group → **Create discussion Space** → approve in Grain.
2. Everyone signs in again on the website, and reconnects their MCP client.
3. Run sections 3 and 4 of `docs/TESTING.md`.
