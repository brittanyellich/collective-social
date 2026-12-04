# Hosting contract

The public Worker owns the website, UI routes, and MCP on the same origin. Its trusted service binding is an adapter boundary for the authorized Atmosphere Groups and member PDS operations. It makes a POST to `https://groups.internal/collective` with `{operation,args}` and a channel header. The browser path passes its session cookie. MCP passes its bearer token. The adapter authenticates the corresponding channel before any operation and validates group membership and write scope for each request. It returns application DTOs rather than tokens or private upstream errors.

| Operation | Result |
| --- | --- |
| `viewer()` | The authenticated member's stable application ID and display name |
| `groups()` | Authorized group summaries |
| `group(id)` | Group summary, BookHive record references, current member reading, and a club with its book, sections and optional calendar event |
| `book(id)`, `shelves()` | BookHive records with canonical URIs and optional Popfeed collections |
| `review(id,stars,review)` | The resulting member-owned BookHive record, after a scoped PDS write |
| `add(group,book)` | Group after adding a book reference to authorized private group storage |
| `thread(group,section)`, `post(group,section,input)` | Scoped thread or created record for the authorized actor, with retry deduplication |

The actual hosted adapter is still required. Use browser and agent consent independently. A production connector needs its exact HTTPS resource metadata and resource-scoped OAuth tokens. Browser grants need durable protected storage and refresh across restarts. Reuse the verified PDS resolver and the Group Host reader inside that integration. Keep group lists, membership context, club meetings and discussion in authorized group storage. Personal status, reviews and shelves belong to their members' repositories. Production review UX should clearly indicate that updating an ordinary BookHive record writes to a public repository.

Use a separate Cloudflare preview name before redirecting the existing site. Verify OAuth callback registration, both clients' revocation, and private Group Host reads and writes with authorized test accounts before switching traffic.
