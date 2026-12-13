// Sync merge rules, shared by the apps and the sync server. A record is
// { table, id, updated_at, device, deleted: 0|1, data }. The newer updated_at wins (ties: the
// higher device id). A winning change is laid over the current fields, so fields the sender's app
// doesn't know (an older version) are kept.
import { TABLES } from '../schema.js';

// Per-device bookkeeping; deletions travel as deleted records, not as tombstone rows.
export const SYNC_EXCLUDED = ['notifications_sent', 'sync_outbox', 'sync_local', 'tombstones'];

export const syncTables = () => Object.keys(TABLES).filter((t) => !SYNC_EXCLUDED.includes(t));

export function newer(a, b) {
  if (a.updated_at !== b.updated_at) return a.updated_at > b.updated_at;
  return String(a.device || '') > String(b.device || '');
}

export function mergeRecord(current, incoming) {
  if (!current) return { record: { ...incoming, data: incoming.deleted ? {} : { ...incoming.data } }, accepted: true, loser: null };
  if (!newer(incoming, current)) return { record: current, accepted: false, loser: incoming };
  const data = incoming.deleted ? {} : { ...(current.deleted ? {} : current.data), ...incoming.data };
  return { record: { ...incoming, deleted: incoming.deleted ? 1 : 0, data }, accepted: true, loser: current };
}
