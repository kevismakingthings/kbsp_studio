// What the sync server's worker is running for this studio, read from the server.services
// setting (the worker keeps it up to date; keys themselves never come back out of the server).
export const SERVER_SERVICES = ['instagram', 'esign'];
export const SERVICE_LABELS = { instagram: 'Instagram replies', esign: 'E-signing' };

const FRESH_MS = 10 * 60 * 1000;

export function serverServices(store) {
  return store.getSetting('server.services', null) || {};
}

export function serverRuns(store, name) {
  return !!(serverServices(store)[name] || {}).on;
}

// The server is checking DMs, so a computer can skip its own check. A check stamped far in the
// future (a clock gone wrong) doesn't count, or the computers would stand down for good.
export function serverChecksDms(store, now = Date.now()) {
  const ig = serverServices(store).instagram;
  if (!ig || !ig.on || !ig.checkedAt) return false;
  const age = now - Date.parse(ig.checkedAt);
  return age < FRESH_MS && age > -FRESH_MS;
}

// The phone can queue a reply: the server's Instagram switch is on and its worker checked DMs
// lately (by the same rule), so a stopped worker doesn't leave replies "Sending…" for good.
export function serverTakesReplies(store, now = Date.now()) {
  return serverChecksDms(store, now);
}

function sorted(v) {
  if (Array.isArray(v)) return v.map(sorted);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]));
  return v;
}

// A short, stable tag for a set of keys, to tell whether the server holds the same ones.
export async function fingerprint(secrets) {
  const bytes = new TextEncoder().encode(JSON.stringify(sorted(secrets)));
  const hash = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}
