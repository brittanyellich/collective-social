// Models the signed-in group page read path with measured upstream latencies
// (Dec 2026, from a US client): PDS getServiceAuth 230 ms, Grain XRPC 580 ms,
// PLC 230 ms, BookHive listRecords on a PDS 220 ms. Run: node scripts/bench-read.mjs
import { browserReading } from '../src/browser-reading.mjs';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const members = Number(process.env.MEMBERS ?? 12);
const group = 'did:plc:overcommitted';
const did = index => `did:plc:member${String(index).padStart(4, '0')}`;
const counts = { serviceAuth: 0, grain: 0, plc: 0, pds: 0 };
const host = { origin: 'https://groups.test', audience: 'did:web:groups.test' };
// Mirrors pds-service-auth: one PDS mint per actor, audience and method, reused for 45 s.
const minted = new Map();
const credential = async ({ method = 'x' } = {}) => {
  if (!minted.has(method)) minted.set(method, (async () => { counts.serviceAuth += 1; await wait(230); return 'token'; })());
  return minted.get(method);
};
const resolveIdentity = async id => { counts.plc += 1; await wait(230);
  return { did: id, didDoc: { service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: 'https://pds.test' }] } }; };
async function grain(method) { await credential({ method }); counts.grain += 1; await wait(580); return method; }
const read = browserReading({
  hosts: [host], credential, resolveIdentity,
  async fetch(url) {
    if (url.hostname === 'groups.test') {
      counts.grain += 1; await wait(580);
      if (url.pathname.endsWith('getActorGroups')) return Response.json({ groups: [{ did: group, displayName: 'Overcommitted' }] });
      return Response.json({ members: Array.from({ length: members }, (_, index) => ({ actor: { did: did(index), handle: `m${index}.test` } })) });
    }
    counts.pds += 1; await wait(220);
    return Response.json({ records: [] });
  },
  // Same shape as spaceClubAgenda: membership, then agenda records, then events alongside the book.
  agenda: async () => { await grain('membership'); await grain('agenda'); await Promise.all([grain('events'), resolveIdentity(did(0)).then(() => wait(220))]);
    return { list: [], club: { current: 's1', sections: [] } }; },
  sectionProgress: async () => { await grain('progress'); return { finished: [], total: members }; },
});
// browser-session starts the steward check (a Grain membership call) alongside the read.
async function page() {
  for (const key of Object.keys(counts)) counts[key] = 0;
  const started = performance.now();
  await Promise.all([read({ actor: did(0), name: 'm0' }, 'group', group), grain('org.atgrp.getMembership')]);
  return { ms: Math.round(performance.now() - started), counts: { ...counts } };
}
console.log(JSON.stringify({ members, first: await page(), repeat: await page() }));
