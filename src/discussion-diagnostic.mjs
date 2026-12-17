// Redacted discussion-read diagnostics: the issuer container sets this header, and the
// issuer ingress Worker validates it against this allowlist, logs it and strips it.
export const diagnosticHeader = 'x-collective-diagnostic';

const reasons = ['accepted', 'badRow', 'missingRepo', 'badRepo', 'uriPrefix', 'badRkey', 'uriShape', 'schema', 'sectionMismatch', 'diagError'];
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 100_000;
const counts = value => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === reasons.length && reasons.every(reason => count(value[reason]));

// Returns a fresh object holding only allowlisted counters and booleans, or undefined.
export function parseDiagnostic(text) {
  if (typeof text !== 'string' || text.length > 2000) return;
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    return;
  }
  if (!value || typeof value !== 'object' || value.phase !== 'discussion-read') return;
  if (value.diagError === true && Object.keys(value).length === 2) return { phase: 'discussion-read', diagError: true };
  const keys = ['phase', 'rowsTotal', 'all', 'own', 'ownVisible', 'finished'];
  if (Object.keys(value).length !== keys.length || !keys.every(key => key in value)) return;
  if (!count(value.rowsTotal) || !count(value.ownVisible) || typeof value.finished !== 'boolean'
    || !counts(value.all) || !counts(value.own)) return;
  const pick = source => Object.fromEntries(reasons.map(reason => [reason, source[reason]]));
  return { phase: 'discussion-read', rowsTotal: value.rowsTotal, all: pick(value.all), own: pick(value.own),
    ownVisible: value.ownVisible, finished: value.finished };
}
