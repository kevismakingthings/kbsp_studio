// This device's side of sync: the outbox of changes not yet sent, applying changes from the
// server, and the device's own sync state (kept in sync_local, which never leaves the device).
import { TABLES } from '../schema.js';
import { syncTables } from './merge.js';

const SYNCED = new Set(syncTables());
const META = ['id', 'created_at', 'updated_at'];

export function localState(store) {
  return readState(store);
}
function readState(store) {
  const r = store.all("SELECT value FROM sync_local WHERE id = 'state'")[0];
  try { return r ? JSON.parse(r.value) : {}; } catch { return {}; }
}

export function setLocalState(store, patch) {
  const next = { ...readState(store), ...patch };
  store.save('sync_local', { id: 'state', value: next }, { silent: true });
  return next;
}

// Changes to send: the current row, or a delete. Oldest first.
export function pendingChanges(store, { limit = 500 } = {}) {
  const device = readState(store).deviceId || null;
  return store.all('SELECT table_name, entity_id, at FROM sync_outbox ORDER BY at LIMIT ?', [limit]).map((o) => {
    const row = SYNCED.has(o.table_name) ? store.get(o.table_name, o.entity_id) : null;
    if (!row) return { table: o.table_name, id: o.entity_id, created_at: null, updated_at: o.at, device, deleted: 1, data: {} };
    const data = {};
    for (const [k, v] of Object.entries(row)) if (!META.includes(k)) data[k] = v;
    return { table: o.table_name, id: o.entity_id, created_at: row.created_at, updated_at: row.updated_at, device, deleted: 0, data };
  });
}

// Sent: forget them, unless the record changed again since (it goes in the next push).
export function markPushed(store, records) {
  for (const r of records) store.run('DELETE FROM sync_outbox WHERE id = ? AND at = ?', [`${r.table}:${r.id}`, r.updated_at]);
  if (records.length) store.scheduleSave();
}

// Changes from the server. A local version that is newer (or not yet sent and newer) wins.
export function applyRemote(store, records) {
  let applied = 0, skipped = 0;
  store.batch(() => {
    for (const r of records) {
      if (!SYNCED.has(r.table) || !TABLES[r.table]) { skipped++; continue; }
      const local = store.get(r.table, r.id);
      const queued = store.all('SELECT at FROM sync_outbox WHERE id = ?', [`${r.table}:${r.id}`])[0];
      const mine = [local && local.updated_at, queued && queued.at].filter(Boolean).sort().pop();
      if (mine && mine >= r.updated_at) { skipped++; continue; }
      if (r.deleted) {
        if (!local) { skipped++; continue; }
        store.remove(r.table, r.id, { fromSync: true });
      } else {
        store.save(r.table, { ...r.data, id: r.id, created_at: r.created_at || r.updated_at, updated_at: r.updated_at, _keepUpdatedAt: true }, { fromSync: true });
      }
      applied++;
    }
  });
  return { applied, skipped };
}

// A device that joins an existing studio with a pairing code (the phone) starts as an exact copy of
// it: the starter packages, snippets and default settings it made on first run are dropped, not
// sent up, so they can't duplicate the studio's or win over its real settings.
export function resetForJoin(store) {
  for (const t of syncTables()) store.run(`DELETE FROM ${t}`);
  store.run('DELETE FROM sync_outbox');
  store.scheduleSave();
}
