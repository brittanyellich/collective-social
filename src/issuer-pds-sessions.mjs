import { hasGroupPermission } from './pds-service-auth.mjs';
import { scopeList } from './scope-list.mjs';

const prefix = 'rpc:org.atgrp.';
const join = prefix + 'requestJoin?';
const reads = prefix + 'internal.getActorGroups?';
const clubReads = prefix + 'internal.listSpaceRecords?';

export function sessionPartition(scope) {
  if (!scope) return null;
  if (scope === 'atproto') return 'identity-only';
  const scopes = scope.split(' ');
  if (scopes.some((permission) => permission.startsWith(clubReads))) return 'club';
  const hasJoin = scopes.some((permission) => permission.startsWith(join));
  const hasMemberships = scopes.some((permission) => permission.startsWith(reads));
  if (hasJoin && hasMemberships) return 'join-and-memberships';
  if (hasJoin) return 'join';
  if (hasMemberships) return 'memberships';
  return null;
}

export function scopedPdsSessions({ clientFor, jwks }) {
  async function* available(actor, partitions) {
    for (const partition of partitions) {
      try {
        const session = await clientFor(partition).restore(actor);
        if (session?.did !== actor) continue;
        const info = await session.getTokenInfo();
        if (info.sub === actor) yield { session, permissions: scopeList(info.scope) };
      } catch {
        // Another scoped login can still supply the requested permission.
      }
    }
  }

  return {
    jwks,
    async restoreFor(actor, { audience, method }) {
      const partition = method === 'org.atgrp.internal.listMembers' ? 'club' : sessionPartition(`rpc:${method}?`);
      const options = partition === 'club' ? ['club']
        : [...(partition ? [partition, 'join-and-memberships', null] : [null, 'join', 'join-and-memberships']), 'club'];
      for await (const { session, permissions } of available(actor, options)) {
        if (hasGroupPermission(permissions, audience, method)) return session;
      }
    },
    async hasPermissions(actor, required) {
      const missing = new Set(required);
      for await (const { permissions } of available(actor, [null, 'join', 'memberships', 'join-and-memberships', 'club'])) {
        for (const scope of permissions) missing.delete(scope);
        if (!missing.size) return true;
      }
      return false;
    },
  };
}

// One MCP call's view of the scoped clients: each actor's stored session is restored
// at most once per partition for the call, then shared by its Group Host reads. Build
// a new one for every call so the next call restores (and rechecks) it again.
export function requestScopedClients(clientFor) {
  const restored = new Map();
  return partition => ({
    restore(actor) {
      const key = JSON.stringify([partition, actor]);
      if (!restored.has(key)) restored.set(key, clientFor(partition).restore(actor));
      return restored.get(key);
    },
  });
}
