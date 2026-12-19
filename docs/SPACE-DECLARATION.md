# Space declaration readiness (preparation only)

This draft does not publish anything. Recheck DNS and public records before any release.

## Historical public state (checked 2026-12-16, read-only)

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
- Reuse #145’s `group-suggestion.json`. Its source object requires a kind. The app also requires a URI for books and podcast episodes or an HTTPS URL and title for links. Schema validation alone cannot establish those conditions.
- Reuse #145’s `group-place.json`: object for free-text meetup places in the `community.lexicon.calendar.event` `locations` union (`src/club-meeting.mjs`).
- Kept unchanged: agenda, response, progress, list, listitem, `community.lexicon.calendar.event` and `com.atproto.space.policy`. These cover every collection used by the browser, MCP and steward paths across the four skeys:
  - `book-club`
  - `book-club-rehearsal` (list, listitem)
  - `book-club-schedule` (agenda, calendar event)
  - `book-club-discussion` (response, progress, suggestion, policy)
- `test/space-declaration.test.mjs` checks the following with the reference parser (`@atproto/lexicon` 0.7.23, `lexSpace`):
  - every lexicon parses;
  - the declared collections equal the app's collection constants;
  - each `app.collectivesocial.*` collection is a `record`;
  - representative suggestion fixtures validate;
  - real `group.place` values validate.

## Two separate dependencies

Space features depend on two separate things. They fail in different ways.

1. **Group Host / Space policy availability.** The Space has to exist on the Group Host with an `org.atgrp.policy`, and the host has to serve `org.atgrp.internal.listSpaceRecords`. Reads are Grain RPCs at the user's OAuth layer and need only an `rpc:org.atgrp.internal.listSpaceRecords?aud=…` scope (`src/pds-service-auth.mjs`, `src/club-space-reader.mjs`). They don't resolve the Space lexicon. So this can be exercised now through a separately scoped, read-only MCP grant.
2. **Declaration-based OAuth.** This is narrower than "any `space:` scope". In the reference `@atproto/oauth-provider` 0.30.0 (`dist/lexicon/lexicon-manager.js` lines 19–25 and 127–140), lexicon resolution works like this:
   - **Explicit `collection=` Space scopes:** resolution is *optional*. A missing declaration doesn't by itself block the grant.
   - **Collection-less named Space scopes:** resolution is *required*.
   - **Live Bluesky PDS behavior is unverified.** The hosted PDS may run a different version.

   | Grant | Space scopes | Risk without the declaration |
   | --- | --- | --- |
   | Browser sign-in (`browserPdsScopes`, discussion and suggestion scopes in `src/pilot-issuer.mjs`) | All explicit `collection=` (response, progress, suggestion `create`/`delete`) | Not predicted to fail on the reference version |
   | MCP discussion and suggestion writes (`mcpSpaceWrites`) | Explicit `collection=` | Not predicted to fail on the reference version |
   | Steward Space setup (`clubSpaceTarget(...).scope`: `read_self`, `manage=create`, **no collection**) | Collection-less | **At risk:** needs the declaration to resolve |

## Browser (current code)

- `browserSessions` (`src/browser-session.mjs`) sends the full configured metadata scope at authorize. On callback, it rejects the session (`failure('permissions')`) if **any** requested scope is missing. This rule stays.
- Every Space scope the deployed browser requests is explicit (`collection=`). On the reference provider version, a missing declaration alone **does not predict** a failed fresh sign-in. Whether the live Bluesky PDS behaves the same is unverified. If a sign-in fails with `missing space:…`, that's the signal.
- Existing browser sessions keep the scopes they were granted. They prove nothing either way.

## MCP: flows that work with RPC-only scopes

These are the actual tool names in `src/mcp.mjs`. They use `rpc:` and service-auth scopes, or the member's own repo, with no `space:` scope:

- `collective_groups`: `org.atgrp.internal.getActorGroups` and `listMembers`.
- `collective_discover_groups`: public `org.atgrp.declaration` getRecord, the group index and `org.atgrp.internal.getGroup`.
- `collective_join_group`: `org.atgrp.requestJoin`.
- `collective_group`: getGroup plus public `org.atgrp.about` and `org.atgrp.config`. With an `rpc:…listSpaceRecords` grant, it also includes Space reads (agenda and lists), depending on Group Host / Space policy availability.
- `collective_discussion` and `collective_suggestions`: read-only, through `listSpaceRecords` (RPC). Same Space availability condition.
- `collective_group_lists` and `collective_group_list`: read-only, through `listSpaceRecords`. Same Space availability condition.
- `collective_shelves`, `collective_review` and `collective_add_book`: the member's own BookHive and Popfeed records.
- `collective_search_list_items`: catalog and podcast search. No Space is involved.

