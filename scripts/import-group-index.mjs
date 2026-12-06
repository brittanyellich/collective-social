import { createInterface } from 'node:readline';
import { groupDid } from '../src/group-directory.mjs';
import { openGroupIndex, declaration } from '../src/group-index.mjs';

const [filename, mode, ...extra] = process.argv.slice(2);
if (!filename || extra.length || (mode !== undefined && mode !== '--resume') || process.stdin.isTTY) {
  process.stderr.write('Usage: node scripts/import-group-index.mjs INDEX.sqlite [--resume] < events.ndjson\n');
  process.exit(2);
}

const index = openGroupIndex(filename);
let previous;
let imported = 0;
let lineNumber = 0;
const events = createInterface({ input: process.stdin, crlfDelay: Infinity });
try {
  if (index.cursor() !== undefined && mode !== '--resume') {
    throw new Error('Index has a cursor. Use a new file for backfill or --resume for an interrupted import.');
  }
  for await (const line of events) {
    lineNumber += 1;
    if (!line.trim()) continue;
    const frame = JSON.parse(line);
    const event = frame?.$type === 'message' ? frame.payload : undefined;
    if (!event || !Number.isSafeInteger(event.seq) || event.seq < 0 || typeof event.did !== 'string'
      || !groupDid.test(event.did) || (previous !== undefined && event.seq < previous)) {
      throw new Error('Expected ordered Jetstream v2 message envelopes');
    }
    const type = 'network.bsky.jetstream.subscribeEvents#';
    if (event.$type === type + 'commit') {
      if (event.collection !== declaration || !['create', 'update', 'delete'].includes(event.operation)) {
        throw new Error('Export must contain only group declaration commits');
      }
    } else if (event.$type !== type + 'account' || typeof event.active !== 'boolean') {
      throw new Error('Only commit and account events may be imported');
    }
    previous = event.seq;
    if (event.seq > (index.cursor() ?? -1)) {
      index.apply(frame);
      if (index.cursor() === event.seq) imported += 1;
    }
  }
  process.stdout.write(JSON.stringify({ imported, cursor: index.cursor() ?? null }) + '\n');
} catch (error) {
  process.stderr.write(`Import stopped at line ${lineNumber}: ${error.message}\n`);
  process.exitCode = 1;
} finally {
  events.close();
  index.close();
}
