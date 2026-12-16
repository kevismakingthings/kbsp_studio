// Talks to KBSP Sync (server/): sends this device's changes and brings in everyone else's.
// The server address is kept in this computer's config.json ("sync": { url, deviceName }), the
// device's token in the keychain ("sync-token"). Nothing here can stop the app from saving: when
// the server is unreachable, changes wait in the outbox.
import { Emitter, nowIso } from '../util.js';
import { resetForJoin, pendingChanges, markPushed, applyRemote, localState, setLocalState } from './local.js';

const TOKEN = 'sync-token';
const PAGE = 500;

export class SyncError extends Error {
  constructor(message, { status, kind } = {}) { super(message); this.status = status; this.kind = kind; }
}

export class SyncClient extends Emitter {
  constructor(ctx, { pushDelayMs = 2000, pullEveryMs = 30000 } = {}) {
    super();
    this.ctx = ctx;
    this.pushDelayMs = pushDelayMs;
    this.pullEveryMs = pullEveryMs;
    this.running = null;
    this.again = false;
    this.timers = [];
    this.off = null;
    this.started = false;
    this.paused = false;
    const st = localState(ctx.store);
    ctx.store.clockOffsetMs = st.clockOffsetMs || 0;
    this.status = SyncClient.configured(ctx)
      ? { state: st.status === 'disconnected' ? 'disconnected' : 'ok', lastSyncAt: st.lastSyncAt || null, error: st.status === 'disconnected' ? st.error : null }
      : { state: 'off', lastSyncAt: null, error: null };
  }

  static configured(ctx) {
    return !!(ctx.config && ctx.config.sync && ctx.config.sync.url);
  }

  get url() { return this.ctx.config && this.ctx.config.sync ? this.ctx.config.sync.url : null; }

  setStatus(patch, { persist = true } = {}) {
    this.status = { ...this.status, ...patch };
    if (persist && this.status.state !== 'syncing') {
      const keep = { status: this.status.state, error: this.status.error, lastSyncAt: this.status.lastSyncAt };
      try {
        const cur = localState(this.ctx.store);
        if (cur.status !== keep.status || (cur.error ?? null) !== (keep.error ?? null) || (cur.lastSyncAt ?? null) !== (keep.lastSyncAt ?? null)) {
          setLocalState(this.ctx.store, keep);
        }
      } catch { /* read-only data folder: status is still shown */ }
    }
    this.emit('status', this.status);
  }

  async request(method, path, { json, token, url = this.url, retried = false, binary = false } = {}) {
    const { host, store } = this.ctx;
    const headers = { 'X-Client-Time': store.stamp() };
    const t = token === undefined ? await host.secretGet(TOKEN) : token;
    if (t) headers.Authorization = `Bearer ${t}`;
    const res = await host.http({ method, url: url.replace(/\/+$/, '') + path, headers, json, binary, timeoutMs: binary ? 120000 : 30000 });
    if (binary && res.ok) return res;
    const body = (binary ? parseJson(res.bytes) : res.json()) || {};
    if (res.status === 409 && body.serverTime && !retried) {
      // our clock is off: correct it, and have the caller rebuild what it was sending
      this.learnClock(Date.parse(body.serverTime) - Date.parse(headers['X-Client-Time']) + (store.clockOffsetMs || 0));
      throw new SyncError('clock corrected', { status: 409, kind: 'clock' });
    }
    if (res.status === 401 && t && body.error === 'revoked') throw new SyncError('This device was removed from sync. Connect it again in Settings → Sync.', { status: 401, kind: 'revoked' });
    if (!res.ok) throw new SyncError(body.error || `Sync server error ${res.status}`, { status: res.status });
    return body;
  }

  // The server says our clock is off: remember the correction, and re-stamp changes still waiting
  // to be sent so they don't win by being "in the future".
  learnClock(offsetMs) {
    const { store } = this.ctx;
    store.clockOffsetMs = Math.round(offsetMs);
    setLocalState(store, { clockOffsetMs: store.clockOffsetMs });
    const now = store.stamp();
    for (const o of store.all('SELECT id, table_name, entity_id, at FROM sync_outbox WHERE at > ?', [now])) {
      store.run(`UPDATE ${o.table_name} SET updated_at = ? WHERE id = ?`, [now, o.entity_id]);
      store.run('UPDATE sync_outbox SET at = ? WHERE id = ?', [now, o.id]);
    }
    store.scheduleSave();
  }

  async saveConnection(url, deviceName, { token, deviceId }) {
    const { host, store } = this.ctx;
    await host.secretSet(TOKEN, token);
    const cfg = await host.configGet();
    const next = { ...cfg, sync: { url, deviceName } };
    await host.configSet(next);
    this.ctx.config.sync = next.sync;
    setLocalState(store, { deviceId, cursor: 0, status: 'ok', error: null });
    this.status = { state: 'ok', lastSyncAt: null, error: null };
  }

  // The first computer: the server's admin password.
  async connect({ url, password, deviceName }) {
    url = cleanUrl(url);
    const r = await this.request('POST', '/devices', { url, token: null, json: { password, name: deviceName } });
    await this.saveConnection(url, deviceName, r);
    return this.syncOnce();
  }

  // Any other device: a pairing code from a connected one.
  async pair({ url, code, deviceName }) {
    url = cleanUrl(url);
    const r = await this.request('POST', '/pair', { url, token: null, json: { code, name: deviceName } });
    // Only the first time: a device paired again (after being removed) keeps the changes it still has to send.
    if (!localState(this.ctx.store).joined) resetForJoin(this.ctx.store);
    setLocalState(this.ctx.store, { joined: true });
    await this.saveConnection(url, deviceName, r);
    return this.syncOnce();
  }

