# BookHive shelf scope

Browser sign-in asks for one extra permission so readers can add books to, and
move books between, their own BookHive shelves:

```
repo:buzz.bookhive.book?action=create&action=update
```

- Base browser sign-in client only (`browserPdsScopes` in `src/pds-service-auth.mjs`,
  used for the browser client metadata in `src/pilot-issuer.mjs`). Not a step-up client.
- No `delete`. The MCP client, Group Host grants and every club Space client are unchanged.
- Writes go to the signed-in reader's own repo on their DID-resolved PDS through
  their browser OAuth session. Title and authors always come from the canonical
  catalog repo (`did:plc:enu2j5xjlqsjaylv3du4myh4`), never from the form.
- Sessions from before this change keep reading normally. The first add or move
  shows a one-time page explaining the permission ("Continue to approve" /
  "Cancel") before any redirect. Cancel, a refused approval or an approval from
  another account returns to Shelves with a notice, drops the pending book and
  leaves the existing session alone. On approval the pending book is kept server side (the browser
  attempt store, keyed by the opaque attempt cookie), and runs only if the callback
  returns the same DID as the current session. The callback still fails if any
  requested scope is missing.
- Club book suggestions do **not** use this scope. They write a catalog reference
  (`at://did:plc:enu2j5xjlqsjaylv3du4myh4/buzz.bookhive.catalogBook/bk_…`) through the
  existing Space suggestion path and its existing Space consent.

## Explicit `repo:<nsid>` scopes vs lexicon and Space declarations

Checked against the reference `@atproto/oauth-provider@0.30.0` and
`@atproto/oauth-scopes@0.6.0` (neither is installed in this repo; read from
`npm pack` tarballs). The provider resolves lexicons for two kinds of scope,
not one:

- **`include:<nsid>` permission sets.** `oauth-provider/dist/request/request-manager.js`
  lines 189–201 call `lexiconManager.getPermissionSetsFromScope(scope)` at
  authorization time; a resolution failure becomes `invalid_scope`.
  `dist/lexicon/lexicon-manager.js` lines 9–12 and 142–160 only treat scopes that
  parse as `IncludeScope` this way.
- **Collection-less `space:<type>` grants.** Same file, lines 19–25
  (`getSpacesFromPermissions`) and 127–140 (`extractSpaceTypeNsids`): a `space:`
  permission without explicit collections is *required* to resolve its Space type
  declaration (it takes its collections from it); one that names collections is
  looked up only optionally, for display.

An explicit `repo:<nsid>?action=…` scope is neither. `oauth-scopes/dist/scopes/repo-permission.js`
lines 15–22 and 53–63 parse it syntactically into collections and actions and match
requests against those; no lexicon or Space declaration is consulted. So
`repo:buzz.bookhive.book?action=create&action=update` needs no published lexicon,
permission set or Space declaration in the reference implementation.

## Not yet verified

Acceptance of this scope by the stock/live issuer (the Bluesky PDS entryway at
bsky.social, and other self-hosted PDSes) is **UNVERIFIED** until an authorized
human signs in on a test account and confirms: the consent screen lists the
BookHive permission, the returned token scope contains it exactly (after
`normalizeScope`), and an add and a move land on the account's own PDS.
