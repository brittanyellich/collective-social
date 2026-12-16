# Launch item 3: club settings and deploy

Turns on the discussion Space, website and MCP discussion, and member suggestions. Only Brittany runs these steps.

## Where each setting lives

| Setting | Where | Change |
| --- | --- | --- |
| `MCP_CLUB_READ`, `MCP_DISCUSSION`, `MCP_SUGGESTIONS` = `"true"` | `wrangler.browser.jsonc` `vars` (repo) | This PR. The website Worker `collective-social-browser` also serves `/mcp`. There is no separate MCP Worker. |
| `clubSpace` flags | Issuer config JSON, stored as the **`ISSUER_CONFIG_JSON` secret** on the `collective-social-issuer` Worker | Host only. See below. |

`wrangler.jsonc` (`collective-social`) is the demo Worker. Don't deploy it for this launch.

### Issuer `clubSpace` change (secret, host only)

Keep `group`, `steward` and every existing key. Set these values:

```diff
   "clubSpace": {
     "group": "did:plc:bnq5k43mh4ekjlqsktkzif3c",
     "steward": "<unchanged>",
+    "readAgenda": true,
+    "setupScheduleSpace": true,
+    "mcpRead": true,
+    "discussionSpace": true,
+    "readDiscussion": true,
+    "writeDiscussion": true,
+    "mcpDiscussion": true,
+    "mcpDiscussionWrite": true,
+    "suggestions": true,
+    "mcpSuggestions": true
   }
```

- `readAgenda` is required. `setupScheduleSpace: true` is required when `rehearsal` is `true`. Otherwise `mcpRead` is ignored and the issuer fails to start with "MCP suggestions need MCP club reads…".
- `audiences` must include the club Group Host audience from `groups.listings["did:plc:bnq5k43mh4ekjlqsktkzif3c"].audience`.
- If a pre-registered entry in `clients` has a `scope` field, add `collective:club:read collective:club:discussion:read collective:club:discussion:write collective:club:suggestions:read collective:club:suggestions:write` to it.

## Deploy, in order

Run these from a clean checkout of `main` that includes this PR. You need Node 24 and Docker running (the issuer builds a container image).

```sh
git switch main && git pull && npm ci && npm test

# 0. Read-only: note the versions you would roll back to, and check the website secrets.
npx wrangler deployments list --config wrangler.issuer.jsonc
npx wrangler deployments list --config wrangler.browser.jsonc
npx wrangler secret list --config wrangler.browser.jsonc   # expect GROUPS_SERVICE_KEY

# 1. Validate the edited issuer JSON locally (no network). Keep the old file as issuer.previous.json.
node -e '
const c = JSON.parse(require("fs").readFileSync(process.argv[1]));
const s = c.clubSpace, need = ["readAgenda","mcpRead","discussionSpace","readDiscussion","writeDiscussion","mcpDiscussion","mcpDiscussionWrite","suggestions","mcpSuggestions"];
const bad = need.filter(k => s?.[k] !== true);
if (s?.rehearsal === true && s.setupScheduleSpace !== true) bad.push("setupScheduleSpace");
const aud = c.groups?.listings?.[s?.group]?.audience;
if (!aud || !c.audiences?.includes(aud)) bad.push("audiences/listing for club group");
console.log(bad.length ? "Fix: " + bad.join(", ") : "Config OK");
' /private/path/issuer.json

# 2. Issuer: new secret, then deploy the code and container so it restarts with it.
npx wrangler secret put ISSUER_CONFIG_JSON --config wrangler.issuer.jsonc < /private/path/issuer.json
npx wrangler deploy --config wrangler.issuer.jsonc

# 3. Website and MCP Worker (deploys the three MCP_* vars).
npx wrangler deploy --config wrangler.browser.jsonc

# 4. Smoke check.
bash scripts/smoke-launch.sh
```

Deploy the issuer before the website. Otherwise the Worker briefly offers MCP scopes that the issuer doesn't grant yet.

`wrangler deploy` replaces plain-text vars with the ones in the file. Secrets are kept. If someone set `MCP_*` or other plain vars in the dashboard, they are replaced by the file's values.

## Roll back

- **Website and MCP:** `npx wrangler rollback --config wrangler.browser.jsonc` (to the previous version). If you only need to hide the features, set the three vars to `"false"` and deploy again.
- **Issuer config:** `npx wrangler secret put ISSUER_CONFIG_JSON --config wrangler.issuer.jsonc < issuer.previous.json`, then `npx wrangler deploy --config wrangler.issuer.jsonc` to restart the container.
- **Issuer code:** `npx wrangler rollback <version-id> --config wrangler.issuer.jsonc`, using the version from step 0.
- Turning flags off doesn't delete any records. Members' suggestions and discussion records stay in their own repos.

## After the deploy

1. Steward: website → group → **Create discussion Space** → approve in Grain.
2. Members sign in again once on the website to approve the discussion and suggestion permissions, and reconnect the MCP client.
3. Run sections 3 and 4 of `docs/TESTING.md`.