  async disconnect() {
    const { host } = this.ctx;
    this.stop();
    await host.secretDelete(TOKEN);
    const cfg = await host.configGet();
    delete cfg.sync;
    await host.configSet(cfg);
    delete this.ctx.config.sync;
    setLocalState(this.ctx.store, { cursor: 0, status: 'off', error: null });
    this.status = { state: 'off', lastSyncAt: null, error: null };
    this.emit('status', this.status);
  }

  newPairingCode() { return this.request('POST', '/pairing-codes'); }
  devices() { return this.request('GET', '/devices'); }
  revoke(deviceId) { return this.request('DELETE', `/devices/${encodeURIComponent(deviceId)}`); }

  // Server services: hand this computer's keys for a service to the server's worker, or take them
  // back. Both need the server password, which is passed through and never kept.
  setServerService(name, { password, secrets, settings }) {
    return this.request('PUT', `/services/${encodeURIComponent(name)}`, { json: { password, secrets, settings } });
  }
  removeServerService(name, password) {
    return this.request('DELETE', `/services/${encodeURIComponent(name)}`, { json: { password } });
  }

  // A file the server keeps for the computers (e.g. a contract the worker sent). null when it has none.
  async fetchFile(path) {
    let res;
    try {
      res = await this.request('GET', path, { binary: true });
    } catch (e) {
      if (e.status === 404) return null;
      throw e;
    }
    const raw = Object.entries(res.headers || {}).find(([k]) => k.toLowerCase() === 'x-file-name');
    let fileName = null;
    try { fileName = raw ? decodeURIComponent(raw[1]) : null; } catch { fileName = null; }
    return { bytes: res.bytes, fileName };
  }

  // One round: send what's waiting, then bring in what's new. Never throws.
  syncOnce() {
    if (this.running) { this.again = true; return this.running; }
    this.running = this.round().finally(() => {
      this.running = null;
      if (this.again) { this.again = false; this.schedulePush(); }
    });
    return this.running;
  }

  async round() {
    if (!SyncClient.configured(this.ctx) || this.status.state === 'disconnected') return { pushed: 0, pulled: 0 };
    const { store } = this.ctx;
    let pushed = 0, pulled = 0;
    const prevState = this.status.state;
    const prevLastSyncAt = this.status.lastSyncAt;
    this.setStatus({ state: 'syncing' }, { persist: false });
    try {
      let clockFixed = false;
      for (;;) {
        const batch = pendingChanges(store, { limit: PAGE });
        if (!batch.length) break;
        try {
          await this.request('POST', '/push', { json: { records: batch }, retried: clockFixed });
        } catch (e) {
          if (e.kind === 'clock' && !clockFixed) { clockFixed = true; continue; } // re-stamped: send again
          throw e;
        }
        markPushed(store, batch);
        pushed += batch.length;
        if (batch.length < PAGE) break;
      }
      for (;;) {
        const since = localState(store).cursor || 0;
        const page = await this.request('GET', `/pull?since=${since}&limit=${PAGE}`);
        this.applying = true;
        let res;
        try { res = applyRemote(store, page.records || []); } finally { this.applying = false; }
        pulled += res.applied;
        if (page.next !== since) setLocalState(store, { cursor: page.next });
        if (!page.more) break;
      }
      const changed = pushed > 0 || pulled > 0 || prevState !== 'ok' || !prevLastSyncAt;
      this.setStatus({ state: 'ok', lastSyncAt: nowIso(), error: null }, { persist: changed });
    } catch (e) {
      if (e.kind === 'revoked') { this.stop(); this.setStatus({ state: 'disconnected', error: e.message }); }
      else this.setStatus({ state: 'offline', error: e.message });
    }
    this.emit('synced', { pushed, pulled });
    return { pushed, pulled };
  }

  schedulePush() {
    if (this.paused) return;
    clearTimeout(this.pushTimer);
    this.pushTimer = setTimeout(() => this.syncOnce(), this.pushDelayMs);
    this.pushTimer.unref?.(); // node: don't keep the process alive
  }

  startPolling() {
    if (this.timers.length) return;
    const t = setInterval(() => this.syncOnce(), this.pullEveryMs);
    t.unref?.();
    this.timers.push(t);
  }

  start() {
    if (this.off || !SyncClient.configured(this.ctx)) return;
    this.started = true;
    this.paused = false;
    this.off = this.ctx.store.on('change', (e) => {
      if (this.applying || this.paused) return; // changes that just came from the server, or backgrounded
      if (e && e.tables && e.tables.every((t) => t === 'sync_local' || t === 'notifications_sent')) return;
      if (this.running) this.again = true; else this.schedulePush();
    });
    this.startPolling();
    this.syncOnce();
  }

  pause() {
    if (!this.started || this.paused) return;
    this.paused = true;
    clearTimeout(this.pushTimer);
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  resume() {
    if (!this.started || !this.paused) return;
    this.paused = false;
    this.startPolling();
    this.syncOnce();
  }

  stop() {
    this.started = false;
    this.paused = false;
    if (this.off) { this.off(); this.off = null; }
    clearTimeout(this.pushTimer);
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }
}

function parseJson(bytes) {
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
}

function cleanUrl(url) {
  let u = String(url || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return u;
}
