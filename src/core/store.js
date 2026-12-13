// The database: SQLite compiled to WebAssembly (sql.js), running inside the app window.
//
// The whole database is held in memory and written to <data folder>/studio.db after each change
// (debounced, as one atomic temp-file + rename done by the native side). One file, always written
// whole, is the safest shape for Dropbox / Syncthing / Google Drive style folder sync.
import { TABLES, INDEXES, SCHEMA_VERSION } from './schema.js';
import { Emitter, newId, nowIso } from './util.js';
import { syncTables } from './sync/merge.js';

const SYNCED = new Set(syncTables());

export const DB_FILE = 'studio.db';

export class Store extends Emitter {
  // host: the native bridge (see src/host). SQL: the initialised sql.js module.
  constructor(host, SQL, { saveDelay = 400, file = DB_FILE } = {}) {
    super();
    this.host = host;
    this.SQL = SQL;
    this.file = file;
    this.saveDelay = saveDelay;
    this.db = null;
    this.saveTimer = null;
    this.dirty = false;
    this.readOnly = false;
    this.lastMtimeMs = 0;
    this.batchDepth = 0;
    this.batchTables = new Set();
    this.saving = Promise.resolve();
    this.saveError = null;
    this.clock = () => Date.now(); // this device's clock
    this.clockOffsetMs = 0; // correction learned from the sync server
  }

  // The time written into updated_at: this device's clock, corrected by the sync server's.
  stamp() {
    return new Date(this.clock() + (this.clockOffsetMs || 0)).toISOString();
  }

  async open() {
    const st = await this.host.stat(this.file);
    if (st.exists) {
      this.db = new this.SQL.Database(await this.host.read(this.file));
      this.lastMtimeMs = st.mtimeMs;
    } else {
      this.db = new this.SQL.Database();
    }
    this.migrate();
    if (!st.exists) await this.flush();
    return this;
  }

