# Suggestions list: how members add items

Status: proposal, for Brittany to decide. Not built.

Today group lists live in the group's repo. Only a steward's group approval can write to them, so members can't suggest anything. There are two ways to fix this.

## Option A: member-owned suggestion records

Each member writes a `app.collectivesocial.group.suggestion` record (link or book, note, target list) to **their own** repo inside a private Space where members have write access (the same policy shape as the discussion Space in #82). The Suggestions view merges records from current members only.

## Option B: contributor Space

A new Space where the member role gets a group permission to create `app.collectivesocial.group.listitem` **as the group**. Members then add items to the group-owned list directly.

## Comparison

| | A: member-owned | B: contributor Space |
| --- | --- | --- |
| Privacy | Private Space, readable by members only. Each record is in the author's repo, so authorship is clear. | Private Space too, but items are written as the group, so authorship must be stored as a field. |
| Moderation | Readers drop records from people who've left. Stewards can hide an item (a hide record), but can't edit it. | Stewards can edit or delete any item. Members can also act as the group on that collection, which is broad: anyone can add, and the host can't tell a member's add from a steward's. |
| Removal | The author deletes their own record at any time. Leaving the group hides their items automatically. | Needs a delete permission for members (then anyone can delete anyone's) or a steward to do it. Items stay after the author leaves. |
| MCP | Member PDS grant: create only that collection in that one Space. Easy to keep least-privilege, the same pattern as discussion writes. | Member needs a group-acting grant per add, like the current 10-minute rehearsal item lease. Harder to make safe for every member. |
| Effort | Medium: new lexicon, Space setup (reuses #82), merge view, MCP tool. Shares most code with discussion. | Medium-high: new policy, per-member group grants, authorship field, moderation tools. |

## Recommendation

**Option A.** It keeps every member's words in their own account, makes removal and leaving the group work without steward help, and reuses the discussion Space work and grant pattern. The cost is that a "group list" becomes a merged view rather than one owned record. A steward could later promote picked suggestions into the group-owned list with the existing write path.

Needs Brittany to approve (whichever option): creating the new Space as steward in Grain.
