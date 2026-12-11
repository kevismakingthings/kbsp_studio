// Node implementation of the native commands (mirrors src-tauri/src/lib.rs), used by unit tests
// and by the browser test bridge. Dialog answers and notifications are scripted by tests.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';

const PKG_VERSION = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;

export function createCommands({ configDir, hostname = os.hostname(), pid = process.pid, secretsFile, followUrls = null } = {}) {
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
  const secrets = () => { try { return JSON.parse(fs.readFileSync(secretsPath, 'utf8')); } catch { return {}; } };

  const cmds = {
    app_info: () => ({
      hostname, pid, os: process.platform, arch: process.arch, version: PKG_VERSION, configDir, bundleType: update.bundleType,
      homeDir: os.homedir(), defaultDataDir: path.join(os.homedir(), 'KBSP Studio'),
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
    get dataDir() { return dataDir; },
    async invoke(cmd, args) {
      const fn = cmds[cmd];
      if (!fn) throw new Error('Unknown command ' + cmd);
      return fn(args || {});
    },
  };
}
