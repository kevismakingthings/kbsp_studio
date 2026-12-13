// KBSP Sync storage: one SQLite file (node:sqlite). Records are kept as JSON with the device that
// sent them and a sequence number; losing versions go to history (the last 20 per record).
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export function openDb(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS records (tbl TEXT NOT NULL, id TEXT NOT NULL, created_at TEXT, updated_at TEXT NOT NULL,
      device TEXT, deleted INTEGER NOT NULL DEFAULT 0, data TEXT NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (tbl, id));
    CREATE INDEX IF NOT EXISTS ix_records_seq ON records(seq);
    CREATE TABLE IF NOT EXISTS history (hid INTEGER PRIMARY KEY AUTOINCREMENT, tbl TEXT, id TEXT, record TEXT, at TEXT);
    CREATE INDEX IF NOT EXISTS ix_history_rec ON history(tbl, id);
    CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT, token_hash TEXT UNIQUE, created_at TEXT, last_seen TEXT, revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, expires_at TEXT, used_at TEXT, created_by TEXT);
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
  `);
  if (!db.prepare('PRAGMA table_info(devices)').all().some((c) => c.name === 'kind')) db.exec('ALTER TABLE devices ADD COLUMN kind TEXT');
  const q = (sql) => db.prepare(sql);
  const st = {
    getRec: q('SELECT * FROM records WHERE tbl = ? AND id = ?'),
    putRec: q(`INSERT INTO records (tbl, id, created_at, updated_at, device, deleted, data, seq) VALUES (?,?,?,?,?,?,?,?)
      ON CONFLICT(tbl, id) DO UPDATE SET created_at = excluded.created_at, updated_at = excluded.updated_at, device = excluded.device,
      deleted = excluded.deleted, data = excluded.data, seq = excluded.seq`),
    pull: q('SELECT * FROM records WHERE seq > ? ORDER BY seq LIMIT ?'),
    getSeq: q("SELECT v FROM meta WHERE k = 'seq'"),
    setSeq: q("INSERT INTO meta (k, v) VALUES ('seq', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"),
    addHist: q('INSERT INTO history (tbl, id, record, at) VALUES (?,?,?,?)'),
    trimHist: q('DELETE FROM history WHERE tbl = ? AND id = ? AND hid NOT IN (SELECT hid FROM history WHERE tbl = ? AND id = ? ORDER BY hid DESC LIMIT 20)'),
    addDevice: q('INSERT INTO devices (id, name, token_hash, created_at, last_seen, kind) VALUES (?,?,?,?,?,?)'),
    deviceById: q('SELECT * FROM devices WHERE id = ?'),
    deviceByToken: q('SELECT * FROM devices WHERE token_hash = ?'),
    seen: q('UPDATE devices SET last_seen = ? WHERE id = ?'),
    devices: q("SELECT id, name, created_at, last_seen FROM devices WHERE revoked_at IS NULL AND (kind IS NULL OR kind != 'worker') ORDER BY created_at"),
    revokeWorkers: q("UPDATE devices SET revoked_at = ? WHERE kind = 'worker' AND revoked_at IS NULL"),
    revoke: q('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL'),
    addCode: q('INSERT INTO codes (code, expires_at, created_by) VALUES (?,?,?)'),
    getCode: q('SELECT * FROM codes WHERE code = ?'),
    useCode: q('UPDATE codes SET used_at = ? WHERE code = ? AND used_at IS NULL'),
  };
  const toRecord = (r) => r && ({ table: r.tbl, id: r.id, created_at: r.created_at, updated_at: r.updated_at, device: r.device, deleted: r.deleted, data: JSON.parse(r.data), seq: r.seq });
  return {
    db, st,
    close: () => db.close(),
    tx(fn) { db.exec('BEGIN'); try { const out = fn(); db.exec('COMMIT'); return out; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    getRecord: (tbl, id) => toRecord(st.getRec.get(tbl, id)),
    nextSeq() { const n = Number((st.getSeq.get() || { v: 0 }).v) + 1; st.setSeq.run(String(n)); return n; },
    putRecord(r, seq) { st.putRec.run(r.table, r.id, r.created_at || null, r.updated_at, r.device || null, r.deleted ? 1 : 0, JSON.stringify(r.data || {}), seq); },
    addHistory(r, at) { st.addHist.run(r.table, r.id, JSON.stringify(r), at); st.trimHist.run(r.table, r.id, r.table, r.id); },
    pull: (since, limit) => st.pull.all(since, limit).map(toRecord),
  };
}
