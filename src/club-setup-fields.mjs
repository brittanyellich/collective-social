import { RequestError } from './state.mjs';

export function meetingStart(local, timeZone) {
  if (typeof local !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)
    || typeof timeZone !== 'string' || !/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/.test(timeZone)) {
    throw new RequestError(400, 'Choose a meetup date, time and time zone');
  }
  const utc = Date.parse(local + ':00Z');
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0, 16) !== local) {
    throw new RequestError(400, 'Choose a valid meetup date and time');
  }
  let format;
  try {
    format = new Intl.DateTimeFormat('sv-SE', {
      timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
  } catch {
    throw new RequestError(400, 'Choose a valid time zone');
  }
  const localISO = instant => format.format(instant).replace(' ', 'T');
  const candidates = new Set();
  for (const hours of [-36, 0, 36]) {
    const sample = utc + hours * 3_600_000;
    const offset = Date.parse(localISO(sample) + 'Z') - sample;
    const candidate = utc - offset;
    if (localISO(candidate) === local + ':00') candidates.add(candidate);
  }
  if (candidates.size !== 1) {
    throw new RequestError(400, 'Choose a time outside the daylight saving transition');
  }
  return new Date(candidates.values().next().value).toISOString();
}