  migrate() {
    for (const [table, cols] of Object.entries(TABLES)) {
      this.db.run(`CREATE TABLE IF NOT EXISTS ${table} (id TEXT PRIMARY KEY, created_at TEXT, updated_at TEXT)`);
      const have = new Set(this.all(`PRAGMA table_info(${table})`).map((c) => c.name));
      for (const [col, type] of Object.entries(cols)) {
        if (have.has(col)) continue;
        const sqlType = type === 'int' ? 'INTEGER' : type === 'real' ? 'REAL' : 'TEXT';
        this.db.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${sqlType}`);
      }
    }
    for (const ix of INDEXES) this.db.run(ix);
    if (this.getSetting('schema_version') !== SCHEMA_VERSION) {
      this.setSetting('schema_version', SCHEMA_VERSION, { silent: true, fromSync: true }); // each device's own
    }
  }

  // ---------- low level ----------
  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  run(sql, params = []) {
    this.db.run(sql, params);
  }

  decode(table, row) {
    if (!row) return row;
    for (const [k, t] of Object.entries(TABLES[table])) {
      if (t === 'json' && typeof row[k] === 'string') {
        try { row[k] = JSON.parse(row[k]); } catch { /* keep raw */ }
      }
    }
    return row;
  }

  checkTable(table) {
    if (!TABLES[table]) throw new Error('Unknown table: ' + table);
  }

  // ---------- CRUD ----------
  list(table, opts = {}) {
    this.checkTable(table);
    const cols = TABLES[table];
    const where = [], params = [];
    for (const [k, v] of Object.entries(opts.where || {})) {
      if (k !== 'id' && !cols[k]) throw new Error(`Unknown column ${table}.${k}`);
      if (v === null) where.push(`${k} IS NULL`);
      else if (Array.isArray(v)) { where.push(`${k} IN (${v.map(() => '?').join(',') || 'NULL'})`); params.push(...v); }
      else { where.push(`${k} = ?`); params.push(v); }
    }
    let order = '';
    if (opts.order) {
      const m = /^(\w+)(\s+(asc|desc))?$/i.exec(opts.order);
      if (!m || (!['id', 'created_at', 'updated_at'].includes(m[1]) && !cols[m[1]])) throw new Error('Bad order');
      order = ` ORDER BY ${m[1]} ${m[3] || 'ASC'}`;
    }
    const limit = opts.limit ? ` LIMIT ${Number(opts.limit) | 0}` : '';
    const sql = `SELECT * FROM ${table}${where.length ? ' WHERE ' + where.join(' AND ') : ''}${order}${limit}`;
    return this.all(sql, params).map((r) => this.decode(table, r));
  }

  get(table, id) {
    this.checkTable(table);
    if (!id) return null;
    return this.decode(table, this.all(`SELECT * FROM ${table} WHERE id = ?`, [id])[0] || null);
  }

  // Insert or update. Unknown keys are ignored. Returns the saved row.
  save(table, row, { silent = false, fromSync = false } = {}) {
    this.checkTable(table);
    this.assertWritable();
    const cols = TABLES[table];
    const now = this.stamp();
    const id = row.id || newId();
    const existing = row.id ? this.all(`SELECT id, created_at FROM ${table} WHERE id = ?`, [id])[0] : null;
    const data = {
      id,
      created_at: existing ? existing.created_at : row.created_at || now,
      updated_at: row._keepUpdatedAt && row.updated_at ? row.updated_at : now,
    };
    for (const [k, t] of Object.entries(cols)) {
      if (!(k in row)) continue;
      let v = row[k];
      if (v === undefined) v = null;
      if (t === 'json' && v !== null) v = JSON.stringify(v);
      if (t === 'int' && v !== null) v = v === true ? 1 : v === false ? 0 : v === '' ? null : Number.isFinite(Number(v)) ? Math.round(Number(v)) : null;
      if (t === 'real' && v !== null) v = v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null;
      if (t === 'text' && v !== null && typeof v !== 'string') v = String(v);
      data[k] = v;
    }
    const keys = Object.keys(data);
    if (existing) {
      const upd = keys.filter((k) => k !== 'id' && k !== 'created_at');
      this.run(`UPDATE ${table} SET ${upd.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...upd.map((k) => data[k]), id]);
    } else {
      this.run(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => data[k]));
    }
    if (!fromSync) this.queueSync(table, id, data.updated_at);
    this.changed(table, id, existing ? 'update' : 'insert', silent);
    return this.get(table, id);
  }

  // Shallow merge into an existing row.
  patch(table, id, fields, opts) {
    const cur = this.get(table, id);
    if (!cur) throw new Error(`${table} ${id} not found`);
    return this.save(table, { ...cur, ...fields, id }, opts);
  }

  remove(table, id, { silent = false, fromSync = false } = {}) {
    this.checkTable(table);
    this.assertWritable();
    this.run(`DELETE FROM ${table} WHERE id = ?`, [id]);
    if (!fromSync) this.queueSync(table, id, this.stamp());
    if (table !== 'tombstones' && table !== 'notifications_sent') {
      const now = nowIso();
      this.run('INSERT OR REPLACE INTO tombstones (id, created_at, updated_at, table_name, entity_id, at) VALUES (?,?,?,?,?,?)',
        [`${table}:${id}`, now, now, table, id, now]);
    }
    this.changed(table, id, 'delete', silent);
  }

  // Remember a change for the sync server (see src/core/sync/local.js).
  queueSync(table, id, at) {
    if (!SYNCED.has(table)) return;
    this.run('INSERT OR REPLACE INTO sync_outbox (id, created_at, updated_at, table_name, entity_id, at) VALUES (?,?,?,?,?,?)', [`${table}:${id}`, at, at, table, id, at]);
  }

  // Several writes, one change notification, one save, all-or-nothing.
  batch(fn) {
    this.batchDepth++;
    const outer = this.batchDepth === 1;
    try {
      if (outer) this.run('BEGIN');
      const out = fn();
      if (outer) this.run('COMMIT');
      return out;
    } catch (e) {
      if (outer) { try { this.run('ROLLBACK'); } catch { /* ignore */ } this.batchTables.clear(); }
      throw e;
    } finally {
      this.batchDepth--;
      if (this.batchDepth === 0 && this.batchTables.size) {
        const tables = [...this.batchTables];
        this.batchTables.clear();
        this.emit('change', { tables });
        this.scheduleSave();
      }
    }
  }

  changed(table, id, op, silent) {
    this.dirty = true;
    if (this.batchDepth) { this.batchTables.add(table); return; }
    if (!silent) this.emit('change', { tables: [table], id, op });
    this.scheduleSave();
  }

  assertWritable() {
    if (this.readOnly) throw new Error('This data folder is open on another computer. Changes are not being saved here.');
  }

  // ---------- settings (shared through the data folder) ----------
  getSetting(key, fallback = null) {
    const r = this.all('SELECT value FROM settings WHERE id = ?', [key])[0];
    if (!r) return fallback;
    try { return JSON.parse(r.value); } catch { return fallback; }
  }

  setSetting(key, value, opts) {
    return this.save('settings', { id: key, value }, opts);
  }

  // ---------- persistence ----------
  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => { this.flush().catch(() => {}); }, this.saveDelay);
  }

  // Write the database now. Saves are queued so two never overlap.
  flush() {
    clearTimeout(this.saveTimer);
    this.saving = this.saving.then(async () => {
      if (!this.db || this.readOnly) return;
      const bytes = this.db.export();
      this.dirty = false;
      try {
        await this.host.write(this.file, bytes, { atomic: true });
        const st = await this.host.stat(this.file);
        this.lastMtimeMs = st.mtimeMs;
        this.saveError = null;
        this.emit('saved');
      } catch (e) {
        this.dirty = true;
        this.saveError = String(e && e.message ? e.message : e);
        this.emit('save-error', this.saveError);
        throw e;
      }
    });
    return this.saving;
  }

  // Has the file been replaced (e.g. by folder sync from the other computer) since we last read or wrote it?
  async changedOnDisk() {
    await this.saving.catch(() => {});
    const st = await this.host.stat(this.file);
    return st.exists && Math.abs(st.mtimeMs - this.lastMtimeMs) > 1;
  }

  async reloadFromDisk() {
    await this.saving.catch(() => {});
    clearTimeout(this.saveTimer);
    const bytes = await this.host.read(this.file);
    const st = await this.host.stat(this.file);
    const fresh = new this.SQL.Database(bytes);
    this.db.close();
    this.db = fresh;
    this.lastMtimeMs = st.mtimeMs;
    this.dirty = false;
    this.migrate();
    this.dirty = false;
    clearTimeout(this.saveTimer);
    this.emit('reloaded');
    this.emit('change', { tables: Object.keys(TABLES) });
  }

  exportBytes() {
    return this.db.export();
  }

  async close() {
    if (!this.db) return;
    if (this.dirty) await this.flush().catch(() => {});
    await this.saving.catch(() => {});
    this.db.close();
    this.db = null;
  }
}
