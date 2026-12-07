import { canContribute } from './group-list.mjs';

export class DemoState {
  constructor(ctx) {
    this.store = ctx.storage;
  }

  async fetch(request) {
    const { operation, key, actor, value, requestId } = await request.json();
    if (operation === 'list') {
      const rows = await this.store.list({ prefix: key, limit: 100 });
      return Response.json([...rows.values()]);
    }
    if (operation === 'group-list-entry' || operation === 'group-list-create' || operation === 'group-list-policy') {
      const result = await this.store.transaction(async (txn) => {
        const stored = await txn.get(value.listKey);
        const list = stored ?? value.defaultList;
        if (operation === 'group-list-create') {
          if (list) return { status: 409 };
          await txn.put(value.listKey, value.list);
          return { status: 201, row: value.list };
        }
        if (!list) return { status: 404 };
        if (operation === 'group-list-policy') {
          const next = { ...list, policy: value.policy };
          await txn.put(value.listKey, next);
          return { status: 200, row: next };
        }
        if (!canContribute(list.policy, value.access)) return { status: 403 };
        const priorRequest = await txn.get(value.retryKey);
        if (priorRequest) {
          return priorRequest.payload === value.payload ? { status: 200, row: priorRequest.row } : { status: 409 };
        }
        const previous = await txn.get(key);
        const row = previous ?? { item: value.item, contributor: value.access.did, createdAt: new Date().toISOString() };
        if (!previous) await txn.put(key, row);
        await txn.put(value.retryKey, { payload: value.payload, row });
        return { status: previous ? 200 : 201, row };
      });
      return Response.json(result.row ?? null, { status: result.status });
    }
    const result = await this.store.transaction(async (txn) => {
      const existing = await txn.get(key);
      if (operation === 'post' && existing) {
        if (existing.text !== value.text || existing.parent !== value.parent || !!existing.spoiler !== !!value.spoiler) return { conflict: true };
        return existing;
      }
      const row = { ...value, actor, requestId, createdAt: new Date().toISOString() };
      await txn.put(key, row);
      return row;
    });
    return Response.json(result, { status: result.conflict ? 409 : 200 });
  }
}

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
