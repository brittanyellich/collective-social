import { z } from 'zod';

export const listKey = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);
export const listName = z.string().trim().min(1).max(100);
const role = z.string().regex(/^[a-z][a-z-]{2,63}$/);
const did = z.string().max(512).regex(/^did:[a-z0-9]+:[A-Za-z0-9.:%_-]+$/);
export const listPolicy = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('anyMember') }),
  z.strictObject({ kind: z.literal('selectedRoles'), roles: z.array(role).min(1).max(20) }),
  z.strictObject({ kind: z.literal('specificPeople'), people: z.array(did).min(1).max(50) }),
]);
export const bookListUri = z.string().max(768).regex(/^at:\/\/did:[a-z0-9]+:[A-Za-z0-9.:%_-]+\/buzz\.bookhive\.book\/[A-Za-z0-9._~:-]+$/);
export const listSource = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('book'), uri: bookListUri }),
  z.strictObject({ kind: z.literal('podcastEpisode'), uri: z.string().max(768).regex(/^at:\/\/did:[a-z0-9]+:[A-Za-z0-9.:%_-]+\/live\.voxport\.podcast\.episode\/[A-Za-z0-9._~:-]+$/) }),
  z.strictObject({ kind: z.literal('link'), url: z.url({ protocol: /^https$/ }).max(2048), title: listName }),
]);
export const retryId = z.string().regex(/^[A-Za-z0-9_-]{8,128}$/);

export function canContribute(policy, { roles, did }) {
  return policy.kind === 'anyMember'
    || (policy.kind === 'selectedRoles' && roles.some(role => policy.roles.includes(role)))
    || (policy.kind === 'specificPeople' && policy.people.includes(did));
}

export const listSearch = z.object({
  query: z.string().trim().min(1).max(100),
  kind: z.enum(['book', 'podcastEpisode']).optional(),
});