These need `space:` OAuth scopes. Only the collection-less steward setup grant needs the declaration on the reference version:

- `collective_post`
- `collective_finish_section`
- `collective_suggest`
- `collective_withdraw_suggestion`
- `collective_schedule_meeting`
- `collective_create_group_list`
- `collective_set_list_contributors`
- `collective_add_list_item`
- steward Space provisioning (collection-less, **at risk** without the declaration)

`collective_schedule_meeting` with an in-person location shipped in 4076a71, which is included in deploy 4bb4d68. Steward tools for book and bulk sections are still separate, unmerged work and aren't part of this acceptance test.

## One-time publisher prerequisite

Before publishing, the coordinator or Brittany needs:

- DNS write access to `collectivesocial.app`, to add the TXT record.
- A **one-time** authenticated session for the publisher account `did:plc:gi55y5ct7iha5ni3diqmdssp` (@collectivesocial.app). Either an app password or OAuth with `repo:com.atproto.lexicon.schema` works. Its only purpose is to create the `com.atproto.lexicon.schema` records. Revoke the app password afterwards.

The app needs no new runtime credential or setting.

## Verification commands (read-only)

```bash
set -euo pipefail
# 1. Namespace authority
dig +short TXT _lexicon.group.collectivesocial.app        # expect "did=did:plc:gi55y5ct7iha5ni3diqmdssp"
dig +short TXT _lexicon.collectivesocial.app              # unchanged, same DID
# 2. Publisher PDS
PDS=$(curl -fsS https://plc.directory/did:plc:gi55y5ct7iha5ni3diqmdssp | jq -er '.service[]|select(.id=="#atproto_pds").serviceEndpoint')
[[ "$PDS" == https://* ]] || exit 1
printf 'Current publisher PDS %s\n' "$PDS"
# 3. Records (PDS from step 2)
for n in group.space group.agenda group.response group.progress group.list group.listitem group.suggestion group.place; do
  curl -fsS "$PDS/xrpc/com.atproto.repo.getRecord?repo=did:plc:gi55y5ct7iha5ni3diqmdssp&collection=com.atproto.lexicon.schema&rkey=app.collectivesocial.$n" | jq -r '.value.id // .error'
done
# 4. Published value equals the repo file, and parses with the reference parser
curl -fsS "$PDS/xrpc/com.atproto.repo.getRecord?repo=did:plc:gi55y5ct7iha5ni3diqmdssp&collection=com.atproto.lexicon.schema&rkey=app.collectivesocial.group.space" \
  | jq -S '.value|del(."$type")' | diff - <(jq -S . lexicons/collective/group-space.json)
echo same
node -e "const {Lexicons}=require('@atproto/lexicon');new Lexicons().add(require('./lexicons/collective/group-space.json'));console.log('parses')"
# 5. Independent resolver
goat lex resolve app.collectivesocial.group.space
```

## Expected end-to-end test (after publication)

1. Verification commands 1–5 pass.
2. **Space availability, without the declaration:** a read-only MCP grant with only `rpc:` scopes returns agenda and lists from `collective_group`, and posts from `collective_discussion` and `collective_suggestions`, for a member. If this fails, the problem is the Group Host or Space policy, not the declaration.
3. **OAuth:**
   - **Explicit browser scopes:** a fresh browser sign-in by a group member completes, meaning the callback finds every requested `space:` scope granted. Optionally run this before publication too, to learn the live Bluesky behavior for explicit scopes.
   - **Collection-less steward scope:** a steward setup grant for `book-club` is approved. This is the step that actually depends on the declaration.
4. In the browser, `/groups/<group>` shows the agenda, discussion and suggestions. Adding a suggestion creates `app.collectivesocial.group.suggestion` in the member's repo inside `book-club-discussion`.
5. Over MCP with `space:` write scopes:
   - `collective_suggest` succeeds.
   - If the deployment exposes `collective_schedule_meeting`, schedule in person as an admin. Otherwise use the browser. Verify the meeting appears, and the event's `locations[0].$type` is `app.collectivesocial.group.place`.
6. Regression: `collective_discover_groups`, `collective_join_group` and `collective_groups` still work with an RPC-only grant.
