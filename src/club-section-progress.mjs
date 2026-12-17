import { clubSpaceTarget } from './club-space.mjs';
import { clubProgressCollection, sectionProgressRecord } from './space-club-discussion.mjs';

export async function clubSectionProgress({ actor, group, section, roster }, { records, discussion = false }) {
  const members = new Set(roster);
  if (!members.has(actor)) return;
  const { space } = clubSpaceTarget(group, { discussion });
  // Listed unfiltered and matched to the section here: the host's field index can miss records.
  // A read failure or page-cap overflow throws, so callers show no aggregate rather than a false count.
  const rows = await records({ actor, group, space, collection: clubProgressCollection });
  const latest = new Map();
  for (const row of rows) {
    if (!members.has(row.repo) || row.uri !== `${space}/${row.repo}/${clubProgressCollection}/${section}`) continue;
    const progress = sectionProgressRecord.safeParse(row.value);
    if (!progress.success || progress.data.section !== section) continue;
    if (!latest.has(row.repo) || Date.parse(progress.data.updatedAt) > Date.parse(latest.get(row.repo).updatedAt)) {
      latest.set(row.repo, progress.data);
    }
  }
  return { total: members.size, finished: [...latest].filter(([, value]) => value.finished).map(([did]) => did) };
}
