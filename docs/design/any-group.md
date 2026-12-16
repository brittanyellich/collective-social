# Any group, any account

Status: proposal, for Brittany to decide. Not built.

Today the club features work for one group (Overcommitted) and one steward DID, both set in `config/issuer.json`. This note describes how Collective and its MCP can work for any group, on any Group Host, with no per-group config.

## Steward rights come from the group

- A **steward** is any member whose live Group Host roles include `admin`. Collective checks this on every steward action with the existing membership read (`roles` from the Group Host), the same way member checks work today.
- There is no steward DID in config. If a group changes admins on Grain, Collective follows on the next request.
- Per-group settings (below) can widen this to extra roles, for example `stewardRoles: ["admin", "organizer"]`. `admin` is always a steward.
- Group-acting writes (creating Spaces, editing the group list) still need the Grain approval each time. Grain checks the approver's role too, so Collective's check is a first gate, not the only one.

## Per-group settings live with the group

- One settings record, `app.collectivesocial.group.settings` (key `self`), in the group's **existing** private club Space, written as the group by a steward through the usual Grain approval. Members can read it, only admins can write it.
- Collective reads it with the member's own Group Host read, like other Space records. Nothing per group is stored in Collective's database.
- Fields, all optional:
  - `features`: `discussion`, `suggestions`, `mcp`. Each is on or off.
  - `stewardRoles`
  - `discussionSpace`, `suggestionsSpace`: the Space keys, set when a steward creates them.
- **Defaults when there's no record:** read-only club features on (agenda, lists), discussion and suggestions off until a steward turns them on and creates the Space, and MCP reads on for members.
- A steward settings page lets stewards change these. Each save is one Grain approval.

## Per-group discussion and suggestions Spaces

- Each group gets its own `book-club-discussion` Space, created from that group's page by one of its stewards. Today's code already builds the Space address from the group DID (`clubSpaceTarget(group)`), so this mostly means dropping the "is this the configured group" checks.
- Suggestions keep living in the discussion Space (as built in #88). A separate suggestions Space is only needed if a group wants different write rules, so it stays optional (`suggestionsSpace`).
- The issuer's OAuth client metadata can't list a scope per group. The member PDS grant for Space writes has to be requested per group at the time of use (an incremental "allow Collective to post in group X" step), or use a wildcard authority if the PDS supports it. **This is the biggest technical unknown** (see open questions).

## How the MCP picks a group

- `collective_groups` (already live) lists the member's groups. Club tools take a required `group` parameter (DID or handle), as they do today.
- If a member has exactly one club-enabled group, tools may default to it. Otherwise the tool returns the list and asks which one.
- Each call rechecks live membership and the group's settings, so leaving a group or a steward turning MCP off takes effect at once.
- MCP consent stays per feature (read, discussion write, suggestion write), not per group. PDS Space-write grants follow the per-group rule above.

## Groups on other Group Hosts

- A group's host comes from its public declaration (already verified by the directory code), not from `groups.listings`.
- The issuer asks for Group Host permissions per host audience. New hosts need the member to approve that host's audience the first time (incremental consent).
- Config keeps an **allowlist or blocklist of hosts**. Start with Grain only, add others after checking that they support Spaces, roles and the approval flow.

## Abuse and limits

- Only group admins (or listed steward roles) can create Spaces or change settings, and Grain enforces the same thing.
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
3. **Any group on Grain.** Drop the configured-group checks behind an allowlist flag, add per-group PDS grants for Space writes, and add rate limits and a blocklist. Migrate Overcommitted.
4. **MCP.** Group parameter everywhere, a single-group default, per-group grant prompts.
5. **Other Group Hosts.** Host allowlist plus incremental host consent. Test with a second host.

Each phase is a few small PRs, behind a flag, with tests.

## Open questions for Brittany

1. Should stewards be admins only, or should groups be able to add roles?
2. Open to every Grain group right away, or start with an allowlist of groups that ask?
3. Do member PDSes accept a Space scope for any authority, or must Collective ask again for each group? (Needs a test against Bluesky's PDS and Grain.) This decides how smooth joining a second club is.
4. Is a settings record in the club Space okay, or would you rather the settings live in the group's public profile?
5. Which other Group Hosts, if any, matter soon?
6. Are the proposed default features right: discussion and suggestions off until a steward turns them on?
