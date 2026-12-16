# Space declaration readiness (preparation only)

Nothing here has been published. DNS, schema records, settings and sign-ins are all unchanged.

## Current public state (checked 2026-12-16, read-only)

- `dig TXT _lexicon.group.collectivesocial.app`: **NXDOMAIN**.
- `_lexicon.collectivesocial.app` TXT: `did=did:plc:gi55y5ct7iha5ni3diqmdssp`. That DID is `at://collectivesocial.app`, with its PDS on leccinum.us-west.host.bsky.network.
- That repo has **no** `com.atproto.lexicon.schema` records. `getRecord …/app.collectivesocial.group.space` returns RecordNotFound.

NSID authority is every segment except the last, reversed. So `app.collectivesocial.group.space` and every `app.collectivesocial.group.*` record resolve through `group.collectivesocial.app`, not through the existing `_lexicon.collectivesocial.app`.

## Candidate

| Item | Value |
| --- | --- |
| DNS TXT label | `_lexicon.group.collectivesocial.app` |
| TXT value | `did=did:plc:gi55y5ct7iha5ni3diqmdssp` (the same publisher as `_lexicon.collectivesocial.app`) |
| Publisher repo | `did:plc:gi55y5ct7iha5ni3diqmdssp` (collectivesocial.app) |
| Public record | `at://did:plc:gi55y5ct7iha5ni3diqmdssp/com.atproto.lexicon.schema/app.collectivesocial.group.space` |
| Record value | `{ "$type": "com.atproto.lexicon.schema", ...lexicons/collective/group-space.json }` |

The Space type `app.collectivesocial.group.space` (`type: "space"`) is its own NSID, separate from every record collection it lists.

Publish these as well, all under the same label, publisher and collection, with rkey equal to the NSID. Their records live in the Space, so resolvers need them:
`app.collectivesocial.group.{agenda,response,progress,list,listitem,suggestion,place}`.
`app.collectivesocial.defs` resolves through `_lexicon.collectivesocial.app`, which already points at the same DID.

## Reconciliation diff (branch `prep/space-declaration`)

- `group-space.json` `collections`: adds **`app.collectivesocial.group.suggestion`**. It's actively written to the discussion Space (`src/space-club-suggestions.mjs`), but was missing from the declaration.
- New `group.suggestion.json`: record shape matches what `spaceClubSuggestions` writes (`item` `{kind, uri | url+title}`, `note` ≤500, `createdAt`).
- New `group.place.json`: object for free-text meetup places in the `community.lexicon.calendar.event` `locations` union (`src/club-meeting.mjs`).
- Kept unchanged: agenda, response, progress, list, listitem, `community.lexicon.calendar.event` and `com.atproto.space.policy`. These cover every collection used by the browser, MCP and steward paths across the four skeys:
  - `book-club`
  - `book-club-rehearsal` (list, listitem)
  - `book-club-schedule` (agenda, calendar event)
  - `book-club-discussion` (response, progress, suggestion, policy)
- `test/space-declaration.test.mjs` checks the following with the reference parser (`@atproto/lexicon` 0.7.23, `lexSpace`):
  - every lexicon parses;
  - the declared collections equal the app's collection constants;
  - each `app.collectivesocial.*` collection is a `record`;
  - real suggestion records validate;
  - real `group.place` values validate.

## Paths that do not depend on the declaration

These use Grain RPCs or plain repo reads through `rpc:` scopes and service auth, not `space:` scopes. They work whether or not the Space type resolves:

- Directory (`collective_discover_groups`, browser Groups → Discover):
  - public `org.atgrp.declaration` records via `com.atproto.repo.getRecord`;
  - the group index;
  - `org.atgrp.internal.getGroup`.
- Join (`collective_join_group`, browser join form): `org.atgrp.requestJoin`.
- Membership and groups list (`collective_groups`, home/groups pages): `org.atgrp.internal.getActorGroups` and `org.atgrp.internal.listMembers`.
- Group read (`collective_group`, minus Space content): `getGroup` plus public `org.atgrp.about` and `org.atgrp.config`.
- Shelves and reviews: the member's own BookHive and Popfeed records. No Space is involved.

These depend on the Space type and its `space:app.collectivesocial.group.space?...` scopes:

- Space provisioning (`com.atproto.space.createSpace`).
- Reading Space records (`org.atgrp.internal.listSpaceRecords`): agenda, lists, discussion, suggestions and meetups.
- Writing Space records (`com.atproto.space.*`): posts, progress, suggestions, schedule and list items.

## Browser limitation

The browser holds no `space:` scope until a member signs in again with consent. A PDS that can't resolve the Space lexicon may refuse to grant it. Until the declaration resolves, the browser can:

- sign in;
- list groups;
- discover and join groups;
- show shelves.

Club agenda, discussion, suggestions and lists will show as unavailable. MCP has the same split, for the same reason.

## Expected end-to-end test (after the coordinator publishes)

1. `dig +short TXT _lexicon.group.collectivesocial.app` returns `"did=did:plc:gi55y5ct7iha5ni3diqmdssp"`.
2. `getRecord` for `com.atproto.lexicon.schema/app.collectivesocial.group.space` returns the value from step 0, and it parses with `@atproto/lexicon` `Lexicons.add`.
3. An independent resolver (for example `goat lex resolve app.collectivesocial.group.space`) returns the same document.
4. A fresh browser sign-in for a group member is offered and granted the `space:app.collectivesocial.group.space?...` scopes.
5. `/groups/<group>` shows the agenda. The discussion and suggestions load. Adding a suggestion creates `app.collectivesocial.group.suggestion` in the member's repo inside `book-club-discussion`.
6. Over MCP, `collective_group`, `collective_suggestions` and `collective_schedule_meeting` (admin, in-person place) succeed. The meetup's `locations[0].$type` is `app.collectivesocial.group.place`.
7. Regression: discover, join and groups still work for an account that hasn't consented to Space scopes.
