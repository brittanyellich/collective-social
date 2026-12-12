# Live test plan: Overcommitted first meeting (#34)

Tester: Brittany, admin of `overcommitted.dev` (`did:plc:bnq5k43mh4ekjlqsktkzif3c`, Group Host `https://groups.grain.social`).
Site: https://collectivesocial.app · MCP: https://collectivesocial.app/mcp · Sign-in: https://auth.collectivesocial.app

Club page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/club`
Lists page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/lists`
Section page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/sections/<section-id>`

## Before you start: readiness (checked 2026-12-11)

| Check | Status |
| --- | --- |
| MCP resource metadata, 401 challenge, issuer discovery (`/.well-known/openid-configuration`) | Live |
| Deployed website | #74 (`f086506`). **#75 (`2f18a5a`, shelf picker, section rows, time zone) is not deployed.** |
| MCP scopes issued | `collective:mcp`, `collective:groups:join`, `collective:groups:read` only |
| MCP tools you will see | `collective_discover_groups`, `collective_join_group`, `collective_groups` |
| MCP discussion / club / list tools | **Not available in production.** The issuer doesn't issue the club/discussion scopes and doesn't wire the discussion/agenda services into the MCP binding. The list item scope is off. |
| MCP client registration | No dynamic registration. Clients need a pre-registered client ID from the operator. |

Sections marked **BLOCKED** below need that work deployed first. The steps are written so you can run them as soon as the coordinator says it's ready. Don't start a blocked section early: you'll only get "tool not found".

Who's needed:

- **You (admin)**: every section.
- **A second person (member B)**: sections 1 (outsider: must *not* be a member), 3 and 4. Your own agent works as B if it signs in as a *different* AT Protocol account that is an Overcommitted member (for example `otto.brittanyellich.com`). An agent signed in as you is not a second person.

When something fails, send back: the section and step number, the exact URL, what you saw (screenshot or copied error text), the time with time zone, and which account was signed in. For MCP, also send the prompt you used and the tool's raw result. Never paste tokens, cookies or client secrets.

## Connecting the MCP

Server URL for every client: `https://collectivesocial.app/mcp` (Streamable HTTP, OAuth). Get the client ID (and secret, if one was issued) from the coordinator. Sign-in opens `auth.collectivesocial.app`, where you enter your handle and approve in your PDS/Grain.

**Claude.ai / Claude Desktop**: Settings → Connectors → Add custom connector. Name `Collective`, URL as above. Open *Advanced settings* and enter the OAuth Client ID (and secret). Save, then select Connect and finish sign-in. In a chat, turn on the connector in the tools menu.

**Claude Code**:

```sh
claude mcp add --transport http collective https://collectivesocial.app/mcp --client-id <CLIENT_ID> --callback-port <PORT>
```

`<PORT>` must match the loopback callback registered for that client. Run `/mcp` in Claude Code, pick `collective` and authenticate.

**Codex**:

```sh
codex mcp add collective --url https://collectivesocial.app/mcp
codex mcp login collective
```

Codex login expects dynamic client registration, which the issuer doesn't offer. Use Claude for MCP steps until the coordinator confirms that Codex works.

Consents you will see on first connect: (1) Collective's consent at `auth.collectivesocial.app` listing the Collective scopes, then (2) your PDS/Grain approval for Group Host access (`getActorGroups`, and `requestJoin` if join was requested). Later sections add their own approvals, noted per step.

Smoke test (works today). Ask your agent: *"Using the Collective tools, list my groups."* Expected: `overcommitted.dev` appears. If it fails, send the error and say whether both consents appeared.

## 1. Private Space write: add, retry, outsider denied — **BLOCKED (MCP list item write)**

Uses the existing rehearsal Space and the "Rehearsal list" you already created. Nothing touches the real club Space.

1. Website: open the Lists page. Expected: the rehearsal list shows, with no items (or only earlier test items).
2. Reconnect the MCP after the item scope is enabled. Expected consents: Collective consent including rehearsal item access, then a Grain approval limited to the Overcommitted rehearsal Space and list. It expires after 10 minutes, so continue promptly.
3. Prompt: *"Use collective_group_lists for overcommitted.dev, then add `https://example.org/collective-rehearsal` to the rehearsal list with collective_add_list_item and retryId `rehearsal-0001`."* The rehearsal grant allows only one preconfigured example.org URL and retry key, so use the exact values the coordinator gives you. Expected: success with one entry attributed to you.
4. Prompt: *"Run exactly the same collective_add_list_item call again with retryId `rehearsal-0001`."* Expected: success, still **one** entry.
5. Website: reload the Lists page. Expected: exactly one `example.org` item, attributed to you.
6. Outsider: someone who is **not** an Overcommitted member connects the MCP and asks *"List the lists for overcommitted.dev."* Expected: denied, or the tool isn't offered. They see no list contents. They also open the Lists URL: expected a denial or redirect, with no items shown.
7. Cleanup: tell the coordinator the item exists. Removing it needs a separate, explicitly approved action (the grant is create-only).

