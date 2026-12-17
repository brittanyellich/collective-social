# Collective Social

[Open Collective](https://collectivesocial.app/) and sign in with your Atmosphere handle to see your book clubs.

## Connect your agent

Add `https://collectivesocial.app/mcp` as a Streamable HTTP MCP server and authorize the account that belongs to your club. Allow group listing and ask “Which clubs can I access?” The agent should call `collective_groups`. An empty list means this account has no visible clubs. Check the account and membership before requesting more permissions. The demo credentials below work only on loopback.

## Run the preview

Install Node.js 22 or later, then run:

```sh
npm ci
npm run dev
```

Open `http://127.0.0.1:8787` and choose a fictional reader. If the port is busy, choose another with `npm run dev -- --port 43871`.

- **Home and Groups** show active clubs, group lists, and what members are reading.
- **Shelves** groups personal books by BookHive status and shows Popfeed collections.
- **Book pages** show the BookHive record and accept ratings and reviews on your own demo shelf.
- **Club sections** show discussion threads and let authorized members respond and reply.

For MCP, connect with Streamable HTTP at `http://127.0.0.1:8787/mcp`. Use `Authorization: Bearer collective-demo-maya`, `collective-demo-theo`, or `collective-demo-priya`. These are public fixture selectors that work only in explicit loopback demo mode. Maya and Theo share Overcommitted. Priya belongs to the Paperback Table. Browser and MCP writes share private demo state in a local SQLite-backed Durable Object.

The uploaded designs informed the cream background, navy and rust accents, Fraunces and DM Sans typography, rounded cards, and mobile reflow. This first version focuses on Home, Groups, club and thread pages, books, and shelves.

### Group-owned lists

In the loopback preview, choose a fictional reader and open **Group lists** from the group page. The same lists are available over MCP. List stewards can allow contributions from any member, selected roles, or specific members. Items reference a BookHive book, a Voxport episode, or an HTTPS page. Group-list changes in this preview use synthetic accounts and local storage. Live group Space storage and Semble collection writes are pending.

## AT Protocol data

The primary book URI is a DID-based `at://…/buzz.bookhive.book/…` reference. BookHive uses the singular collection name. The record holds status, `stars` as an optional integer from 1 to 10, and optional review text. If present, `hiveBookUri` points to additional catalog metadata. Ratings and reviews update the member's existing book record rather than creating a separate Collective rating.

BookHive's status shelves derive from the `buzz.bookhive.defs` statuses in the member's library. Its named shelves use `social.popfeed.feed.list` and `social.popfeed.feed.listItem`. The reader joins book items to library entries using Hive ID and ISBN where present. Some public Popfeed book items lack identifiers. Those appear with their shelf metadata and no assumed BookHive match. The adapter reports a partial read when it reaches the pagination bound.

`src/bookhive.mjs` reads directly from the already verified PDS for a member DID. `src/atmosphere.mjs` uses the reference Group Host's actor-groups, members, and indexed Space calls. It checks membership before reading member libraries or Space records. Production callers must supply verified identity, the exact service-auth audience, and outbound policy for verified PDS origins.

[BookHive book schema](https://github.com/nperez0111/bookhive/blob/a2178f456d926f23d3c5a32ae3908d2c7b66b742/lexicons/book.json) · [BookHive shelf implementation](https://github.com/nperez0111/bookhive/blob/a2178f456d926f23d3c5a32ae3908d2c7b66b742/src/services/lists.ts) · [Group Host reference Lexicons](https://github.com/bluesky-social/group-host/tree/92cde17506ee99e32e798d4dfea7728a12a0e5e4/lexicons/org/atgrp/internal)

## Cloudflare and hosted integration

`npm run build` checks the Worker bundle without deploying. The Worker serves the website and MCP with the same application services. Static assets and the preview Durable Object are configured in `wrangler.jsonc`. The HTML design exports, credentials, and deployed domain settings are kept out of the repository.

Hosted requests require a trusted `GROUPS` service binding before they can access club data. See [the hosting contract](HOSTING.md). The local review and discussion flows are ready for preview. Hosted authentication, actual Group Host requests, and member-authorized PDS writes still need deployment-specific integration and verification. No DNS cutover or production deployment is part of the preview.

## Validation

```sh
npm test
npm run build
node scripts/check-bookhive.mjs AT_URI VERIFIED_PDS_ORIGIN
```

The last command performs public reads and can validate a real book and public shelf records against the bundled upstream definitions. It prints record and collection metadata.

## License

Original code is available under the [MIT License](LICENSE). Third-party assets, trademarks and dependencies retain their respective terms.
