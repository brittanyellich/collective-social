# Hosting contract

The public Worker owns the website, UI routes, and MCP on the same origin. Its trusted service binding is an adapter boundary for the authorized Atmosphere Groups and member PDS operations. It makes a POST to `https://groups.internal/collective` with `{operation,args}` and a channel header. The browser path passes its session cookie. MCP passes its bearer token. The adapter authenticates the corresponding channel before any operation and validates group membership and write scope for each request. It returns application DTOs rather than tokens or private upstream errors.

| Operation | Result |
| --- | --- |
| `viewer()` | The authenticated member's stable application ID and display name |
| `groups()` | Authorized group summaries |
| `group(id)` | Group summary, BookHive record references, current member reading, and a club with its book, sections and optional calendar event |
| `book(id)`, `shelves()` | BookHive records with canonical URIs and optional Popfeed collections |
| `review(id,stars,review)` | The resulting member-owned BookHive record, after a scoped PDS write |
| `add(group,book)` | Group after adding a book reference to authorized private group storage |
| `thread(group,section)`, `post(group,section,input)` | Scoped thread or created record for the authorized actor, with retry deduplication |

The actual hosted adapter is still required. Use browser and agent consent independently. A production connector needs its exact HTTPS resource metadata and resource-scoped OAuth tokens. Browser grants need durable protected storage and refresh across restarts. Reuse the verified PDS resolver and the Group Host reader inside that integration. Keep group lists, membership context, club meetings and discussion in authorized group storage. Personal status, reviews and shelves belong to their members' repositories. Production review UX should clearly indicate that updating an ordinary BookHive record writes to a public repository.

Use a separate Cloudflare preview name before redirecting the existing site. Verify OAuth callback registration, both clients' revocation, and private Group Host reads and writes with authorized test accounts before switching traffic.

## MCP-first pilot

Set `MCP_ORIGIN` to the exact HTTPS origin and `MCP_ISSUER` to the exact
Collective authorization-server issuer. MCP serves one canonical resource at
`/mcp` and advertises the issuer at
`/.well-known/oauth-protected-resource/mcp`. Keep Collective browser sign-in
separate. The built-in Group Host MCP issues credentials for its own resource.
The Collective issuer must issue credentials for Collective's resource; the
adapter must check the pinned issuer, audience, expiry, revocation, active
membership and operation-specific grant before forwarding requests. The service
binding receives the expected issuer, resource and base scope on every MCP call.
These headers describe expected values and do not assert that a token is valid.

`collective_discover_groups` returns directory metadata only. Start with an
opt-in list of group DIDs and resolve each group's host and current policy.
Only include explicitly listed groups with public metadata and an open or approval-based join
policy. `collective_groups` remains the signed-in member's memberships.

`collective_join_group` requires explicit confirmation of the exact group and
separate `collective:groups:join` consent. Check both in the trusted adapter.
Recheck the listing, public metadata and live join policy at the point of join.
Use member-authorized service auth scoped to `org.atgrp.requestJoin` at the
verified host. If a policy changes before the host processes the request, the
host may return `pending`; never treat that as membership. Read back current
membership before returning group content. A group token cannot join as a person.

