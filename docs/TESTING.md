# Live test plan: Overcommitted first meeting (#34)

Tester: Brittany, admin of `overcommitted.dev` (`did:plc:bnq5k43mh4ekjlqsktkzif3c`, Group Host `https://groups.grain.social`).
Site: https://collectivesocial.app · MCP: https://collectivesocial.app/mcp · Sign-in: https://auth.collectivesocial.app

Club page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/club`
Lists page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/lists`
Section page: `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c/sections/<section-id>`

## Before you start: readiness (updated 2026-12-11)

Production today serves #74 and the three group tools only. These PRs close the gaps. Each needs merge, deploy and a config change, all with Brittany's OK:

| Gap | Fix | What you can test once it's live |
| --- | --- | --- |
| New setup form (shelf picker, section rows, time zone) | #75 (merged, not deployed) | Section 2 with the new form |
| No self-registration for MCP clients; `/.well-known/oauth-authorization-server` 404 | #79 (`registration.enabled`) | Connect Claude.ai, Claude Code or Codex without a client ID |
| No MCP club read | #80 (`clubSpace.mcpRead`, Worker `MCP_CLUB_READ=true`) | Section 2 readback via `collective_group` |
| MCP list item write switched off | Config only, proven by #81 (`rehearsal`, `readLists`, `writeItems`, Worker `MCP_REHEARSAL=true`) | Section 1 |
| Members can't post or reply | #82–#86: discussion Space, steward setup button, website and MCP discussion (`discussionSpace`, `readDiscussion`, `writeDiscussion`, `mcpDiscussion`, `mcpDiscussionWrite`, Worker `MCP_DISCUSSION=true`) | Section 3, after you create the discussion Space |
| Members can't add to a group list | #88–#90: member suggestions (`suggestions`, `mcpSuggestions`, Worker `MCP_SUGGESTIONS=true`) | Section 4 |

The coordinator tells you which rows are live before you start. Sections marked **BLOCKED** can't run yet: you'd only get "tool not found".

Who's needed:

- **You (admin)**: every section.
- **A second person (member B)**: sections 1 (outsider: must *not* be a member), 3 and 4. Your own agent works as B if it signs in as a *different* AT Protocol account that is an Overcommitted member (for example `otto.brittanyellich.com`). An agent signed in as you is not a second person.

When something fails, send back: the section and step number, the exact URL, what you saw (screenshot or copied error text), the time with time zone, and which account was signed in. For MCP, also send the prompt you used and the tool's raw result. Never paste tokens, cookies or client secrets.

## Connecting the MCP

Server URL for every client: `https://collectivesocial.app/mcp` (Streamable HTTP, OAuth). Sign-in opens `auth.collectivesocial.app`. Enter your handle, review the Collective consent page, then approve in your PDS. Once #79 is live, no client ID is needed. Before that, ask the coordinator for a pre-registered client ID and use the "client ID" variants below.

**Claude.ai / Claude Desktop**: Settings → Connectors → Add custom connector. Name `Collective`, URL as above. Leave *Advanced settings* empty (or enter the client ID if you were given one). Save, select Connect and finish sign-in. In a chat, turn on the connector in the tools menu.

**Claude Code**:

```sh
claude mcp add --transport http collective https://collectivesocial.app/mcp
# with a pre-registered client: add --client-id <CLIENT_ID> --callback-port <PORT>
```

Run `/mcp` in Claude Code, pick `collective` and authenticate.

**Codex** (needs #79 live):

```sh
codex mcp add collective --url https://collectivesocial.app/mcp
codex mcp login collective
```

Consents you'll see:

1. Collective's consent page names the app and the site you'll return to (for example `claude.ai` or `127.0.0.1`). Stop if you didn't start this connection. It then lists what Collective may do: list public groups, join open groups, list your memberships, and (when enabled) read the club plan and meetups or add the rehearsal item.
2. Your PDS approval for Group Host access at `groups.grain.social`: the membership list, join, and (with club reads) member list and private Space records for Overcommitted only.

Smoke test (works today). Ask your agent: *"Using the Collective tools, list my groups."* Expected: `overcommitted.dev` appears. If it fails, send the error and say whether both consents appeared.

## 1. Private Space write: add, retry, outsider denied (needs the #81 config)

This uses the existing private rehearsal Space and its "Rehearsal list". Nothing touches the real club Space. For safety the write grant allows exactly one item: link `https://example.org/`, title `Collective rehearsal item`, retryId `collective-rehearsal-1`. Anything else is refused.

1. Website: open the Lists page. Expected: the rehearsal list shows, with no `example.org` item.
2. Website: open the group page `https://collectivesocial.app/groups/did:plc:bnq5k43mh4ekjlqsktkzif3c` and select **Approve MCP rehearsal item**. Don't select "Create … Space". Approve in Grain (consent: create list items in Overcommitted's `book-club-rehearsal` Space only). Expected: "MCP rehearsal item approved for ten minutes." Do steps 3–6 within 10 minutes.
3. Reconnect the MCP so the consent includes "read and add a private rehearsal list item". Prompt: *"Use collective_group_lists for group did:plc:bnq5k43mh4ekjlqsktkzif3c and tell me the rehearsal list's id."* Expected: the list, with you allowed to add.
4. Prompt: *"Call collective_add_list_item for group did:plc:bnq5k43mh4ekjlqsktkzif3c, that list, source {kind: link, url: https://example.org/, title: Collective rehearsal item}, retryId collective-rehearsal-1."* Expected: success, one entry attributed to you.
5. Prompt: *"Run exactly the same call again."* Expected: success, still **one** entry.
6. Prompt: *"Now add https://example.org/other with retryId collective-rehearsal-2."* Expected: refused ("Only the designated rehearsal item is authorized").
7. Website: reload the Lists page. Expected: exactly one `example.org` item, attributed to you.
8. Outsider: someone who is **not** an Overcommitted member connects the MCP and asks *"List the lists for group did:plc:bnq5k43mh4ekjlqsktkzif3c."* Expected: the list tools aren't offered, or the call is denied. They also open the Lists URL: expected a denial or redirect, with no items.
9. Cleanup: tell the coordinator the item exists. The grant is create-only, so removing it needs a separate, approved step.

