// The host for the server's worker: the same `host` object the app core uses, backed by a node
// folder (`dir`). Files, secrets and config all live inside `dir`; anything else is refused.
import fs from 'node:fs';
import path from 'node:path';
import { makeHost } from '../src/host/host.js';

let VERSION = '';
try { VERSION = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || ''; } catch { /* none */ }

export function workerHost(dir) {
  const root = path.resolve(dir);
  fs.mkdirSync(root, { recursive: true });

  const inside = (rel) => {
    const p = path.resolve(root, String(rel ?? ''));
    if (p !== root && !p.startsWith(root + path.sep)) throw new Error('Path is outside the worker folder: ' + rel);
    return p;
  };
  const atomic = (p, buf, mode) => {
    fs.mkdirSync(path.dirname(p), { recursive: true });
    const tmp = path.join(path.dirname(p), `.${path.basename(p)}.tmp-${process.pid}-${Date.now()}`);
    fs.writeFileSync(tmp, buf, mode ? { mode } : undefined);
    fs.renameSync(tmp, p);
  };
  const readJson = (file) => { try { return JSON.parse(fs.readFileSync(path.join(root, file), 'utf8')); } catch { return {}; } };
  const secretsFile = path.join(root, 'secrets.json');

  const cmds = {
    app_info: () => ({ hostname: 'kbsp-sync', os: process.platform, version: VERSION }),
    config_get: () => readJson('config.json'),
    config_set: ({ value }) => atomic(path.join(root, 'config.json'), JSON.stringify(value, null, 2)),
    fs_read: ({ rel }) => fs.readFileSync(inside(rel)).toString('base64'),
    fs_read_text: ({ rel }) => fs.readFileSync(inside(rel), 'utf8'),
    fs_write: ({ rel, data, atomic: a = true }) => {
      const p = inside(rel);
      const buf = Buffer.from(data, 'base64');
      if (a) atomic(p, buf); else { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, buf); }
    },
    fs_stat: ({ rel }) => {
      const p = inside(rel);
      try { const s = fs.statSync(p); return { exists: true, isDir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs }; }
      catch { return { exists: false, isDir: false, size: 0, mtimeMs: 0 }; }
    },
    fs_list: ({ rel }) => {
      const p = inside(rel);
      try {
        return fs.readdirSync(p).sort().map((name) => {
          const s = fs.statSync(path.join(p, name));
          return { name, isDir: s.isDirectory(), size: s.size, mtimeMs: s.mtimeMs };
        });
      } catch { return []; }
    },
    fs_mkdir: ({ rel }) => { fs.mkdirSync(inside(rel), { recursive: true }); },
    fs_remove: ({ rel }) => {
      const p = inside(rel);
      if (p === root) throw new Error('Refusing to remove the worker folder');
      fs.rmSync(p, { recursive: true, force: true });
    },
    fs_rename: ({ from, to }) => {
      const f = inside(from), t = inside(to);
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.renameSync(f, t);
    },
    http_request: async ({ req }) => {
      if (!/^https?:\/\//.test(req.url)) throw new Error('Only http(s) URLs are allowed');
      const init = { method: req.method || 'GET', headers: req.headers || {} };
      if (req.bodyBase64) init.body = Buffer.from(req.bodyBase64, 'base64');
      else if (req.body != null) init.body = req.body;
      if (req.timeoutMs) init.signal = AbortSignal.timeout(req.timeoutMs);
      let r;
      try { r = await fetch(req.url, init); } catch (e) { throw new Error('Network error: ' + (e.cause?.message || e.message)); }
      const buf = Buffer.from(await r.arrayBuffer());
      const headers = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      return req.responseBase64
        ? { status: r.status, headers, bodyBase64: buf.toString('base64') }
        : { status: r.status, headers, body: buf.toString('utf8') };
    },
    secret_get: ({ name }) => readJson('secrets.json')[name] ?? null,
    secret_set: ({ name, value }) => { const s = readJson('secrets.json'); s[name] = value; atomic(secretsFile, JSON.stringify(s), 0o600); },
    secret_delete: ({ name }) => { const s = readJson('secrets.json'); delete s[name]; atomic(secretsFile, JSON.stringify(s), 0o600); },
    secrets_backend: () => 'file',
    notify: () => {},
  };

  return makeHost({
    kind: 'server',
    invoke: async (cmd, args) => {
      const fn = Object.hasOwn(cmds, cmd) ? cmds[cmd] : null;
      if (!fn) throw new Error('Not available on the server: ' + cmd);
      return fn(args || {});
    },
    pickFile: async () => null,
    pickSave: async () => null,
    notify: async () => {},
    onCloseRequested: () => () => {},
    closeWindow: () => {},
  });
}