The preview uses a fictional directory and tests joining locally. Hosted
discovery and joins require the Collective issuer, trusted service binding and
an actual opt-in directory. The [Atmosphere Groups join spec](https://atmospheregroups.org/spec/lexicons/org-atgrp-requestJoin/)
defines joining a known group DID.

The MCP-first directory binding is implemented in
`src/mcp-directory-binding.mjs`. Mount it as a private service binding with
a deployment-pinned live `authenticate` function and the
`src/group-directory.mjs` adapter. The adapter uses operator-approved group
DIDs and their verified host origin and service-auth audience. The Node issuer verifies the public declaration and reads the public meta
Space without a person's credentials. The join call uses the real person's credential and confirms the
result with a fresh Group Host membership read. This binding implements
viewer, discovery, memberships and join; the other operations in the table still require
their hosted adapter.

The directory binding accepts `oauth: { issuer, resource, endpoint, clientId,
clientSecret }` to enable RFC 7662 introspection. Pin these in the private
binding and keep the secret in the deployment's secret store. The issuer and
resource must match the public Worker's metadata. Serve the standard issuer
metadata and support authorization code with PKCE and the exact MCP resource
indicator. Require an issuer that only sets `subject_type: person` for a
verified human AT Protocol identity and sets `sub` to that person's DID.
Introspection must return the configured `iss`, a sole `aud` of the exact
MCP resource, an expiring Bearer access token, and the authorized scopes.
Allow this confidential resource client to introspect access tokens. Keep
the separate browser resource and its credentials outside this client.
Collective checks active state on each request, with redirects disabled and
no acceptance during introspection outages. Upstream Group Host service
auth still needs a separate, member-authorized PDS grant for the same DID
and the exact Group Host audience and method.

The local rehearsal used a disposable OpenID Certified OAuth implementation
with scripted login and consent for fictional identities. It checked
authorization code with PKCE, wrong-resource rejection, and issuer
revocation while a separate browser-resource token stayed active. The
deployed issuer still needs real AT Protocol sign-in and durable grant
storage, plus the member-authorized PDS credential provider for production.

### PDS authorization for MCP

Pass `groups: { listings, readPublicMeta }` and `pdsOAuthClient` to the
directory binding to use member-authorized service credentials. Each listing
has a verified Group Host origin and an audience of the form
`did:…#atgrp` for Grain. Confirm the exact service fragment on each host. Use the same exact service audience when configuring
the AT Protocol OAuth metadata and requesting scopes with `groupPdsScopes`.
A member grant must include the exact method and audience.
The credential provider calls the member's verified PDS through the SDK's
DPoP session and sends only a short-lived service JWT onward to Group Host.

Use a dedicated AT Protocol OAuth client identity for MCP. Pass the encrypted
`oauthStore` adapters as `sessionStore` and `stateStore`, with their
`mcp-pds-session` and `mcp-pds-state` namespaces, a deployment secret holding
32 random bytes, and private durable storage with get/put/delete semantics.
Supply the SDK's session lock across instances so refresh rotation cannot
race. Callback state expires after ten minutes and should be swept by the
storage owner. Bind the single-use OAuth callback to the exact pending MCP
consent and verify the returned DID before issuing Collective credentials.
Keep the browser OAuth client and storage separate. The credential adapter
and encrypted stores are implemented here. The deployed AT Protocol login
and callback, secret and storage provisioning, and grant revocation at the
upstream PDS still require the hosted pilot. Local verification used real
Group Host and PDS service auth with disposable account-session fixtures for
the AT Protocol side.

### Connect the issuer callback

Mount `mcpAtprotoConsent().callback` at the AT Protocol client metadata's
exact HTTPS callback. In the issuer's consent handler, call `begin` with
the verified person DID and the server-owned MCP interaction ID. Serve the
response from the same origin as the callback. Use the encrypted
`mcp-pds-consent` store for `pending`, with transactional storage for
single-use callback consumption.

In `clientFor({ actor, attempt })`, construct the AT Protocol OAuth SDK
with an encrypted `mcp-pds-state` store partitioned by `attempt` and wrap
the shared MCP session store with `subjectSessionStore(store, actor)`.
Keep using the SDK's request lock. The SDK handles PKCE, DPoP, exchange,
and refresh. Implement `finish` in the issuer to resume the original
pending interaction for that DID and return its same-origin resume path.
The issuer still owns MCP grant issuance and revocation.

For the first hosted walkthrough, the operator can sign in with a real
AT Protocol account and grant access to an opted-in test group. Complete
the join in a fresh MCP client, confirm membership, then revoke the grant
and retry. That walkthrough needs the preview HTTPS origin, its OAuth
issuer, and the test group's verified host and DID.

The issuer can use `mcpIssuerBridge` to keep its interaction cookie on the
issuer's interaction route. Set `completed` to the encrypted
`mcp-pds-completed` store, and `interactionPath` to the issuer's same-origin
interaction route builder. After the person confirms MCP join access in
the issuer's authenticated interaction, pass its server-loaded UID and
account DID to `begin`. Mount `callback` at the registered AT Protocol
redirect URI. The callback creates a short-lived completion receipt and
redirects to the issuer interaction. There, re-load the interaction from the
issuer's own cookie and call `resume` with that trusted UID and DID.
Only issue the MCP join scope after `resume` succeeds. A discovery-only
consent needs no member PDS grant. The issuer's ordinary CSRF controls
still apply when a person submits its consent form.

For the single-instance Node issuer pilot, `openIssuerStorage(filename)`
backs the encrypted AT Protocol stores with SQLite. Set the filename on a
private persistent volume and reuse the same encryption key across restarts.
Open it when the issuer starts and close it during shutdown. A callback
receipt is consumed with an atomic delete. The OAuth SDK still owns the
session refresh lock. Keep the website and MCP resource on the Cloudflare
Worker. This storage is for the issuer's AT Protocol session and callback
data. The issuer also needs its own persistent OAuth token and grant adapter.

For the Node pilot using `oidc-provider`, open `openIssuerGrants({ filename,
secret, issuer })` and pass its `Adapter` class to the provider configuration.
Keep the database on the private persistent volume. Use a stable issuer URL
and deployment-managed encryption secret across restarts, plus separately
managed signing and cookie keys. Run `prune()` periodically and close the
database on shutdown. This adapter encrypts provider payloads, hashes lookup
keys, and removes tokens for the revoked grant. Issue browser and MCP grants
separately so revoking one does not revoke the other.

MCP refresh tokens (`src/issuer-refresh.mjs`): every MCP connection is
durable or fails. Clients must allow `refresh_token`: registration refuses
others, the issuer won't start with a static client lacking it, and
authorization and code exchange return `unauthorized_client`. The consent step
(`src/issuer-interaction.mjs`) adds `offline_access` to the grant next to the
approved scopes, so clients don't have to request it or send
`prompt=consent`; the consent page says the connection expires after 30 days without renewal, or
90 days at most. A grant from
before this change, without `offline_access`, gets a fresh consent page rather
than a silent code, and a code exchange without it returns `invalid_grant`.
Access tokens last at most an hour and never past the family's deadline.
Refresh tokens rotate on every use, expire after 30 idle days, and stop 90
days after the first code exchange whatever the rotation. Each use is an
atomic one-time claim in storage: a concurrent loser, or a duplicate by the
same client within 30 seconds, gets `503 temporarily_unavailable` with
`Retry-After` and revokes nothing; later reuse revokes the whole grant.
Refresh is bound to the client, resource and original scopes.
`/token/revocation` revokes the family. If storage fails the token request
returns `server_error` with no tokens; a failed rotation drops what it stored
and then releases its own claim so the client can retry.

### Run the Node issuer

Run `npm ci`, then `COLLECTIVE_ISSUER_CONFIG=/private/path/issuer.json npm run
issuer` on Node 24 LTS. The process binds loopback. Front it with a trusted
HTTPS reverse proxy that overwrites forwarded headers, and set `trustProxy`
to true for this topology. Keep the JSON and database on private storage.

The JSON contains `issuer` (the HTTPS origin), `resource` (the exact Worker
HTTPS `/mcp` URL), `filename` (database path), `storageKey` (32 random bytes
in base64), `cookieKeys`, `issuerJwks` (private issuer signing JWKS),
`pdsKeyset` (separate private ES256 AT Protocol client JWKs), `clients`
(registered MCP OAuth clients), and `introspection` (the Worker verifier's
OAuth client ID and secret). Configure `audiences` and `groups.listings` with
approved Group Host origins and service audiences. Set a high-entropy
`groupsServiceKey`.

On the Worker, set `MCP_ORIGIN` and `MCP_ISSUER` to the exact public
origins. For a Node pilot, `GROUPS_ORIGIN` is the HTTPS issuer origin and
`GROUPS_SERVICE_KEY` is the matching secret. The Worker uses this private
credential only for MCP requests to the issuer's group adapter. This route
still introspects the MCP access token and keeps member PDS credentials
inside the issuer process.

Use a separate preview origin and pre-register the client you will use for
the first walkthrough. The pilot exposes AT Protocol client metadata and
public signing keys under `/atproto`, the issuer's OAuth discovery and
token endpoints, and a sign-in screen that accepts a handle or DID. The issuer resolves the handle before binding consent to the account DID.

`collective_groups` reads memberships independently of the public directory.
A client requests `collective:groups:read` to show the tool. The issuer asks for
`org.atgrp.internal.getActorGroups` permission for the configured hosts, and
each host receives the authenticated member's DID as both caller and subject.
Configure optional `groups.hosts` with verified `{ origin, audience }` entries
to include a host even if it has no public listing. Include their audiences in
the issuer's `audiences` setting. The tool deduplicates results by group DID
and reports when a host fails or pagination reaches the read limit. Private
memberships stay out of `collective_discover_groups`.

MCP is served by the main website Worker at `https://collectivesocial.app/mcp`.
The earlier separate workers.dev MCP preview Worker has been retired.

### Backfill the public declaration index

For archive replay, keep archive credentials in the process that fetches the
export. Export newline-delimited Jetstream v2 JSON message envelopes from the
same US East stream, filtered to declaration commits and account events,
in increasing sequence order. Omit heartbeat and control frames.

```sh
node scripts/import-group-index.mjs /private/path/groups.sqlite < declarations.ndjson
```

Start a historical backfill in a fresh index file. The importer commits
each event and its cursor together. After interruption, `--resume` skips
events through the saved cursor. Point `groupIndexFilename` in the issuer
configuration to the imported file, and enable `publicGroupIndex`. The issuer
will resume its live feed from the saved cursor. Complete the export close
enough to the stream tip to be inside the live replay lookback. Keep archive
exports and the index database out of Git.

### Atmosphere Groups discovery contract

The [presence and discoverability spec](https://www.atmospheregroups.org/spec/#presence--discoverability)
defines `org.atgrp.declaration/self` as an optional public discovery marker.
A declaration identifies the group. The profile and join policy come from
`org.atgrp.about/self` and `org.atgrp.config/self` in the group's meta Space
(`org.atgrp.meta/self`). Public meta access applies to that Space only.
The pilot uses a configured list of candidates and verifies their declaration
at the Group Host. It can later consume an index of those public declarations.

On compatible hosts, the issuer uses `com.atproto.space.authorizeSpaceSync`
without a delegation token and reads the meta records with a signed,
short-lived Space credential. Private meta Spaces cannot issue this public
credential. Older custom bindings may use the beta
`org.atgrp.internal.getGroup` projection with a non-member directory identity.
Memberships and admission readback still use host adapters. Key the group
by DID so a handle change or migration does not change its Collective identity.
[Space sync guide](https://atproto.com/guides/space-sync)

Collective lists publicly declared groups that allow open joins or approval
requests. It shows the host's current policy. Invite-only groups stay out of
this join directory and can still appear in the member's own list.
`org.atgrp.requestJoin` uses service auth from the person. A pending
response is a join request, and admission still needs live membership readback.

#### Initialize a throwaway preview issuer

Once the two HTTPS origins, test account and group are approved, prepare a
local inputs JSON with `issuer`, `worker`, absolute `filename` for SQLite,
`clientCallback`, and `listings`. Key `listings` by each
group DID and set each value's verified `origin` and service `audience`.
The callback is the registered MCP client's callback. It is separate from
the issuer's AT Protocol callback at `/atproto/callback`.

```sh
node scripts/init-mcp-preview.mjs approved-inputs.json /private/path/issuer.json
```

The script writes a new mode-0600 issuer configuration with signing keys,
encryption and service secrets, and one public PKCE client named
`collective-mcp-pilot`. It refuses to overwrite an existing file. Keep the
output outside the repository and use it for issuer startup. Store the
matching `groupsServiceKey` as the Worker secret `GROUPS_SERVICE_KEY`.
The setup command does not start a tunnel, contact a PDS, or deploy a Worker.

### Public declaration index

Enable `publicGroupIndex: true` in the issuer JSON to add network candidates.
The issuer seeds SQLite from [Microcosm UFOs record samples](https://ufos-api.microcosm.blue/)
and follows the [Jetstream v2 live feed](https://bsky.network/docs/jetstream/)
for `org.atgrp.declaration/self` creates, updates and deletes. It persists the
replay cursor with updates. Seed samples do not override stream deletions.
Jetstream's live replay has a bounded lookback. If a saved cursor outlives the
lookback, restore coverage with a historical backfill before cutting over to
a fresh live cursor. UFOs samples alone are only a partial bootstrap.

`collective_discover_groups` accepts a name, handle or DID in `query`. Follow
`cursor` through the candidate pages, even when a page has no match.
[Slingshot](https://slingshot.microcosm.blue/) resolves indexed DIDs to their
current host for the pilot. The directory follows only configured host
origins, then checks the declaration and public meta policy on the host.
Only groups accepting a join or approval request show up. This index handles
public declarations and never ingests private memberships or club data.

The issuer keeps identity-only PDS sign-ins in a separate encrypted session
partition. Signing in to discover public groups leaves an existing scoped PDS
grant available for MCP joins and membership reads.

The issuer also partitions upstream PDS sessions by requested join and
membership permissions. It looks up a session for the exact method and
audience being called. Adding membership consent can therefore leave an
earlier join session available, and failure of one upstream session does not
prevent using a separate session with the required grant.

### Browser sign-in preview

Set `browserOrigin` and a separate confidential AT Protocol client keyset
(`browserPdsKeyset`) in the Node issuer configuration. The setup script can
initialize them from an optional exact HTTPS `browser` origin in the inputs.
Set `BROWSER_ORIGIN` on the intended browser Worker and connect that Worker
to the issuer with the private service key. Serve its separate public
AT Protocol metadata and JWKS under `/browser/atproto/` on the issuer.
The registered callback at the browser origin is `/browser/callback`.

The browser uses its own encrypted PDS session and an opaque, secure
browser cookie. Issuer restarts reuse the SQLite file and encryption key.
The browser cookie lasts up to 400 days, subject to browser policy, and the
SDK can restore and renew the upstream session while the PDS grant remains
valid. The signed-in route checks the live PDS session. Sign-out clears the
cookie and revokes the browser account’s PDS session without touching its
MCP grant. Browser sign-in requests the read scopes needed for memberships and reading.
Club content needs a separate authorized connection.

The browser reading preview asks for `getActorGroups` and `listMembers` for
the configured hosts. It checks the signed-in account's current membership
before reading a group's roster, and uses those members' public BookHive
records to render reading activity. The signed-in member's shelves use
BookHive and Popfeed. The public PDS reader uses the SDK's server-side
network protections. This preview does not yet load club meetings,
reading lists, or discussions from group Spaces.

### Private club Space pilot

Set the issuer's optional `clubSpace` object with `group` and `steward` DIDs
to expose setup for that approved steward on that group page. The group must
have a pinned HTTPS host in `groups.listings`. The reference Group Host uses
Space Lexicon discovery to describe the type in the consent screen. Its
creation procedure checks the scoped grant, steward role and policy. Verify
the deployed host's approval and readback behavior before enabling the
feature for other groups. Collective's group OAuth client metadata is served at
`/browser/club-space/client.json` on the issuer. Its callback is
`/browser/club-space/callback` on the browser origin.

The pilot requires an active browser session, a separate Group Host approval,
and the Group Host's approving-member field in the token response. The
temporary provisioning grant is revoked after policy readback. Existing
browser sign-in and MCP consent use their own sessions.
### Private group-owned lists

The local list prototype uses demo storage. The Space record definitions in
`lexicons/collective` describe the next storage layer. The group's DID and
its verified private Space identify the owner. An entry's `list` is scoped
to the list collection in that same Space. Book and episode entries use a
strong reference resolved from the source PDS. Links use HTTPS.

Before enabling this feature on either hosted preview, exercise an actual
write with a disposable group. Confirm that a group-authorized writer can
persist records owned by that group and that changing the steward leaves
the list available. The adapter must check current membership on reads and
current contribution policy on writes, derive the contributor from the
authenticated session, and preserve a single entry across retries. Verify
that the same entry is visible over MCP and the browser, and that a second
group cannot read or modify it. Group Host membership projections and
public meta Space access alone do not grant this write authority.

A trusted Worker binding can opt in to the shared list service by returning
`groupLists: true` in its authenticated viewer projection. The browser list
route and MCP list tools then use that binding. The list service verifies
group-owned record addresses and derives attribution from the authenticated
actor. Its writer must condition creation on the list policy version it read.
The local test emulates that host boundary. The existing Node preview issuer
still needs a live Group Host adapter, including policy version checks and
a scoped record-writing grant, before it can advertise this capability.

For an approved, separate steward-only write rehearsal, set
`clubSpace.rehearsal` to `true` in the preview issuer. This switches the
setup button and its OAuth scope to the unlisted `book-club-rehearsal`
Space. Provisioning there grants admins only list and list-item creation as
the group. Members only read. The original `book-club` Space has a different
address and this operation leaves it alone. Record writing requires a
separate OAuth grant and is a later step.

### Member discussion prerequisites

The discussion pilot reads the configured group's private Space using the
signed-in member's Group Host service authorization. Member writes also
require the intended roles to have own-repo write access in the Space
policy, and the member's PDS to grant the exact response and progress
collection scopes. The reference Group Host harness publishes Space
Lexicons to a dedicated repo so its test PDS can resolve them before
granting Space scopes.

Before enabling member writes, verify that the member PDS can resolve
`app.collectivesocial.group.space` and grants both requested scopes.
Group-owned rehearsal writes exercise a different OAuth flow. They do not
verify member writes through a personal PDS.

### Production config and deploy

Production reads the committed `config/issuer.json` (no secrets) and one
Worker secret per secret value: `ISSUER_STORAGE_KEY`, `ISSUER_COOKIE_KEYS`,
`ISSUER_JWKS`, `ISSUER_PDS_KEYSET`, `ISSUER_BROWSER_PDS_KEYSET`,
`ISSUER_INTROSPECTION_SECRET`, `GROUPS_SERVICE_KEY` and `ISSUER_D1_TOKEN`.
The issuer refuses to start if the committed file contains a secret or a
secret is missing. The local `COLLECTIVE_ISSUER_CONFIG` file path still
works for development. Deploy with the manual **Deploy Collective** GitHub
Actions workflow. See `docs/LAUNCH-SETTINGS.md` for the secret list, the
one-time `scripts/generate-issuer-secrets.mjs` and rollback.

### Cloudflare-hosted issuer storage

The issuer container can use D1 instead of its local SQLite file. Set
`d1.account` and `d1.database` in `config/issuer.json` and set
`ISSUER_D1_TOKEN` as a Worker secret. Use a dedicated database
and a credential scoped to D1 access for the production account. Keep the
storage key, cookie keys, and the issuer and AT Protocol signing keysets as
Worker secrets, saved in 1Password, and reuse them on replacement. Set the issuer origin
to `https://auth.collectivesocial.app` and browser origin to
`https://collectivesocial.app` for production.

Both storage paths keep encrypted payloads. D1 initialization creates the
tables if needed. It does not import the preview database. The one-time
callback read uses a single DELETE RETURNING statement. Before switching the
apex, verify issuer metadata and browser sign-in, then replace the hosted
container and check that the browser session survives and a revoked MCP
fixture grant remains revoked.

### Steward rehearsal list editor

The browser list editor is off by default. Enable it with
`clubSpace.editRehearsalList` on the rehearsal issuer only after checking the
Space's group-admin permissions. Adding a book can be enabled independently.
Enable `clubSpace.renameRehearsalList` only after the Group Host allows
`action=update` on `app.collectivesocial.group.list`. The original rehearsal
policy provides only list creation and item creation permissions. Adding a
BookHive book uses the existing `action=create` item permission.

Each form requests its own Group Host approval and stores the intended
operation in single-use OAuth state. It can only target the existing
`space-rehearsal` list. The editor rechecks admin membership and the list's
contribution policy, and discards the group grant after the callback. The
list revision check before item creation is an app check. The reference
Space write schemas do not provide an atomic cross-record condition, so
this flow stays restricted to the rehearsal steward and test list.

### Browser Groups directory

The signed-in Groups page searches the configured group listings by name,
handle, or DID. The issuer verifies each public declaration and public
Group Host metadata, and keeps existing memberships under **My groups**.
It uses the verified listings for this first browser rollout. The broader
discovery index remains available through the MCP directory.

Set `groups.browserJoin` to `true` on the browser issuer to enable Join and
Request to join. Existing sessions can still read memberships. Users
authorize the Group Host join and verification RPCs when signing in to
Collective; MCP consents stay separate. Each submission re-verifies the
admission policy and sends the request as the signed-in person. A pending
request shows a confirmation, and successful admission opens the group
after the host confirms membership. Persistent request status and
cancellation need separate Group Host integration.

### Dynamic client registration

Set `"registration": { "enabled": true }` in the issuer JSON to let MCP clients
such as Claude.ai, Claude Code and Codex register themselves (RFC 7591) at
`/reg`. The issuer also serves its metadata at
`/.well-known/oauth-authorization-server` (RFC 8414) as well as
`/.well-known/openid-configuration`.

Registration is open, so the issuer accepts only public clients
(`token_endpoint_auth_method: none`, PKCE S256 required; `plain` and missing
challenges are rejected) using both the `authorization_code` and
`refresh_token` grants (the default when `grant_types` is omitted). One to five redirect URIs of up to 512 characters each:

- `registration.policy: "open"` (default) accepts any public HTTPS redirect in
  canonical form: lowercase letter/digit/hyphen hostname with at least one dot,
  default port only, no userinfo, fragment, wildcard, backslash, whitespace,
  percent-encoded host, trailing dot, dot segments, punycode (`xn--`) label, IP
  literal, or this issuer's own host. A URI must equal its parsed WHATWG `href`.
- `registration.policy: "allowlist"` is the rollback: HTTPS only on
  `registration.httpsHosts` (default `claude.ai`, `claude.com`, `chatgpt.com`,
  `agent.meta.ai`).
- Either policy accepts RFC 8252 loopback HTTP (`127.0.0.1`, `[::1]`, and
  `localhost` for existing CLIs) as a native client, which may use any port at
  authorize. HTTPS redirects match exactly at authorize and token.

Other metadata such as logos, JWKS, sector identifiers, request URIs and
scopes is dropped, so the issuer never fetches client-supplied URLs. No
registration access token is issued, so registrations can't be changed
afterwards. The consent page labels dynamically registered clients
"Unverified app" next to their self-chosen name and shows the host it returns
to (or "an app on this device" for loopback).

`POST /reg` is limited per client address to `registration.perAddress`
(default 10) and across the issuer to `registration.perHour` (default 200) per
hour, returning 429. With `trustProxy`, the address comes only from
`x-collective-client-ip`, which the ingress Worker sets from Cloudflare's
`CF-Connecting-IP` after dropping any client-supplied copy; requests without
it share one key. At `registration.maxClients` stored clients (default 5000)
it returns 503. Slots are reserved before oidc-provider stores the client, so
parallel requests can't overshoot. These counters live in one issuer process;
a restart resets the rate window, and several instances would each apply them.
Changing the policy never invalidates existing registrations. Registered
clients are stored without expiry; pruning never-used clients is a follow-up.

### MCP club reads

Set `clubSpace.mcpRead: true` (with `clubSpace.readAgenda: true`) in the
issuer JSON and `MCP_CLUB_READ=true` on the Worker to offer
`collective:club:read`. With that consent, `collective_group` returns the club
book, reading plan and meetups for the configured club group. The issuer asks
the member's PDS for a separate grant limited to `listMembers` and
`listSpaceRecords` at that group's Group Host, stored in its own session
partition so it can't widen or replace the join and membership grants. Each
call rechecks the member's live membership before reading the Space. The
Worker's 401 challenge now lists every supported scope, so clients that
register dynamically request the same set.

### Club discussion

`clubSpace.discussionSpace: true` adds a steward button that creates the
private `book-club-discussion` Space, where members may write their own
responses and progress. With `readDiscussion` and `writeDiscussion` the website
reads and writes discussion there. For MCP, set `clubSpace.mcpDiscussion`
(needs `mcpRead`) and optionally `mcpDiscussionWrite`, plus
`MCP_DISCUSSION=true` on the Worker. The member's PDS grant then also allows
creating response and progress records in that Space only.

`clubSpace.suggestions: true` (needs `discussionSpace` and club reads) adds a
member Suggestions page. Members create and delete suggestion records
(`app.collectivesocial.group.suggestion`) in their own repo in the discussion
Space; the page shows suggestions from current members only, and the steward
can add book suggestions to the group list through the usual list-edit
approval. For MCP, set `clubSpace.mcpSuggestions` (needs `mcpRead`) and
`MCP_SUGGESTIONS=true` on the Worker.
