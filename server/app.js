// KBSP Sync: the meeting point for the desktop apps and the phone. Every device keeps its own
// database and swaps changed records here. See docs/superpowers/specs/2026-12-13-mobile-companion-design.md.
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { openDb } from './db.js';
import { mergeRecord } from '../src/core/sync/merge.js';

const MAX_BODY = 10 * 1024 * 1024;
const PAGE = 500;
const CLOCK_SLACK_MS = 5 * 60000;
const CODE_TTL_MS = 10 * 60000;
const TRIES_PER_MINUTE = 10;
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const safeEqual = (a, b) => { const x = Buffer.from(sha(a)), y = Buffer.from(sha(b)); return crypto.timingSafeEqual(x, y); };

class HttpError extends Error { constructor(status, body) { super(body.error || String(status)); this.status = status; this.body = body; } }

export function createSyncServer({ dbPath, adminPassword, now = Date.now, worker: workerOpts }) {
  if (!adminPassword || adminPassword.length < 8) throw new Error('Set KBSP_SYNC_PASSWORD (at least 8 characters).');
  const store = openDb(dbPath);
  const fails = new Map(); // ip -> [times]
  const iso = () => new Date(now()).toISOString();

  const clientIp = (req) => String(req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '');
  const limited = (ip) => { const t = now(); const list = (fails.get(ip) || []).filter((x) => t - x < 60000); fails.set(ip, list); return list.length >= TRIES_PER_MINUTE; };
  const failed = (ip) => { fails.get(ip).push(now()); };

  let worker = null;

  const newDevice = (name, kind = null) => {
    const token = crypto.randomBytes(32).toString('base64url');
    const id = 'dev_' + crypto.randomBytes(8).toString('hex');
    store.st.addDevice.run(id, String(name || 'Device').slice(0, 80), sha(token), iso(), iso(), kind);
    return { token, deviceId: id };
  };

  const auth = (req) => {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
    const d = m && store.st.deviceByToken.get(sha(m[1]));
    if (!d || d.revoked_at) throw new HttpError(401, { error: m ? 'revoked' : 'unauthorized' }); // an unknown token is one that was removed
    store.st.seen.run(iso(), d.id);
    return d;
  };

  // Keys are handed over with the device token and the server password (same limiter as POST /devices).
  const needPassword = (req, body) => {
    const ip = clientIp(req);
    if (limited(ip)) throw new HttpError(429, { error: 'Too many tries. Wait a minute.' });
    if (!body.password || !safeEqual(String(body.password), adminPassword)) { failed(ip); throw new HttpError(401, { error: 'Wrong password' }); }
  };
  const needWorker = () => { if (!worker) throw new HttpError(404, { error: 'This server has no services' }); return worker; };
  const safeDecode = (s) => { try { return decodeURIComponent(s); } catch { return ''; } };
  const SERVICES = ['instagram', 'esign'];

  // The worker is optional: if it can't start, plain sync keeps running without it.
  const startWorker = async (url) => {
    let w = null;
    try {
      // sql.js is loaded here too (index.js hands over a loader): a broken one only turns services off
      const SQL = workerOpts.SQL || (workerOpts.loadSql ? await workerOpts.loadSql() : null);
      if (!SQL) throw new Error('sql.js is not available');
      const { createWorker } = await import('./worker.js');
      w = await createWorker({ dir: workerOpts.dir || path.join(path.dirname(dbPath), 'worker'), SQL, endpoints: workerOpts.endpoints || {}, now });
      const creds = await w.credentials();
      const row = creds && store.st.deviceById.get(creds.deviceId);
      if (!row || row.revoked_at) {
        store.st.revokeWorkers.run(iso());
        await w.setCredentials(newDevice('KBSP Sync server', 'worker'));
      }
      worker = w;
      w.start(url).catch((e) => console.error('KBSP Sync worker:', e && e.message));
    } catch (e) {
      console.error('KBSP Sync: the services worker could not start; syncing without it:', e && e.message);
      worker = null;
      if (w) await w.stop().catch(() => {});
    }
  };

  const routes = {
    'GET /health': () => ({ ok: true, serverTime: iso() }),
    'POST /devices': (req, body) => {
      const ip = clientIp(req);
      if (limited(ip)) throw new HttpError(429, { error: 'Too many tries. Wait a minute.' });
      if (!body.password || !safeEqual(String(body.password), adminPassword)) { failed(ip); throw new HttpError(401, { error: 'Wrong password' }); }
      return newDevice(body.name);
    },
    'POST /pairing-codes': (req) => {
      const d = auth(req);
      let code = '';
      for (const b of crypto.randomBytes(8)) code += CODE_CHARS[b % CODE_CHARS.length];
      const expiresAt = new Date(now() + CODE_TTL_MS).toISOString();
      store.st.addCode.run(code, expiresAt, d.id);
      return { code, expiresAt };
    },
    'POST /pair': (req, body) => {
      const ip = clientIp(req);
      if (limited(ip)) throw new HttpError(429, { error: 'Too many tries. Wait a minute.' });
      const code = String(body.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const c = code && store.st.getCode.get(code);
      if (!c || c.used_at || c.expires_at < iso()) { failed(ip); throw new HttpError(401, { error: 'That code is wrong or has expired. Make a new one on the computer.' }); }
      store.st.useCode.run(iso(), code);
      return newDevice(body.name);
    },
    'GET /devices': (req) => { auth(req); return store.st.devices.all().map((d) => ({ deviceId: d.id, name: d.name, createdAt: d.created_at, lastSeen: d.last_seen })); },
    'POST /push': (req, body) => {
      const d = auth(req);
      const ct = Date.parse(req.headers['x-client-time'] || '');
      if (Number.isFinite(ct) && Math.abs(ct - now()) > CLOCK_SLACK_MS) throw new HttpError(409, { error: 'clock', serverTime: iso() });
      const records = Array.isArray(body.records) ? body.records : null;
      if (!records || records.some((r) => !r || typeof r.table !== 'string' || typeof r.id !== 'string' || typeof r.updated_at !== 'string')) throw new HttpError(400, { error: 'Bad records' });
      const at = iso();
      const results = store.tx(() => records.map((r) => {
        const incoming = { table: r.table, id: r.id, created_at: r.created_at || null, updated_at: r.updated_at, device: d.id, deleted: r.deleted ? 1 : 0, data: r.data && typeof r.data === 'object' ? r.data : {} };
        const cur = store.getRecord(r.table, r.id);
        if (cur) delete cur.seq;
        const m = mergeRecord(cur, incoming);
        if (m.accepted) store.putRecord(m.record, store.nextSeq());
        if (m.loser) store.addHistory(m.loser, at);
        return { table: r.table, id: r.id, accepted: m.accepted };
      }));
      if (worker && records.some((r) => r.table === 'service_requests')) worker.wake();
      return { results };
    },
    'GET /pull': (req, body, url) => {
      auth(req);
      const since = Math.max(0, Number(url.searchParams.get('since')) || 0);
      const limit = Math.min(PAGE, Math.max(1, Number(url.searchParams.get('limit')) || PAGE));
      const records = store.pull(since, limit + 1);
      const more = records.length > limit;
      const page = records.slice(0, limit);
      return { records: page, next: page.length ? page[page.length - 1].seq : since, more };
    },
  };

  const server = http.createServer(async (req, res) => {
    const send = (status, obj) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(obj)); };
    try {
      const url = new URL(req.url, 'http://x');
      let route = routes[`${req.method} ${url.pathname}`];
      let arg = null;
      const del = /^\/devices\/([\w-]+)$/.exec(url.pathname);
      if (!route && req.method === 'DELETE' && del) {
        route = (r) => {
          auth(r);
          const target = store.st.deviceById.get(del[1]);
          if (target && target.kind === 'worker') throw new HttpError(403, { error: 'The server\'s own device can\'t be removed.' });
          store.st.revoke.run(iso(), del[1]); return { ok: true }; };
        arg = del[1];
      }
      const svc = /^\/services\/([\w-]+)$/.exec(url.pathname);
      if (!route && svc && (req.method === 'PUT' || req.method === 'DELETE')) {
        route = (r, b) => {
          auth(r);
          needPassword(r, b);
          const w = needWorker();
          if (!SERVICES.includes(svc[1])) throw new HttpError(404, { error: 'Not found' });
          if (r.method === 'DELETE') return w.removeService(svc[1]).then(() => ({ ok: true }));
          return w.setService(svc[1], { secrets: b.secrets, settings: b.settings }).then(() => ({ ok: true }), (e) => {
            if (e && e.validation) throw new HttpError(400, { error: e.message });
            console.error('KBSP Sync: saving a service failed:', e && e.code || e && e.name);
            throw new HttpError(500, { error: 'Server error' });
          });
        };
      }
      const file = /^\/files\/contracts\/([^/]+)$/.exec(url.pathname);
      if (!route && file && req.method === 'GET') {
        route = (r) => {
          auth(r);
          const copy = worker && worker.sentCopy(safeDecode(file[1]));
          if (!copy) throw new HttpError(404, { error: 'Not found' });
          return { raw: copy };
        };
      }
      if (!route) throw new HttpError(404, { error: 'Not found' });
      let body = {};
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        const chunks = [];
        let size = 0;
        for await (const c of req) { size += c.length; if (size > MAX_BODY) throw new HttpError(413, { error: 'Too big' }); chunks.push(c); }
        try { body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}; } catch { throw new HttpError(400, { error: 'Bad JSON' }); }
      }
      const out = await route(req, body, url, arg);
      if (out && out.raw) {
        res.writeHead(200, { 'content-type': 'application/pdf', 'x-file-name': encodeURIComponent(out.raw.fileName), 'cache-control': 'no-store' });
        res.end(out.raw.bytes);
      } else send(200, out);
    } catch (e) {
      if (e instanceof HttpError) send(e.status, e.body);
      else { console.error(e); send(500, { error: 'Server error' }); }
    }
  });

  return {
    get worker() { return worker; },
    listen: async (port = 8787, host) => {
      const url = await new Promise((resolve) => server.listen(port, host, () => resolve(`http://127.0.0.1:${server.address().port}`)));
      if (workerOpts) await startWorker(url);
      return url;
    },
    close: async () => {
      if (worker) await worker.stop().catch((e) => console.error('KBSP Sync worker stop:', e && e.message));
      await new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => { store.close(); resolve(); }); });
    },
  };
}
