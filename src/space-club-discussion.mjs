import { z } from 'zod';
import { clubSpaceTarget } from './club-space.mjs';
import { groupDid } from './group-directory.mjs';
import { RequestError } from './state.mjs';

export const clubResponseCollection = 'app.collectivesocial.group.response';
export const clubProgressCollection = 'app.collectivesocial.group.progress';

const response = z.object({ $type: z.literal(clubResponseCollection), section: z.string(), text: z.string().min(1).max(2000),
  createdAt: z.iso.datetime({ offset: true }), parent: z.string().max(1200).optional(), spoiler: z.boolean().optional() });
export const sectionProgressRecord = z.object({ $type: z.literal(clubProgressCollection), section: z.string(), finished: z.boolean(),
  updatedAt: z.iso.datetime({ offset: true }) });

export function spaceClubDiscussion({ actor, membership, readAgenda, records, discussion = false, diagnose }) {
  return async function thread(group, sectionId, { reveal = false } = {}) {
    if (!groupDid.test(actor ?? '') || !groupDid.test(group ?? '')
      || (await membership({ actor, group }))?.did !== actor) throw new RequestError(404, 'Group unavailable');
    const { club } = await readAgenda(group);
    const section = club?.sections.find(item => item.id === sectionId);
    if (!section) throw new RequestError(404, 'Section unavailable');
    const { space } = clubSpaceTarget(group, { discussion });
    const context = { actor, group, space };
    function owns(row, collection) {
      return groupDid.test(row.repo ?? '') && row.uri?.startsWith(`${space}/${row.repo}/${collection}/`)
        && /^[A-Za-z0-9._~-]{1,128}$/.test(row.uri.split('/').at(-1))
        && row.uri.split('/').length === 7;
    }
    // Responses are matched to the section here, not by the host's field filter:
    // records the host's field index misses would otherwise never be listed. This
    // reads every section's responses under the reader's 10 pages x 100 cap;
    // past it the reader throws (502) and the page shows its error, never a partial list.
    const [rows, progressRows] = await Promise.all([
      records({ ...context, collection: clubResponseCollection }),
      records({ ...context, collection: clubProgressCollection,
        uri: `${space}/${actor}/${clubProgressCollection}/${section.id}` }),
    ]);
    const progressUri = `${space}/${actor}/${clubProgressCollection}/${section.id}`;
    const progressValue = sectionProgressRecord.safeParse(progressRows.find(row => row.repo === actor && row.uri === progressUri)?.value);
    const finished = progressValue.success && progressValue.data.finished && progressValue.data.section === section.id;
    const responses = rows.flatMap(row => {
      const parsed = response.safeParse(row.value);
      if (!owns(row, clubResponseCollection) || !parsed.success || parsed.data.section !== section.id) return [];
      const { text, createdAt, parent, spoiler } = parsed.data;
      return [{ ref: row.uri, actor: row.repo, name: row.repo, text, createdAt, parent, spoiler }];
    });
    if (diagnose) {
      // Diagnostics only, for the viewer's own rows: counts per rejection reason, no bodies or URIs.
      const rejected = { uriPrefix: 0, rkey: 0, segments: 0, schema: 0, section: 0 };
      const own = rows.filter(row => row.repo === actor);
      for (const row of own) {
        const parts = row.uri?.split('/') ?? [];
        const parsed = response.safeParse(row.value);
        if (!row.uri?.startsWith(`${space}/${row.repo}/${clubResponseCollection}/`)) rejected.uriPrefix += 1;
        else if (!/^[A-Za-z0-9._~-]{1,128}$/.test(parts.at(-1))) rejected.rkey += 1;
        else if (parts.length !== 7) rejected.segments += 1;
        else if (!parsed.success) rejected.schema += 1;
        else if (parsed.data.section !== section.id) rejected.section += 1;
      }
      try {
        diagnose({ phase: 'discussion-read', rowsTotal: rows.length, ownRowsTotal: own.length,
          ownAccepted: responses.filter(row => row.actor === actor).length, rejected });
      } catch {}
    }
    // reveal is an explicit member opt-in; membership and the section were both checked above.
    const visible = row => !row.spoiler || finished || reveal || row.actor === actor;
    const roots = new Set(responses.filter(row => !row.parent && visible(row)).map(row => row.ref));
    const posts = responses.filter(row => visible(row) && (!row.parent || roots.has(row.parent)));
    return { section, finished, hiddenSpoilers: posts.length < responses.length, hiddenCount: responses.length - posts.length,
      ...(reveal && { revealed: true }), posts };
  };
}
