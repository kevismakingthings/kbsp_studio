// Serves the built UI (dist/) to an ordinary browser, with the native commands implemented in
// node (test/support/commands.js). Used by the end-to-end tests and for a quick look without Tauri:
//
//   npm run browser                  -> http://127.0.0.1:5180 (real network, config in ./.bridge-config)
//   node test/bridge-server.js --mock -> also starts the mock Google/Instagram/Documenso/DocuSeal/Home Assistant services
//
// Test-only control routes live under /__test/ (dialog answers, notifications, mock state).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCommands } from './support/commands.js';
import { startMockApis } from './support/mock-apis.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };

export async function startBridge({ port = 0, configDir, mock = false, followUrls, volumeDirs, defaultDataDir } = {}) {
  configDir ||= path.join(ROOT, '.bridge-config');
  const mocks = mock ? await startMockApis() : null;
  if (mocks) {
    const cfgFile = path.join(configDir, 'config.json');
    fs.mkdirSync(configDir, { recursive: true });
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); } catch { /* new */ }
    fs.writeFileSync(cfgFile, JSON.stringify({ ...cfg, endpoints: mocks.endpoints }, null, 2));
  }
  const commands = createCommands({ configDir, followUrls: followUrls || (mocks ? /\/google\/auth/ : null), volumeDirs: volumeDirs || (process.env.KBSP_VOLUME_DIRS ? process.env.KBSP_VOLUME_DIRS.split(':') : null), defaultDataDir });
  const readBody = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c).toString())); });
  const json = (res, status, v) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/__host/invoke' && req.method === 'POST') {
        const { cmd, args } = JSON.parse(await readBody(req));
        try { json(res, 200, { ok: true, value: (await commands.invoke(cmd, args || {})) ?? null }); }
        catch (e) { json(res, 200, { ok: false, error: e.message || String(e) }); }
        return;
      }
      if (url.pathname.startsWith('/__test/')) {
        const what = url.pathname.slice(8);
        const body = req.method === 'POST' ? JSON.parse((await readBody(req)) || 'null') : null;
        if (what === 'dialog') { commands.dialogQueue.push(body); return json(res, 200, { ok: true }); }
        if (what === 'notifications') return json(res, 200, commands.notifications);
        if (what === 'update') { if (body) Object.assign(commands.update, body); return json(res, 200, commands.update); }
        if (what === 'opened') return json(res, 200, commands.opened);
        if (what === 'docuseal-complete') { mocks.state.docuseal.complete(body.id); return json(res, 200, { ok: true }); }
        if (what === 'documenso-complete') { mocks.state.documenso.complete(body.id); return json(res, 200, { ok: true }); }
        if (what === 'mock') return json(res, 200, mocks ? { base: mocks.base, docusealBase: mocks.docusealBase, documensoBase: mocks.documensoBase, documensoToken: mocks.state.documenso.token, haBase: mocks.haBase, haToken: mocks.state.ha.token, fbToken: mocks.state.fb.token, trackerKey: mocks.state.tracker.key } : null);
        if (what === 'ig-dm') { const c = mocks.state.dm.incoming(body.username, body.text, { at: Date.now() - (body.hoursAgo || 0) * 3600000 }); return json(res, 200, { id: c.id }); }
        if (what === 'photo') { Object.assign(commands.photo, body || {}); return json(res, 200, { ejected: commands.photo.ejected, opened: commands.opened.filter((o) => o.kind === 'folder').map((o) => o.target) }); }
        if (what === 'tracker-pages') return json(res, 200, Object.fromEntries(mocks.state.tracker.pages));
        if (what === 'tracker-files') return json(res, 200, Object.fromEntries([...mocks.state.tracker.files].map(([k, f]) => [k, { type: f.type, name: f.name, size: f.bytes.length, sha256: crypto.createHash('sha256').update(f.bytes).digest('hex') }])));
        if (what === 'ig-sent') return json(res, 200, mocks.state.dm.sent);
        if (what === 'ha-list') { const l = mocks.state.ha.addList(body.id, body.name, body); return json(res, 200, l.items); }
        if (what === 'ha-items') return json(res, 200, mocks.state.ha.lists.get(body.id).items);
        if (what === 'ha-add') return json(res, 200, mocks.state.ha.add(body.id, body.item));
        if (what === 'ha-edit') { mocks.state.ha.edit(body.id, body.uid, body.patch); return json(res, 200, { ok: true }); }
        return json(res, 404, { error: 'unknown' });
      }
      let file = path.join(DIST, decodeURIComponent(url.pathname));
      if (!file.startsWith(DIST)) { res.writeHead(403); return res.end(); }
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
      fs.createReadStream(file).pipe(res);
    } catch (e) {
      json(res, 500, { error: e.message });
    }
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return {
    url, commands, mocks, configDir,
    close: async () => { await new Promise((r) => { server.closeAllConnections?.(); server.close(r); }); if (mocks) await mocks.close(); },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = (n) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : undefined; };
  if (!fs.existsSync(path.join(DIST, 'index.html'))) { console.error('Run "npm run build:ui" first.'); process.exit(1); }
  const b = await startBridge({ port: Number(arg('--port') || 5180), configDir: arg('--config'), mock: process.argv.includes('--mock') });
  console.log(`KBSP Studio (browser preview) at ${b.url}${b.mocks ? `  [mock services at ${b.mocks.base}]` : ''}`);
}
