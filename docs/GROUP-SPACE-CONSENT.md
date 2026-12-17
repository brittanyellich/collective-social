# Per-group club write consent

Signing in no longer asks for any `space:` permission. The base browser grant is:

- `atproto`
- the Group Host RPC scopes (memberships, members, Space record reads, and group profile / `requestJoin` when browser join is on)
- `repo:buzz.bookhive.book?action=create&action=update` (shelves, see BOOK-SHELF-SCOPE.md)

So a first sign-in no longer shows "Spaces on overcommitted.dev — Write".

## First write to a club

When a member posts a discussion response, marks a section read, or suggests or withdraws a book:

1. The issuer re-checks live membership and the discussion Space policy (`canWriteSpace`). Non-members, or members the policy doesn't let write, get a 403: no consent, no write.
2. If a session already holds the needed scope, the write runs directly. Sessions are checked in this order:
   - the **base browser session**. Sign-ins from before this change carry the old static Overcommitted scopes, so they keep writing with no new consent.
   - the **per-group write session** for this actor and group.
3. Otherwise the write is stored server side under an opaque, single-use, 10-minute cookie (`__Host-collective-space-consent`) and the member sees `/club-writes/approve`: which club it's for, what it allows, Continue / Cancel.
4. Continue re-checks membership, then sends the member to their PDS with only that group's scopes, through a **separate OAuth client** (`/browser/space-consent/client.json`). Its session lives in its own store, partitioned by group and keyed by actor. The base browser and shelf session is never replaced or downgraded.
5. On `/browser/space-consent/callback`: the attempt is taken once. The returned session's DID and `token.sub` must match the stored actor, and so must the signed-in browser. All four scopes must be granted. Membership is checked again, then the stored write runs once. The group, section, action and body come only from the stored intent; callback query parameters are ignored apart from the OAuth ones.
6. Cancel, refusal, another account or missing scopes: the intent is dropped, any new per-group session is signed out, nothing is written, and the page shows a calm notice (`?space=cancelled|declined|other-account|unavailable|failed`). Logs carry only our reason and the error class.

Retries are safe. Responses and suggestions use record keys derived from the form's `requestId`, and progress uses the section ID. A replayed callback finds no attempt, and a write whose response was lost is found again by reading the Space back.

### One consent per club

The per-group client asks for all of that club's member writes at once: response create, progress create, suggestion create and suggestion delete. A member approves once per club, and after that, mark read, suggest and withdraw need no further prompts.

For Overcommitted (`did:plc:bnq5k43mh4ekjlqsktkzif3c`):

```
atproto
space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=create
space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.progress&action=create
space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.suggestion&action=create
space:app.collectivesocial.group.space?authority=did%3Aplc%3Abnq5k43mh4ekjlqsktkzif3c&skey=book-club-discussion&collection=app.collectivesocial.group.suggestion&action=delete
```

### Page controls

Flags are derived per control, in `spaceWrites.{response,progress,suggest,withdraw}`, each `{ canAsk, has }`:

- `canAsk`: a signed-in, current member whose group policy permits writing. The control shows, and submitting goes to the interstitial if the grant is missing. No token is needed for this. Today the policy check is the same for every collection; it is still evaluated per control.
- `has`: a granted session holds that control's exact scope. Older sessions may hold only some of the static scopes. A held scope writes directly; a missing one routes to consent, which then asks for all four.

Reply/post uses `response`, Mark section read (thread and Home) uses `progress`, Suggest uses `suggest`, and Withdraw uses `withdraw`. The server rechecks before every write. Signed-out viewers, read-only members and non-members see no write controls and never trigger a scope request.

## Space scope requirements

- Explicit-collection `space:` scopes (`authority` + `skey` + `collection` + `action`) need no declaration lookup: the PDS can display and enforce them as written. A collection-less `space:` scope would need the PDS to look up the Space's declaration to show what it covers, so we never request one, and never a wildcard.
- Each group's discussion Space must already exist and carry `skey=book-club-discussion` with these collections. A steward creates it with the existing discussion Space setup.

## Today: one configured club

The issuer configures one club (`clubSpace.group`), so there is one per-group client. Supporting more clubs means one client metadata document and session partition per group, built the same way.

MCP (`mcp-atproto-consent`, `mcpDiscussionWrites`, `mcpSuggestionWrites`) and steward flows are unchanged.
