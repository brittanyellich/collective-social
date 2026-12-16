# Any group, any account

Status: approved by Brittany (answers below). Not built.

Today the club features work for one group (Overcommitted) and one steward DID, both set in `config/issuer.json`. This note describes how Collective and its MCP can work for any group on Grain (other Group Hosts later), with no per-group config.

## Steward rights come from the group

- A **steward** is any member whose live Group Host roles include `admin`. Collective checks this on every steward action with the existing membership read (`roles` from the Group Host), the same way member checks work today.
- There is no steward DID in config. If a group changes admins on Grain, Collective follows on the next request.
- Group-acting writes (creating Spaces, editing the group list) still need the Grain approval each time. Grain checks the approver's role too, so Collective's check is a first gate, not the only one.

## Per-group settings live with the group

- One settings record, `app.collectivesocial.group.settings` (key `self`), in the group's **existing** private club Space, written as the group by a steward through the usual Grain approval. Members can read it, only admins can write it.
- Collective reads it with the member's own Group Host read, like other Space records. Nothing per group is stored in Collective's database.
- Fields, all optional:
  - `features`: `discussion`, `suggestions`, `mcp`. Each is on or off.
  - `discussionSpace`, `suggestionsSpace`: the Space keys, set when a steward creates them.
- **Defaults when there's no record:** everything on: agenda, lists, discussion, suggestions and MCP. A steward can turn discussion, suggestions or MCP off.
- If discussion or suggestions are on but the group has no discussion Space yet, stewards see a **Create discussion Space** prompt on the group page, and members see "not set up yet".
- A steward settings page lets stewards change these. Each save is one Grain approval.

## Per-group discussion and suggestions Spaces

- Each group gets its own `book-club-discussion` Space, created from that group's page by one of its stewards. Today's code already builds the Space address from the group DID (`clubSpaceTarget(group)`), so this mostly means dropping the "is this the configured group" checks.
- Suggestions keep living in the discussion Space (as built in #88). A separate suggestions Space is only needed if a group wants different write rules, so it stays optional (`suggestionsSpace`).
- **One approval for all groups.** The member PDS grant uses `authority=*`, so one sign-in covers every group the member belongs to. For example: `space:app.collectivesocial.group.space?authority=*&skey=book-club-discussion&collection=app.collectivesocial.group.response&action=create`. This is part of Bluesky's Spaces permission grammar (`SpaceAuthorityParam = '*' | 'self' | DidString` in `oauth-scopes/src/scopes/space-permission.ts`, bluesky-social/atproto #5187), and crate-projects #36 uses it in production. It fits Collective's scopes: only `authority` changes, while the Space type, `skey`, collection and action stay exact. The Group Host still checks membership and the Space policy on every write, and Collective still checks live membership first. Collective's own token check must accept `authority=*` as covering the group, and existing members sign in again once.

## How the MCP picks a group

- `collective_groups` (already live) lists the member's groups. Club tools take a required `group` parameter (DID or handle), as they do today.
- If a member has exactly one club-enabled group, tools may default to it. Otherwise the tool returns the list and asks which one.
- Each call rechecks live membership and the group's settings, so leaving a group or a steward turning MCP off takes effect at once.
- MCP consent stays per feature (read, discussion write, suggestion write), not per group. The PDS Space-write grant uses `authority=*`, as above.

## Groups on other Group Hosts

- A group's host comes from its public declaration (already verified by the directory code), not from `groups.listings`.
- **Grain only for now.** Config lists the allowed hosts (just Grain). Other hosts are later work and would need the member to approve that host's audience.

## Abuse and limits

- Any Grain group can use Collective, with no allowlist. Only group admins can create Spaces or change settings, and Grain enforces the same thing.
- Rate limits: Space creation and settings changes per group per day, and writes per member per minute (discussion and suggestions). There's also a cap on records read per view.
- `POST /reg` rate limit and request size limits as already planned.
- A config **blocklist** of group DIDs and hosts, so Brittany can turn Collective off for a group without code.
- Collective stores no group content. Reports and moderation stay with the group's stewards and the Group Host.

## Migrating Overcommitted

1. Ship the code with Overcommitted's current behavior as the defaults.
2. A steward (Brittany, as an admin) saves Overcommitted's settings record, which points at the existing `book-club-discussion` Space.
3. Remove `clubSpace.group` and `clubSpace.steward` from `config/issuer.json`. Existing Spaces, lists and records don't move.

## What stays in config/issuer.json

URLs, keys and clients, the allowed Group Hosts and their audiences, the group and host blocklist, global feature switches (a kill switch per feature), and rate limits. No group DIDs and no steward DIDs.

## Build plan

1. **Steward from roles.** Replace the steward DID check with live `admin` role checks. Overcommitted stays the only allowed group.
2. **Settings record.** Lexicon, reader, defaults, steward settings page.
3. **Any group on Grain.** Drop the configured-group checks, switch PDS grants to `authority=*`, and add rate limits and a blocklist. Migrate Overcommitted.
4. **MCP.** Group parameter everywhere, a single-group default, per-group grant prompts.
5. **Other Group Hosts (later).** Host allowlist plus incremental host consent.

Each phase is a few small PRs, behind a flag, with tests.

## Decisions (Brittany, on #93)

1. Stewards are admins only. No extra roles.
2. Open to any group on Grain, with no allowlist. Keep the rate limits and the blocklist.
3. One approval for all groups, using `authority=*` (confirmed above).
4. Settings live in the club Space.
5. Grain only for now.
6. Discussion and suggestions are on by default. A steward can turn them off, and is prompted to create the discussion Space when it's needed.