## 2. First meeting setup: edition, sections, schedule — **partly BLOCKED (#75 for the new form)**

Today's deployed form (#74) uses plain text fields. The shelf picker, section rows and time zone arrive with #75.

1. Website: sign in, open the Club page. Expected: setup prompts to choose the club book.
2. Choose the exact BookHive edition (with #75, from your shelf picker). Save. Expected: the book appears with a link that opens in BookHive.
3. Add at least two ordered sections, for example "Ch. 1–4" and "Ch. 5–8". Save. Expected: both listed in order. The first save may ask for Grain approval to create the agenda in the Book Club Schedule Space.
4. Select **Schedule the first meetup**. Pick section 1 and a date and time (with #75, confirm the time zone shown). Approve in Grain if asked. Expected consent: create calendar event and agenda in Overcommitted's `book-club-schedule` Space only.
5. Expected on the club home: current book, next meetup with date and time, and the assigned section. The `.ics` download opens in your calendar at the right time.
6. MCP readback (needs #80 live): prompt *"Use collective_group for did:plc:bnq5k43mh4ekjlqsktkzif3c and tell me the club book, the sections and the next meetup."* Expected: same book, sections and meetup as the website. Member B runs the same prompt and gets the same answer. An outsider is refused.
7. Phone (or a narrow browser window): same page. Expected: readable, no horizontal scroll, buttons tappable.
8. Member B opens the Club page. Expected: same book, meetup and section, with no setup controls.

## 3. Section discussion: two people via MCP (needs #82–#86 live)

Discussion lives in a new private Space, `book-club-discussion`, where members write their own posts. The original club Space stays read-only.

0. Website, as steward: open the group page and select **Create discussion Space**. Approve in Grain (consent: create the `book-club-discussion` Space only). Expected: "Discussion Space ready. Members can now post."
1. Reconnect the MCP. Expected: Collective consent lists "read club section discussions" and "post replies and mark sections finished as me". Your PDS approval adds creating responses and progress in Overcommitted's `book-club-discussion` Space only.
2. You (A): *"Read the collective_discussion for overcommitted.dev section `<section-id>`."* Expected: an empty or existing thread for that section.
3. A: *"Post 'Test from A: first impressions' to that section with collective_post, requestId `discussA0001`."* Then repeat the identical call. Expected: one post, attributed to you.
4. B (second account or otto): *"Read that section's discussion and reply to A's post (use its id as parent) with 'Reply from B', requestId `discussB0001`."* Expected: the reply attaches to A's post, attributed to B.
5. Spoiler: A posts with `spoiler: true`. B, before marking the section read, reads the thread. Expected: spoiler hidden for B. B runs *"collective_finish_section for that section"* and reads again. Expected: spoiler visible.
6. Both open the section page on the website. Expected: same thread, correct names, reply nested under A.
7. Scope: ask for the discussion of a group you're not in. Expected: denied.
8. Outsider: someone who isn't a member connects and asks to read or post in that section. Expected: refused, nothing written.

## 4. Suggestions (needs the Suggestions PRs and the discussion Space live)

Option A from `docs/design/suggestions.md`: each member's suggestions live in their own account, inside the private `book-club-discussion` Space. The group view merges them, and the steward promotes picks into the group-owned list.

Config: `clubSpace.discussionSpace`, `clubSpace.suggestions`, and for MCP `clubSpace.mcpSuggestions` (needs `mcpRead`) plus Worker `MCP_SUGGESTIONS=true`. Members sign in again once to approve the new suggestion permission.

1. Member B, website: group hub → **Member suggestions** → suggest a BookHive book URI with a note. Expected: listed as "Suggested by you".
2. Member C via MCP: *"Suggest this HTTPS link to overcommitted.dev with requestId `suggestC0001`: <link>"*, then repeat. Expected: one record.
3. Steward: the Suggestions page shows both; **Add to group list** on B's book → approve in Grain. Expected: the book appears in the group list. (Links can't be promoted yet.)
4. B withdraws their suggestion. Expected: gone for everyone. C cannot withdraw B's.
5. Remove C from the group. Expected: C's suggestion no longer shows, and C's reads and writes are refused.

## 5. Rehearsal: phone, sign-in, revocation, rollback

1. **Phone view**: on your phone, sign in at collectivesocial.app and open Home, Groups, Club and a section. Expected: usable layout, sign-in works. Send screenshots of anything clipped.
2. **Sign-in across restarts**: sign in on the website, fully quit the browser, reopen it and visit the Club page. Expected: still signed in, or a one-click re-sign-in with no errors. Ask the coordinator to note when the issuer was last restarted, then repeat after the next restart.
3. **MCP revocation (independent of browser)**: with the website signed in and the MCP connected, disconnect or revoke the MCP (Claude: Settings → Connectors → Disconnect; Claude Code: `/mcp` → clear authentication). Ask the agent *"list my groups"*. Expected: auth required. Reload the website. Expected: **still signed in**. Then reconnect the MCP and confirm the smoke test works again.
4. **Rollback target**: the coordinator records the current production Worker version ID and commit before any deploy, and confirms that `wrangler rollback` to that version is the plan. You don't need to run anything. Just confirm you received the target in writing.

Report results per section (pass/fail and notes) in issue #34 or back to the coordinator.
