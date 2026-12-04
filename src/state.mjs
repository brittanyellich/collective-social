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
    const result = await this.store.transaction(async (txn) => {
      const existing = await txn.get(key);
      if (operation === 'post' && existing) {
        if (existing.text !== value.text || existing.parent !== value.parent) return { conflict: true };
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
