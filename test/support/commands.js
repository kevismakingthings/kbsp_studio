// Node implementation of the native commands (mirrors src-tauri/src/lib.rs), used by unit tests
// and by the browser test bridge. Dialog answers and notifications are scripted by tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';

// same lists as src-tauri/src/photos.rs
const KINDS = {
  raw: 'cr2 cr3 crw nef nrw arw srf sr2 raf orf rw2 rwl pef dng srw 3fr iiq x3f erf mef mos kdc dcr gpr',
  jpeg: 'jpg jpeg', heif: 'heic heif hif', video: 'mp4 mov mts m2ts avi mxf insv lrv', image: 'tif tiff png psd webp avif', sidecar: 'xmp wav',
};
export const mediaKind = (name) => {
  const ext = (/\.([^.]+)$/.exec(name) || [])[1];
  if (!ext) return null;
  const e = ext.toLowerCase();
  return Object.keys(KINDS).find((k) => KINDS[k].split(' ').includes(e)) || null;
};
const skipName = (n) => n.startsWith('.') || n.startsWith('~') || n.includes('.sync-conflict-') || n.endsWith('.kbsp-part') || ['System Volume Information', '$RECYCLE.BIN', 'LOST.DIR'].includes(n);

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export function createCommands({ configDir, hostname = os.hostname(), pid = process.pid, secretsFile, followUrls = null, volumeDirs = null, defaultDataDir = null } = {}) {
  let dataDir = null;
  const oauth = new Map();
  const dialogQueue = [];
  const notifications = [];
  const update = { available: null, installed: null, relaunched: 0, checks: 0, bundleType: 'appimage', failInstall: null };
  const opened = [];
  const secretsPath = secretsFile || path.join(configDir, 'secrets.json');
  fs.mkdirSync(configDir, { recursive: true });

  const inside = (rel) => {
    if (!dataDir) throw new Error('No data folder chosen yet');
    const parts = String(rel).replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
    if (String(rel).startsWith('/') || parts.some((p) => p === '..')) throw new Error('Path is outside the data folder: ' + rel);
    return path.join(dataDir, ...parts);
  };
  const atomic = (p, buf) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = path.join(path.dirname(p), `.${path.basename(p)}.tmp-${process.pid}-${Date.now()}`);
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, p);
  };
  // ---- photo library (mirrors photos.rs) ----
  const photo = { volumeDirs: volumeDirs || [], ejected: [], imports: new Map(), freeBytes: null, copyDelayMs: 0, picked: [] };
  const cfg = () => { try { return JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')); } catch { return {}; } };
  const cleanAbs = (p) => {
    if (!path.isAbsolute(String(p))) throw new Error('Expected a full path: ' + p);
    if (String(p).split(/[\\/]/).includes('..')) throw new Error("Path with '..' refused: " + p);
    return path.normalize(p);
  };
  const real = (p) => { let q = p; const rest = []; while (!fs.existsSync(q) && path.dirname(q) !== q) { rest.unshift(path.basename(q)); q = path.dirname(q); } return path.join(fs.realpathSync(q), ...rest); };
  const roots = () => ['root', 'backup', 'personal'].map((k) => cfg().photos && cfg().photos[k]).filter((r) => r && path.isAbsolute(r) && r.split('/').filter(Boolean).length >= 2).map(real);
  const within = (p, list) => list.some((r) => real(p) === r || real(p).startsWith(r + path.sep));
  const writable = (p) => {
    const q = cleanAbs(p);
    if (!roots().length) throw new Error('Choose your photo library folder in Settings first.');
    if (!within(q, roots())) throw new Error('KBSP Studio only writes inside your photo library: ' + p);
    return q;
  };
  const readable = (p) => {
    const q = cleanAbs(p);
    if (!within(q, [...roots(), ...photo.volumeDirs.map(real), ...photo.picked.map(real)])) throw new Error('Not in your photo library or on a memory card: ' + p);
    return q;
  };
  const scanDir = (root) => {
    const out = [];
    const walk = (dir, depth) => {
      let names = [];
      try { names = fs.readdirSync(dir).sort(); } catch { return; }
      for (const name of names) {
        if (skipName(name)) continue;
        const p = path.join(dir, name);
        const st = fs.statSync(p);
        if (st.isDirectory()) { if (depth < 8) walk(p, depth + 1); continue; }
        const kind = mediaKind(name);
        if (kind) out.push({ path: p, rel: path.relative(root, p).split(path.sep).join('/'), name, size: st.size, mtimeMs: st.mtimeMs, kind });
      }
    };
    walk(root, 0);
    return out.sort((a, b) => (a.rel < b.rel ? -1 : 1));
  };
  const freeName = (p) => {
    const ext = path.extname(p), stem = p.slice(0, p.length - ext.length);
    for (let i = 2; ; i++) if (!fs.existsSync(`${stem}-${i}${ext}`)) return `${stem}-${i}${ext}`;
  };
  const copyOne = async (src, dest, job) => {
    const st = fs.statSync(src);
    if (fs.existsSync(dest)) {
      if (fs.statSync(dest).size === st.size) { job.p.doneBytes += st.size; return { path: dest, status: 'skipped' }; }
      dest = freeName(dest);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = path.join(path.dirname(dest), `.${path.basename(dest)}.kbsp-part`);
    const buf = fs.readFileSync(src);
    if (photo.copyDelayMs) await new Promise((r) => setTimeout(r, photo.copyDelayMs));
    if (job.cancel) { return null; }
    fs.writeFileSync(tmp, buf);
    fs.utimesSync(tmp, st.atime, st.mtime);
    fs.renameSync(tmp, dest);
    job.p.doneBytes += st.size;
    const same = crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex') === crypto.createHash('sha1').update(buf).digest('hex');
    if (!same) { fs.rmSync(dest); return { path: dest, status: 'error', error: "The copy didn't match the original" }; }
    return { path: dest, status: 'copied' };
  };
  const secrets = () => { try { return JSON.parse(fs.readFileSync(secretsPath, 'utf8')); } catch { return {}; } };

  const cmds = {
    app_info: () => ({
      hostname, pid, os: process.platform, arch: process.arch, version: PKG_VERSION, configDir, bundleType: update.bundleType,
      homeDir: os.homedir(), defaultDataDir: defaultDataDir || path.join(os.homedir(), 'KBSP Studio'),
    }),
    config_get: () => { try { return JSON.parse(fs.readFileSync(path.join(configDir, 'config.json'), 'utf8')); } catch { return {}; } },
    config_set: ({ value }) => atomic(path.join(configDir, 'config.json'), JSON.stringify(value, null, 2)),
    data_dir_set: ({ path: p }) => {
      if (!path.isAbsolute(p)) throw new Error('The data folder must be an absolute path');
      fs.mkdirSync(p, { recursive: true });
      dataDir = fs.realpathSync(p);
      return dataDir;
    },
    fs_read: ({ rel }) => fs.readFileSync(inside(rel)).toString('base64'),
    fs_read_text: ({ rel }) => fs.readFileSync(inside(rel), 'utf8'),
    fs_write: ({ rel, data, atomic: a = true }) => {
      const p = inside(rel);
      const buf = Buffer.from(data, 'base64');
      if (a) atomic(p, buf); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); }
    },
    fs_stat: ({ rel }) => {
      try { const s = fs.statSync(inside(rel)); return { exists: true, isDir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs }; }
      catch { return { exists: false, isDir: false, size: 0, mtimeMs: 0 }; }
    },
    fs_list: ({ rel }) => {
      try {
        return fs.readdirSync(inside(rel)).sort().map((name) => {
          const s = fs.statSync(path.join(inside(rel), name));
          return { name, isDir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs };
        });
      } catch { return []; }
    },
    fs_copy: ({ from, to }) => atomic(inside(to), fs.readFileSync(inside(from))),
    fs_rename: ({ from, to }) => { fs.mkdirSync(path.dirname(inside(to)), { recursive: true }); fs.renameSync(inside(from), inside(to)); },
    fs_remove: ({ rel }) => {
      const p = inside(rel);
      if (p === dataDir) throw new Error('Refusing to remove the data folder');
      fs.rmSync(p, { recursive: true, force: true });
    },
    fs_mkdir: ({ rel }) => { fs.mkdirSync(inside(rel), { recursive: true }); },
    fs_import: ({ src, rel }) => atomic(inside(rel), fs.readFileSync(src)),
    fs_read_picked: ({ path: p }) => fs.readFileSync(p).toString('base64'),
    fs_write_picked: ({ path: p, data }) => atomic(p, Buffer.from(data, 'base64')),
    fs_abs: ({ rel }) => inside(rel),
    open_path: ({ rel }) => { opened.push({ kind: 'path', target: inside(rel) }); },
    reveal_path: ({ rel }) => { opened.push({ kind: 'reveal', target: inside(rel) }); },
    open_url: ({ url }) => {
      if (!/^(https?:|mailto:|sms:|tel:|instagram:)/i.test(url)) throw new Error('Only web, mail, sms and phone links can be opened');
      opened.push({ kind: 'url', target: url });
      // tests: act as the browser for mock sign-in pages (follows the redirect to the loopback)
      if (followUrls && followUrls.test(url)) fetch(url).catch(() => {});
    },
    http_request: async ({ req }) => {
      if (!/^https?:\/\//.test(req.url)) throw new Error('Only http(s) URLs are allowed');
      const init = { method: req.method || 'GET', headers: req.headers || {} };
      if (req.bodyBase64) init.body = Buffer.from(req.bodyBase64, 'base64');
      else if (req.body != null) init.body = req.body;
      let r;
      try { r = await fetch(req.url, init); } catch (e) { throw new Error('Network error: ' + (e.cause?.message || e.message)); }
      const buf = Buffer.from(await r.arrayBuffer());
      const headers = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      return req.responseBase64
        ? { status: r.status, headers, bodyBase64: buf.toString('base64') }
        : { status: r.status, headers, body: buf.toString('utf8') };
    },
    secret_get: ({ name }) => secrets()[name] ?? null,
    secret_set: ({ name, value }) => { const s = secrets(); s[name] = value; atomic(secretsPath, JSON.stringify(s)); },
    secret_delete: ({ name }) => { const s = secrets(); delete s[name]; atomic(secretsPath, JSON.stringify(s)); },
    secrets_backend: () => 'file',
    oauth_start: () => new Promise((resolve) => {
      const state = { waiters: [], target: null };
      const server = http.createServer((req, res) => {
        if (!/[?&](code|error)=/.test(req.url)) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end('<h2>Signed in</h2>');
        state.target = req.url;
        state.waiters.forEach((w) => w.resolve(req.url));
        server.close();
      });
      server.listen(0, '127.0.0.1', () => {
        const port = server.address().port;
        oauth.set(port, { server, state });
        resolve(port);
      });
    }),
    oauth_wait: ({ port, timeoutMs = 300000 }) => {
      const o = oauth.get(port);
      if (!o) throw new Error('Sign-in was not started');
      if (o.state.target) return o.state.target;
      return new Promise((resolve, reject) => {
        const t = setTimeout(() => { o.server.close(); reject(new Error('Sign-in timed out')); }, timeoutMs);
        o.state.waiters.push({ resolve: (v) => { clearTimeout(t); resolve(v); }, reject });
        o.cancel = () => { clearTimeout(t); o.server.close(); reject(new Error('Sign-in cancelled')); };
      });
    },
    oauth_cancel: ({ port }) => { const o = oauth.get(port); if (o && o.cancel) o.cancel(); else if (o) o.server.close(); oauth.delete(port); },
    photos_volumes: () => {
      const out = [];
      for (const parent of photo.volumeDirs) {
        let names = [];
        try { names = fs.readdirSync(parent); } catch { continue; }
        for (const name of names.sort()) {
          const p = path.join(parent, name);
          if (name.startsWith('.') || !fs.statSync(p).isDirectory() || photo.ejected.includes(p)) continue;
          out.push({ path: p, name, hasDcim: fs.existsSync(path.join(p, 'DCIM')), freeBytes: 1e9, totalBytes: 64e9 });
        }
      }
      return out;
    },
    photos_pick_source: () => {
      const next = dialogQueue.shift();
      if (!next) return null;
      photo.picked.push(next);
      return next;
    },
    photos_disk: ({ path: p }) => { readable(p); return { freeBytes: photo.freeBytes ?? 500e9, totalBytes: 2e12 }; },
    photos_scan: ({ path: p }) => scanDir(readable(p)),
    photos_list: ({ path: p }) => {
      const q = readable(p);
      let names = [];
      try { names = fs.readdirSync(q); } catch { return { exists: false, entries: [] }; }
      return { exists: true, entries: names.filter((n) => !skipName(n)).sort().map((name) => { const st = fs.statSync(path.join(q, name)); return { name, isDir: st.isDirectory(), size: st.size, mtimeMs: st.mtimeMs }; }) };
    },
    photos_mkdir: ({ path: p }) => { fs.mkdirSync(writable(p), { recursive: true }); },
    photos_rename: ({ from, to }) => {
      const f = writable(from), t = writable(to);
      if (!fs.existsSync(f) || !fs.statSync(f).isDirectory()) throw new Error("That folder isn't there: " + from);
      if (roots().includes(real(f))) throw new Error("The library folder itself can't be renamed here.");
      if (fs.existsSync(t)) throw new Error('There\'s already a folder called ' + to);
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.renameSync(f, t);
    },
    photos_open: ({ path: p }) => { const q = readable(p); if (!fs.existsSync(q)) throw new Error("That folder isn't there: " + p); opened.push({ kind: 'folder', target: q }); },
    photos_eject: ({ path: p }) => {
      const q = cleanAbs(p);
      if (!photo.volumeDirs.includes(path.dirname(q))) throw new Error("That isn't a memory card or removable drive.");
      photo.ejected.push(q);
    },
    photos_copy_start: ({ items, verify = true }) => {
      let total = 0;
      const need = {};
      for (const it of items) {
        const size = fs.statSync(readable(it.src)).size;
        for (const d of it.dests) { writable(d); total += size; if (!fs.existsSync(d)) need.all = (need.all || 0) + size; }
      }
      if (photo.freeBytes != null && (need.all || 0) + 256 * 2 ** 20 > photo.freeBytes) {
        throw new Error(`Not enough space in your photo library: the import needs ${((need.all || 0) / 1e9).toFixed(1)} GB and ${(photo.freeBytes / 1e9).toFixed(1)} GB is free.`);
      }
      const id = 'imp' + Date.now() + Math.random().toString(16).slice(2, 6);
      const job = { cancel: false, p: { state: 'running', totalFiles: items.length, doneFiles: 0, totalBytes: total, doneBytes: 0, copied: 0, skipped: 0, errors: 0, current: null, startedMs: Date.now() }, results: [] };
      photo.imports.set(id, job);
      (async () => {
        for (const it of items) {
          if (job.cancel) break;
          job.p.current = it.src;
          const res = [];
          for (const d of it.dests) {
            const r = await copyOne(it.src, d, job);
            if (!r) break;
            job.p[r.status === 'copied' ? 'copied' : r.status === 'skipped' ? 'skipped' : 'errors']++;
            res.push(r);
          }
          job.p.doneFiles++;
          job.results.push({ src: it.src, dests: res });
          await new Promise((r) => setImmediate(r));
        }
        job.p.current = null;
        job.p.state = job.cancel ? 'cancelled' : 'done';
      })();
      void verify;
      return id;
    },
    photos_copy_status: ({ id }) => {
      const job = photo.imports.get(id);
      if (!job) throw new Error('Unknown import');
      if (job.p.state === 'running') return { ...job.p };
      photo.imports.delete(id);
      return { ...job.p, results: job.results };
    },
    photos_copy_cancel: ({ id }) => { const job = photo.imports.get(id); if (job) job.cancel = true; },
    // test-only
    dialog_pick: (opts) => {
      const next = dialogQueue.shift();
      if (next === undefined) return null;
      return typeof next === 'function' ? next(opts) : next;
    },
    notify: ({ title, body }) => { notifications.push({ title, body, at: Date.now() }); },
    // App updates (the Tauri updater plugin in the real app). Tests set update.available.
    update_check: () => { update.checks++; return update.available ? { ...update.available } : null; },
    update_install: () => {
      if (!update.available) throw new Error('No update to install. Check for updates first.');
      if (update.failInstall) throw new Error(update.failInstall);
      update.installed = update.available.version;
    },
    app_relaunch: () => { update.relaunched++; },
  };

  return {
    cmds,
    dialogQueue,
    notifications,
    opened,
    update,
    photo,
    get dataDir() { return dataDir; },
    async invoke(cmd, args) {
      const fn = cmds[cmd];
      if (!fn) throw new Error('Unknown command ' + cmd);
      return fn(args || {});
    },
  };
}
