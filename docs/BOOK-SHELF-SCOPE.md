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
  asks once to sign in again; the pending book is kept server side (the browser
  attempt store, keyed by the opaque attempt cookie), and runs only if the callback
  returns the same DID as the current session. The callback still fails if any
  requested scope is missing.
- Club book suggestions do **not** use this scope. They write a catalog reference
  (`at://did:plc:enu2j5xjlqsjaylv3du4myh4/buzz.bookhive.catalogBook/bk_…`) through the
  existing Space suggestion path and its existing Space consent.

## Explicit `repo:<nsid>` scopes vs lexicon declarations

Checked against the reference `@atproto/oauth-provider@0.30.0` and
`@atproto/oauth-scopes@0.6.0` (neither is installed in this repo; read from
`npm pack` tarballs):

- `oauth-provider/dist/request/request-manager.js` lines 189–201: at authorization
  request time the only lexicon lookup is `lexiconManager.getPermissionSetsFromScope(scope)`;
  a resolution failure becomes `invalid_scope`.
- `oauth-provider/dist/lexicon/lexicon-manager.js` lines 9–12 and 142–160:
  `getPermissionSetsFromScope` only considers scopes that parse as `IncludeScope`
  (`include:<nsid>`); every other scope, including `repo:…`, goes to `otherScopes`
  untouched.
- Same file, lines 32–44 (`buildTokenScope`): at token issuance only `include:`
  scopes are expanded from permission-set lexicons, and only bare `space:<type>`
  scopes look up a space declaration. `repo:` scopes pass through as written.
- `oauth-scopes/dist/scopes/repo-permission.js` lines 15–22 and 53–63: a `repo:`
  scope is parsed syntactically into collections and actions and matched against
  the requested collection/action; no lexicon is consulted.

So, in the reference implementation, an explicit `repo:buzz.bookhive.book?...`
scope needs no published lexicon or permission set; `buzz.bookhive.book` does not
have to resolve.

## Not yet verified

Acceptance of this scope by the stock/live issuer (the Bluesky PDS entryway at
bsky.social, and other self-hosted PDSes) is **UNVERIFIED** until an authorized
human signs in on a test account and confirms: the consent screen lists the
BookHive permission, the returned token scope contains it exactly (after
`normalizeScope`), and an add and a move land on the account's own PDS.