## 2. First meeting setup: edition, sections, schedule — **partly BLOCKED (#75 for the new form)**

Today's deployed form (#74) uses plain text fields. The shelf picker, section rows and time zone arrive with #75.

1. Website: sign in, open the Club page. Expected: setup prompts to choose the club book.
2. Choose the exact BookHive edition (with #75, from your shelf picker). Save. Expected: the book appears with a link that opens in BookHive.
3. Add at least two ordered sections, for example "Ch. 1–4" and "Ch. 5–8". Save. Expected: both listed in order. The first save may ask for Grain approval to create the agenda in the Book Club Schedule Space.
4. Select **Schedule the first meetup**. Pick section 1 and a date and time (with #75, confirm the time zone shown). Approve in Grain if asked. Expected consent: create calendar event and agenda in Overcommitted's `book-club-schedule` Space only.
5. Expected on the club home: current book, next meetup with date and time, and the assigned section. The `.ics` download opens in your calendar at the right time.
6. Phone (or a narrow browser window): same page. Expected: readable, no horizontal scroll, buttons tappable.
7. Member B opens the Club page. Expected: same book, meetup and section, with no setup controls.

## 3. Section discussion: two people via MCP — **BLOCKED (MCP discussion tools)**

1. Reconnect the MCP after the discussion scopes are enabled. Expected: Collective consent lists club read and discussion write.
2. You (A): *"Read the collective_discussion for overcommitted.dev section `<section-id>`."* Expected: an empty or existing thread for that section.
3. A: *"Post 'Test from A: first impressions' to that section with collective_post, requestId `discussA0001`."* Then repeat the identical call. Expected: one post, attributed to you.
4. B (second account or otto): *"Read that section's discussion and reply to A's post (use its id as parent) with 'Reply from B', requestId `discussB0001`."* Expected: the reply attaches to A's post, attributed to B.
5. Spoiler: A posts with `spoiler: true`. B, before marking the section read, reads the thread. Expected: spoiler hidden for B. B runs *"collective_finish_section for that section"* and reads again. Expected: spoiler visible.
6. Both open the section page on the website. Expected: same thread, correct names, reply nested under A.
7. Scope: ask for the discussion of a group you're not in. Expected: denied.

## 4. Suggestions group list — **BLOCKED (live list creation and contributor policy are not in production)**

1. Website (admin): Lists page → create a list named "Suggestions". Contributors: choose any member, or selected roles, or specific people (try "specific people: member B").
2. Approve in Grain if asked. Expected: list created, policy shown.
3. B adds an exact BookHive link (`https://bookhive.buzz/books/...`) on the website or via *"Add this BookHive book to the Suggestions list in overcommitted.dev: <link>, retryId `suggestB0001`."* Expected: one item, attributed to B, linking to BookHive.
4. Change contributors to exclude B, then have B try again. Expected: denied.

## 5. Rehearsal: phone, sign-in, revocation, rollback

1. **Phone view**: on your phone, sign in at collectivesocial.app and open Home, Groups, Club and a section. Expected: usable layout, sign-in works. Send screenshots of anything clipped.
2. **Sign-in across restarts**: sign in on the website, fully quit the browser, reopen it and visit the Club page. Expected: still signed in, or a one-click re-sign-in with no errors. Ask the coordinator to note when the issuer was last restarted, then repeat after the next restart.
3. **MCP revocation (independent of browser)**: with the website signed in and the MCP connected, disconnect or revoke the MCP (Claude: Settings → Connectors → Disconnect; Claude Code: `/mcp` → clear authentication). Ask the agent *"list my groups"*. Expected: auth required. Reload the website. Expected: **still signed in**. Then reconnect the MCP and confirm the smoke test works again.
4. **Rollback target**: the coordinator records the current production Worker version ID and commit before any deploy, and confirms that `wrangler rollback` to that version is the plan. You don't need to run anything. Just confirm you received the target in writing.

Report results per section (pass/fail and notes) in issue #34 or back to the coordinator.
