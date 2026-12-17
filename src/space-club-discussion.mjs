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

// One validator for listed response rows: the thread filter and the diagnostic counts
// both use its reason code, so they cannot diverge.
export const responseRowReasons = ['accepted', 'badRow', 'missingRepo', 'badRepo', 'uriPrefix', 'badRkey', 'uriShape', 'schema', 'sectionMismatch'];
export function responseRowReason(row, space, sectionId) {
  if (!row || typeof row !== 'object') return 'badRow';
  if (row.repo === undefined || row.repo === null || row.repo === '') return 'missingRepo';
  if (typeof row.repo !== 'string' || !groupDid.test(row.repo)) return 'badRepo';
  if (typeof row.uri !== 'string' || !row.uri.startsWith(`${space}/${row.repo}/${clubResponseCollection}/`)) return 'uriPrefix';
  const parts = row.uri.split('/');
  if (!/^[A-Za-z0-9._~-]{1,128}$/.test(parts.at(-1))) return 'badRkey';
  if (parts.length !== 7) return 'uriShape';
  const parsed = response.safeParse(row.value);
  if (!parsed.success) return 'schema';
  return parsed.data.section === sectionId ? 'accepted' : 'sectionMismatch';
}

// Attached to a thread only when diagnostics were requested; a Symbol, so JSON never carries it.
export const discussionDiagnostic = Symbol('discussionDiagnostic');
const diagnosticWindow = 24 * 60 * 60 * 1000;

// Diagnostics run only for the one configured member, group and section, inside a
// window that has not passed and ends at most 24 hours ahead.
export function discussionDiagnosticsActive(config, { actor, group, section }, now = Date.now()) {
  if (!config || typeof config !== 'object') return false;
  const until = Date.parse(config.until);
  return Number.isFinite(until) && until > now && until <= now + diagnosticWindow
    && groupDid.test(config.actor ?? '') && config.actor === actor && config.group === group
    && typeof config.section === 'string' && config.section === section;
}

function countReasons(rows, actor, space, sectionId) {
  const blank = () => Object.fromEntries([...responseRowReasons, 'diagError'].map(reason => [reason, 0]));
  const all = blank();
  const own = blank();
  for (const row of rows) {
    let reason;
    try {
      reason = responseRowReason(row, space, sectionId);
    } catch {
      reason = 'diagError';
    }
    all[reason] += 1;
    // Compared in process only; no identifier leaves this function.
    if (row && typeof row === 'object' && row.repo === actor) own[reason] += 1;
  }
  return { rowsTotal: rows.length, all, own };
}

export function spaceClubDiscussion({ actor, membership, readAgenda, records, discussion = false }) {
  return async function thread(group, sectionId, { reveal = false, diagnose = false } = {}) {
    if (!groupDid.test(actor ?? '') || !groupDid.test(group ?? '')
      || (await membership({ actor, group }))?.did !== actor) throw new RequestError(404, 'Group unavailable');
    const { space } = clubSpaceTarget(group, { discussion });
    const context = { actor, group, space };
    const progressUri = `${space}/${actor}/${clubProgressCollection}/${sectionId}`;
    // Responses are matched to the section here, not by the host's field filter:
    // records the host's field index misses would otherwise never be listed. This
    // reads every section's responses under the reader's 10 pages x 100 cap;
    // past it the reader throws (502) and the page shows its error, never a partial list.
    // These start alongside the agenda, after the membership check above; an agenda
    // or section failure is still the error the caller sees.
    const spaceReads = Promise.all([
      records({ ...context, collection: clubResponseCollection }),
      records({ ...context, collection: clubProgressCollection, uri: progressUri }),
    ]);
    spaceReads.catch(() => {});
    const { club } = await readAgenda(group);
    const section = club?.sections.find(item => item.id === sectionId);
    if (!section) throw new RequestError(404, 'Section unavailable');
    const [rows, progressRows] = await spaceReads;
    const progressValue = sectionProgressRecord.safeParse(progressRows.find(row => row.repo === actor && row.uri === progressUri)?.value);
    const finished = progressValue.success && progressValue.data.finished && progressValue.data.section === section.id;
    const responses = rows.flatMap(row => {
      if (responseRowReason(row, space, section.id) !== 'accepted') return [];
      const { text, createdAt, parent, spoiler } = response.parse(row.value);
      return [{ ref: row.uri, actor: row.repo, name: row.repo, text, createdAt, parent, spoiler }];
    });
    // reveal is an explicit member opt-in; membership and the section were both checked above.
    const visible = row => !row.spoiler || finished || reveal || row.actor === actor;
    const roots = new Set(responses.filter(row => !row.parent && visible(row)).map(row => row.ref));
    const posts = responses.filter(row => visible(row) && (!row.parent || roots.has(row.parent)));
    const result = { section, finished, hiddenSpoilers: posts.length < responses.length, hiddenCount: responses.length - posts.length,
      ...(reveal && { revealed: true }), posts };
    if (diagnose) {
      try {
        result[discussionDiagnostic] = { phase: 'discussion-read', ...countReasons(rows, actor, space, section.id),
          ownVisible: posts.filter(row => row.actor === actor).length, finished };
      } catch {
        result[discussionDiagnostic] = { phase: 'discussion-read', diagError: true };
      }
    }
    return result;
  };
}
