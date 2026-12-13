// The sync server's worker: a headless copy of the app core inside the KBSP Sync container. It is
// one more sync device with its own database in `dir`; it sends the Instagram replies and contracts
// the phone queues (service_requests) with keys a computer handed over, and checks for new DMs
// while Instagram is on. A request is never sent twice: it is marked "sending" and that is synced
// before the service is called; one still "sending" when the worker starts becomes "unknown".
// Keys stay in dir/secrets.json: only their fingerprints are written to synced data.
import fs from 'node:fs';
import path from 'node:path';
import { workerHost } from './worker-host.js';
import { Store } from '../src/core/store.js';
import { SyncClient } from '../src/core/sync/client.js';
import { localState, setLocalState } from '../src/core/sync/local.js';
import { SERVER_SERVICES, SERVICE_LABELS, fingerprint } from '../src/core/services.js';
import { sendInstagramMessage, syncInstagramMessages } from '../src/core/integrations/igmessages.js';
import { sendForSignature, ESIGN_PROVIDERS } from '../src/core/integrations/esign.js';
import { afterSend } from '../src/core/integrations/context.js';

const TICK_MS = 30000;
const WAKE_MS = 200;
const DM_EVERY_MS = 2 * 60000;
const HANDLED_MAX = 500;
const IG_TOKEN = 'instagram_token';
const SERVICE_OF = { ig_reply: 'instagram', esign_send: 'esign' };
const SECRET_NAMES = { instagram: [IG_TOKEN], esign: ESIGN_PROVIDERS.map((p) => p.secretKey) };
const COPIES = 'files/contracts';
const SERVICES_FILE = 'services.json';

const turnOn = (name) => `Turn on ${SERVICE_LABELS[name]} in Settings → Sync on the computer.`;
const mayHaveSent = (label) => `May have been sent: check ${label} before trying again.`;
const invalid = (m) => Object.assign(new Error(m), { validation: true });
const message = (e) => String((e && e.message) || e || '').trim() || 'Something went wrong.';
const safeId = (id) => typeof id === 'string' && /^[\w-]+$/.test(id);
const providerLabel = (id) => (ESIGN_PROVIDERS.find((p) => p.id === id) || ESIGN_PROVIDERS[0]).label;
const oldest = (a, b) => (a.created_at || '').localeCompare(b.created_at || '') || (a.updated_at || '').localeCompare(b.updated_at || '') || a.id.localeCompare(b.id);
// A real IANA zone name, as Intl knows it (else null).
const validZone = (z) => {
  if (typeof z !== 'string' || !z.trim() || z.length > 64) return null;
  try { return new Intl.DateTimeFormat('en', { timeZone: z.trim() }).resolvedOptions().timeZone; } catch { return null; }
};
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));

