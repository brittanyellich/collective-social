// PDSes return granted scopes in their own normal form (for example
// `authority=did:plc:x` instead of `authority=did%3Aplc%3Ax`). Re-encode each
// granted scope the way Collective builds requested scopes, so they compare equal.
export function normalizeScope(value) {
  const query = value.indexOf('?');
  const head = query === -1 ? value : value.slice(0, query);
  const colon = head.indexOf(':');
  let prefix = head;
  if (colon !== -1) {
    try {
      prefix = head.slice(0, colon + 1) + encodeURIComponent(decodeURIComponent(head.slice(colon + 1)));
    } catch {
      return value;
    }
  }
  if (query === -1) return prefix;
  return prefix + '?' + new URLSearchParams(value.slice(query + 1)).toString();
}

export function scopeList(scope) {
  return typeof scope === 'string' ? scope.split(' ').filter(Boolean).map(normalizeScope) : [];
}
