// Simulated-latency harness for MCP club reads on the issuer. No network: every
// upstream (session store, PDS service auth, Group Host, BookHive PDS) is a fake
// with a fixed delay. Usage: node scripts/mcp-latency-harness.mjs [--before <src dir>]
// --before runs the old per-reader wiring against an older checkout's src directory.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const args = process.argv.slice(2);
const beforeDir = args[0] === '--before' ? resolve(args[1]) : undefined;
const src = beforeDir ?? resolve(import.meta.dirname, '../src');
const load = name => import(pathToFileURL(`${src}/${name}`).href);
const { pdsServiceAuth } = await load('pds-service-auth.mjs');
const pdsSessions = await load('issuer-pds-sessions.mjs');
const { clubSpaceReader } = await load('club-space-reader.mjs');
const { spaceClubAgenda } = await load('space-club-agenda.mjs');
const { spaceClubDiscussion } = await load('space-club-discussion.mjs');
const { spaceClubSuggestions } = await load('space-club-suggestions.mjs');
const { browserBookHive } = await load('browser-reading.mjs');
const { clubSpaceTarget } = await load('club-space.mjs');

const scale = Number(process.env.MCP_HARNESS_SCALE ?? 1);
const latency = Object.fromEntries(Object.entries({ store: 150, tokenInfo: 0, svcauth: 250, grain: 400, bookPds: 250, identity: 250 })
  .map(([name, ms]) => [name, ms * scale]));
const sleep = ms => new Promise(done => setTimeout(done, ms));
const group = 'did:plc:bnq5k43mh4ekjlqsktkzif3c';
const actor = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const host = { origin: 'https://groups.example.test', audience: 'did:web:groups.example.test#atgrp' };
const bookRepo = 'did:plc:bbbbbbbbbbbbbbbbbbbbbbbb';
const bookUri = `at://${bookRepo}/buzz.bookhive.book/3kbook`;
const cid = 'bafyreibook';
const counts = {};
const count = name => { counts[name] = (counts[name] ?? 0) + 1; };

const scope = ['atproto', 'org.atgrp.internal.listMembers', 'org.atgrp.internal.listSpaceRecords']
  .map(method => method === 'atproto' ? method : `rpc:${method}?${new URLSearchParams({ aud: host.audience })}`).join(' ');
const exp = () => Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url');
const session = {
  did: actor,
  async getTokenInfo() { await sleep(latency.tokenInfo); return { sub: actor, scope }; },
  async fetchHandler() { count('svcauth'); await sleep(latency.svcauth); return Response.json({ token: `e30.${exp()}.sig` }); },
};
const client = { async restore(did) { count('store'); await sleep(latency.store); return did === actor ? session : undefined; } };
const clientFor = () => client;

const schedule = clubSpaceTarget(group, { schedule: true }).space;
const discussion = clubSpaceTarget(group, { discussion: true }).space;
function rowsFor(url) {
  const collection = url.searchParams.get('collection');
  const space = url.searchParams.get('space');
  if (collection === 'app.collectivesocial.group.agenda') return [{ repo: group, uri: `${space}/${group}/${collection}/self`,
    value: { $type: collection, book: { uri: bookUri, cid }, meetingKey: 'aaaaaaaaaaaaa', section: { id: 's1', name: 'Part one' } } }];
  if (collection === 'community.lexicon.calendar.event') return [{ repo: group, uri: `${space}/${group}/${collection}/aaaaaaaaaaaaa`,
    value: { $type: collection, name: 'Meetup', createdAt: '2026-01-01T00:00:00Z', startsAt: '2027-01-01T00:00:00Z' } }];
  return [];
}
async function fetch(input) {
  const url = new URL(input);
  if (url.origin === host.origin) {
    count('grain');
    await sleep(latency.grain);
    if (url.pathname.endsWith('listMembers')) return Response.json({ members: [{ actor: { did: actor }, roles: [{ role: 'member' }] }] });
    return Response.json({ records: rowsFor(url) });
  }
  count('bookPds');
  await sleep(latency.bookPds);
  return Response.json({ uri: bookUri, cid, value: { $type: 'buzz.bookhive.book', title: 'Book', authors: 'Author', hiveId: 'bk_1' } });
}
const resolveIdentity = async () => {
  count('identity');
  await sleep(latency.identity);
  return { did: bookRepo, didDoc: { id: bookRepo, service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.example.test' }] } };
};
const identities = new Map();
const cachedIdentity = did => identities.get(did) ?? identities.set(did, resolveIdentity(did)).get(did);
const readBook = async ({ uri }) => (await browserBookHive(bookRepo, { fetch, resolveIdentity: cachedIdentity })).book(uri);

function beforeWiring() {
  const credential = () => pdsServiceAuth({ oauthClient: pdsSessions.scopedPdsSessions({ clientFor }), audiences: [host.audience], readMembers: true, readClubSpace: true });
  const reader = clubSpaceReader({ group, host, schedule: true, readAgenda: true, fetch, credential: credential() });
  const memberReader = clubSpaceReader({ group, host, discussion: true, fetch, credential: credential() });
  const discussionReader = clubSpaceReader({ group, host, discussion: true, fetch, credential: credential() });
  const agenda = ({ actor }) => spaceClubAgenda({ actor, ...reader, schedule: true, readBook })(group);
  return {
    agenda,
    thread: () => spaceClubDiscussion({ actor, readAgenda: () => agenda({ actor }), ...discussionReader, discussion: true })(group, 's1'),
    suggestions: async () => spaceClubSuggestions({ actor, group, ...memberReader, session: await client.restore(actor) }).list(group),
  };
}

async function afterWiring() {
  const { mcpClubServices } = await load('mcp-club.mjs');
  const services = mcpClubServices({ group, host, schedule: true, audiences: [host.audience], fetch, clientFor, readBook,
    discussion: true, suggestions: true });
  return {
    agenda: () => services.clubAgenda({ actor, group }),
    thread: () => services.clubDiscussion({ actor }).thread(group, 's1'),
    suggestions: async () => (await services.clubSuggestions({ actor })).list(group),
  };
}

const results = {};
for (const name of ['agenda', 'thread', 'suggestions']) {
  // Fresh caches per endpoint, so each cold run is cold.
  identities.clear();
  const wiring = beforeDir ? beforeWiring() : await afterWiring();
  for (const phase of ['cold', 'warm']) {
    for (const key of Object.keys(counts)) delete counts[key];
    const started = performance.now();
    await wiring[name]({ actor });
    results[`${name} ${phase}`] = { ms: Math.round(performance.now() - started), calls: { ...counts } };
  }
}
console.log(JSON.stringify({ wiring: beforeDir ? 'before' : 'after', latency, results }, null, 1));