export async function createWorker({ dir, SQL, endpoints = {}, now = Date.now }) {
  const host = workerHost(dir);
  const root = fs.realpathSync(path.resolve(dir));
  // a bare database: everything in it comes from the server (no starter data)
  const store = await new Store(host, SQL, { file: 'worker.db' }).open();
  if (!localState(store).joined) setLocalState(store, { joined: true });
  const iso = () => new Date(now()).toISOString();

  let services = readServices();
  applyZone();
  let client = null, timer = null, wakeTimer = null, running = null, queued = null;
  let first = false, stopped = false, lastDmAt = -Infinity, copyError = null;

  const ctx = { host, store, config: { endpoints, sync: { url: null } }, pinned: { esign: null }, keepSentCopy };
  pin();

  function readServices() {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(root, SERVICES_FILE), 'utf8'));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch { return {}; }
  }
  async function saveServices() {
    await host.writeText(SERVICES_FILE, JSON.stringify(services, null, 2));
    pin();
  }
  // The container runs in UTC: dates (the contract's stamped date, Documenso's date format, the
  // job's dates) use the time zone the computer handed over with a switch, the latest one.
  function applyZone() {
    const latest = SERVER_SERVICES.map((n) => services[n])
      .filter((s) => s && s.on && validZone(s.timeZone))
      .sort((a, b) => String(b.zoneAt || '').localeCompare(String(a.zoneAt || '')))[0];
    if (latest) process.env.TZ = validZone(latest.timeZone);
  }
  // The e-sign provider and address handed over with the key, never the synced settings.
  function pin() {
    const e = services.esign;
    ctx.pinned.esign = e && e.on ? { provider: e.provider, baseUrl: e.baseUrl } : null;
  }

  // checkedAt / lastError per service, kept in this device's own sync state
  const runState = () => localState(store).serviceState || {};
  const setRunState = (name, patch) => {
    const all = runState();
    setLocalState(store, { serviceState: { ...all, [name]: { ...(all[name] || {}), ...patch } } });
  };

  // ---------- the sent contract copy ----------
  // Never throws: the envelope exists by now, so the contract must still be patched. Returns
  // true when the copy was kept (only then is the contract flagged as waiting on the server).
  async function keepSentCopy(contractId, fileName, bytes) {
    try {
      if (!safeId(contractId)) throw new Error('unexpected contract id');
      await host.write(`${COPIES}/${contractId}.pdf`, bytes);
      await host.writeText(`${COPIES}/${contractId}.json`, JSON.stringify({ fileName }));
      return true;
    } catch (e) {
      copyError = `Couldn't keep the sent contract on the server: ${message(e)}`;
      setRunState('esign', { lastError: copyError });
      return false;
    }
  }

  function sentCopy(contractId) {
    if (!safeId(contractId)) return null;
    try {
      const at = (ext) => path.join(root, 'files', 'contracts', `${contractId}.${ext}`);
      const meta = JSON.parse(fs.readFileSync(at('json'), 'utf8'));
      return { bytes: fs.readFileSync(at('pdf')), fileName: String(meta.fileName || 'CONTRACT.pdf') };
    } catch { return null; }
  }

  // A computer fetched it and cleared the flag (or the contract is gone): let the copy go.
  async function dropFetchedCopies() {
    for (const f of await host.list(COPIES)) {
      const m = /^([\w-]+)\.(pdf|json)$/.exec(f.name);
      if (!m) continue;
      const c = store.get('contracts', m[1]);
      if (!c || !c.sent_copy_on_server) await host.remove(`${COPIES}/${f.name}`);
    }
  }

  // ---------- requests ----------
  const sync = () => (client ? client.syncOnce() : Promise.resolve());
  const inOutbox = (id) => store.all('SELECT 1 AS x FROM sync_outbox WHERE id = ?', [`service_requests:${id}`]).length > 0;
  const handled = () => localState(store).handled || [];
  const markHandled = (id) => setLocalState(store, { handled: [...handled().filter((x) => x !== id), id].slice(-HANDLED_MAX) });

  // Stamped after the request's own updated_at, so a phone whose clock runs ahead can't win it back.
  function patchRequest(id, fields) {
    const cur = store.get('service_requests', id);
    const stamp = store.stamp();
    const t = Date.parse(cur.updated_at);
    const after = Number.isFinite(t) ? new Date(t + 1).toISOString() : stamp;
    return store.patch('service_requests', id, { ...fields, updated_at: after > stamp ? after : stamp, _keepUpdatedAt: true });
  }
  const finish = (id, status, fields = {}) => patchRequest(id, { status, done_at: store.stamp(), ...fields });

  // Where to look to see whether a send went out.
  function serviceLabel(r) {
    if (r.kind !== 'esign_send') return 'Instagram';
    const id = r.payload && typeof r.payload.contract_id === 'string' ? r.payload.contract_id : null;
    const c = id ? store.get('contracts', id) : null;
    return providerLabel((services.esign && services.esign.provider) || (c && c.esign_provider));
  }

  // Sends cut off by a restart: they may have gone out, so they are never sent again.
  function markInterrupted() {
    for (const r of store.list('service_requests', { where: { status: 'sending' } })) {
      try {
        finish(r.id, 'unknown', { error: mayHaveSent(serviceLabel(r)) });
        markHandled(r.id);
      } catch (e) {
        console.error('KBSP Sync worker: request', r.id, message(e));
      }
    }
  }

  async function send(req) {
    const p = req.payload || {};
    if (req.kind === 'ig_reply') {
      await checkDms(); // fresh data for the 24-hour check; its errors don't stop the send
      const r = await sendInstagramMessage(ctx, p.thread_id, p.text);
      return { messageId: r.messageId };
    }
    const contract = store.get('contracts', p.contract_id);
    if (!contract) throw new Error("This contract isn't on the server. Try again once the phone has synced.");
    // never a second send: only a draft goes out (a send that went through marks it sent; one
    // that may have, "unknown", leaves it a draft, and the request is never sent again on its own)
    if (contract.status !== 'draft') throw new Error('This contract was already sent.');
    copyError = null;
    const r = await sendForSignature(ctx, p.contract_id, { email: p.email, sendEmail: p.send_email });
    try { setRunState('esign', { lastError: copyError }); } catch (e) { throw afterSend(e); }
    return { link: r.link || null, ownerLink: r.ownerLink || null };
  }

  // -> false when the server couldn't be reached (the tick ends there)
  async function processOne(req) {
    const name = SERVICE_OF[req.kind];
    if (!name || !(services[name] && services[name].on)) {
      finish(req.id, 'failed', { error: name ? turnOn(name) : `The server can't handle "${req.kind}" requests.` });
      markHandled(req.id);
      return true;
    }
    patchRequest(req.id, { status: 'sending', error: null });
    await sync();
    const cur = store.get('service_requests', req.id);
    if (inOutbox(req.id)) {
      if (cur) patchRequest(req.id, { status: 'queued' });
      return false;
    }
    if (!cur || cur.status !== 'sending') return true; // changed elsewhere meanwhile: leave it
    markHandled(req.id);
    await store.flush().catch((e) => console.error('KBSP Sync worker: saving the database:', message(e)));
    let result;
    try {
      result = await send(cur);
    } catch (e) {
      if (e && e.reconnect) setRunState(name, { lastError: message(e) });
      // no answer from the service (it may have acted on the request), or an error after it took
      // it: never "not sent"
      if (e && (e.noResponse || e.afterSend)) finish(req.id, 'unknown', { error: mayHaveSent(serviceLabel(cur)) });
      else finish(req.id, 'failed', { error: message(e) });
      return true;
    }
    // it went out: a failure to record that is never "not sent" (left "sending", a restart makes
    // it "may have been sent"; it's on the handled list, so it isn't sent again meanwhile)
    try {
      finish(req.id, 'sent', { result, error: null });
    } catch (e) {
      console.error('KBSP Sync worker: request', req.id, 'went out but could not be marked sent:', message(e));
      try { finish(req.id, 'unknown', { error: mayHaveSent(serviceLabel(cur)) }); } catch { /* restart handles it */ }
    }
    return true;
  }

  // ---------- DM checks ----------
  async function checkDms() {
    lastDmAt = now();
    try {
      await syncInstagramMessages(ctx, { notify: false });
      setRunState('instagram', { checkedAt: iso(), lastError: null });
    } catch (e) {
      setRunState('instagram', { lastError: message(e) });
    }
  }
  const dmsDue = () => !!(services.instagram && services.instagram.on) && now() - lastDmAt >= DM_EVERY_MS;

  // ---------- server.services ----------
  async function publish() {
    const st = runState();
    const out = {};
    for (const name of SERVER_SERVICES) {
      const s = services[name];
      if (!s || !s.on) { out[name] = { on: false }; continue; }
      const secrets = {};
      for (const k of SECRET_NAMES[name]) { const v = await host.secretGet(k); if (v != null) secrets[k] = v; }
      const run = st[name] || {};
      out[name] = {
        on: true, since: s.since || null,
        ...(name === 'esign' ? { provider: s.provider, baseUrl: s.baseUrl } : { checkedAt: run.checkedAt || null }),
        lastError: run.lastError || null,
        fingerprint: await fingerprint(secrets),
      };
    }
    if (stable(out) !== stable(store.getSetting('server.services', null))) store.setSetting('server.services', out);
  }

  // ---------- the tick ----------
  async function runTick() {
    await sync();
    if (first) { first = false; markInterrupted(); }
    const tried = new Set();
    for (;;) {
      const skip = new Set(handled());
      const next = store.list('service_requests', { where: { status: 'queued' } })
        .filter((r) => !skip.has(r.id) && !tried.has(r.id)).sort(oldest)[0];
      if (!next) break;
      tried.add(next.id);
      if (!(await processOne(next))) return; // offline: back to queued, try again next tick
    }
    if (dmsDue()) await checkDms();
    await dropFetchedCopies().catch((e) => console.error('KBSP Sync worker: sent copies:', message(e)));
    await publish().catch((e) => console.error('KBSP Sync worker: server.services:', message(e)));
    await sync(); // results go out even if the steps above failed
  }

  // Ticks never overlap: a tick asked for while one runs follows it (once).
  function tick() {
    if (stopped) return Promise.resolve();
    if (queued) return queued;
    if (running) {
      queued = running.then(() => { queued = null; return tick(); });
      return queued;
    }
    running = runTick()
      .catch((e) => console.error('KBSP Sync worker:', message(e)))
      .finally(() => { running = null; });
    return running;
  }

  function wake() {
    if (!timer || wakeTimer) return;
    wakeTimer = setTimeout(() => { wakeTimer = null; tick(); }, WAKE_MS);
    wakeTimer.unref?.();
  }

  return {
    ctx,
    sentCopy,
    tick,
    wake,

    async credentials() {
      const token = await host.secretGet('sync-token');
      const { deviceId } = localState(store);
      return token && deviceId ? { token, deviceId } : null;
    },

    async setCredentials({ token, deviceId } = {}) {
      if (!token || !deviceId) throw new Error('The worker needs a device token and id.');
      await host.secretSet('sync-token', token);
      const fresh = localState(store).deviceId !== deviceId;
      setLocalState(store, { joined: true, deviceId, status: 'ok', error: null, ...(fresh ? { cursor: 0 } : {}) });
      if (client) client.status = { ...client.status, state: 'ok', error: null };
      await store.flush();
    },

    start(syncUrl) {
      if (timer) return running || Promise.resolve();
      ctx.config.sync = { url: syncUrl };
      client = new SyncClient(ctx);
      stopped = false;
      first = true;
      timer = setInterval(() => { tick(); }, TICK_MS);
      timer.unref?.();
      return tick();
    },

    async stop() {
      clearInterval(timer); timer = null;
      clearTimeout(wakeTimer); wakeTimer = null;
      stopped = true;
      await (queued || running || Promise.resolve());
      if (client) client.stop();
      await store.flush().catch((e) => console.error('KBSP Sync worker: saving the database:', message(e)));
    },

    async setService(name, { secrets, settings } = {}) {
      if (!SERVER_SERVICES.includes(name)) throw invalid('Unknown service: ' + name);
      const given = secrets && typeof secrets === 'object' ? secrets : {};
      let key, entry;
      if (name === 'instagram') {
        key = IG_TOKEN;
        entry = {};
      } else {
        const p = ESIGN_PROVIDERS.find((x) => x.id === (settings && settings.provider));
        if (!p) throw invalid('Choose Documenso or DocuSeal for e-signing.');
        const baseUrl = String((settings && settings.baseUrl) || '').trim().replace(/\/+$/, '');
        if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) throw invalid(`The ${p.label} server address is missing.`);
        key = p.secretKey;
        entry = { provider: p.id, baseUrl };
      }
      const value = given[key];
      if (typeof value !== 'string' || !value.trim() || Object.keys(given).some((k) => k !== key)) {
        throw invalid(`${SERVICE_LABELS[name]} needs exactly one key: ${key}.`);
      }
      for (const k of SECRET_NAMES[name]) if (k !== key) await host.secretDelete(k);
      await host.secretSet(key, value);
      const was = services[name];
      const timeZone = validZone(settings && settings.timeZone);
      if (timeZone) Object.assign(entry, { timeZone, zoneAt: iso() });
      services = { ...services, [name]: { on: true, since: was && was.on && was.since ? was.since : iso(), ...entry } };
      await saveServices();
      applyZone();
      wake();
    },

    async removeService(name) {
      if (!SERVER_SERVICES.includes(name)) throw new Error('Unknown service: ' + name);
      for (const k of SECRET_NAMES[name]) await host.secretDelete(k);
      services = { ...services, [name]: { on: false } };
      await saveServices();
      setRunState(name, { lastError: null, checkedAt: null });
      wake();
    },
  };
}
