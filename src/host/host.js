// The app's view of the native side. Everything that touches the disk, the network, the keychain
// or the OS goes through this object, so the same app code runs:
//   * inside Tauri (adapter: ./tauri.js -> Rust commands in src-tauri/src/lib.rs)
//   * in the Android app (adapter: ./tauri-mobile.js; no photo library, folder picker or updater)
//   * in a browser against the test bridge server (adapter: ./bridge.js)
//   * in node unit tests (adapter: test/support/node-host.js)
import { b64ToBytes, bytesToB64, textToBytes } from '../core/util.js';

// multipart/form-data body, built here so the native side only ever sends raw bytes.
export function encodeMultipart(parts) {
  const boundary = '----KBSPStudio' + Math.random().toString(16).slice(2) + Date.now().toString(16);
  const chunks = [];
  const q = (s) => String(s).replace(/["\r\n]/g, '_');
  for (const p of parts) {
    let head = `--${boundary}\r\nContent-Disposition: form-data; name="${q(p.name)}"`;
    if (p.bytes) head += `; filename="${q(p.filename || 'file')}"\r\nContent-Type: ${p.contentType || 'application/octet-stream'}`;
    chunks.push(textToBytes(head + '\r\n\r\n'), p.bytes || textToBytes(String(p.value ?? '')), textToBytes('\r\n'));
  }
  chunks.push(textToBytes(`--${boundary}--\r\n`));
  const data = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let o = 0;
  for (const c of chunks) { data.set(c, o); o += c.length; }
  return { boundary, data };
}

export function makeHost(adapter) {
  const call = (cmd, args) => adapter.invoke(cmd, args || {});
  const mobile = !!adapter.mobile;
  return {
    kind: adapter.kind,
    mobile,

    info: () => call('app_info'),
    configGet: () => call('config_get'),
    configSet: (value) => call('config_set', { value }),
    setDataDir: (path) => call('data_dir_set', { path }),

    // files inside the data folder (paths relative to it, "/" separated)
    read: async (rel) => b64ToBytes(await call('fs_read', { rel })),
    readText: (rel) => call('fs_read_text', { rel }),
    write: (rel, bytes, { atomic = true } = {}) => call('fs_write', { rel, data: bytesToB64(bytes), atomic }),
    writeText: (rel, text) => call('fs_write', { rel, data: bytesToB64(textToBytes(text)), atomic: true }),
    stat: (rel) => call('fs_stat', { rel }),
    list: (rel) => call('fs_list', { rel }),
    copy: (from, to) => call('fs_copy', { from, to }),
    rename: (from, to) => call('fs_rename', { from, to }),
    remove: (rel) => call('fs_remove', { rel }),
    mkdir: (rel) => call('fs_mkdir', { rel }),
    abs: (rel) => call('fs_abs', { rel }),
    importFile: (src, rel) => call('fs_import', { src, rel }),
    readPicked: async (path) => b64ToBytes(await call('fs_read_picked', { path })),
    writePicked: (path, bytes) => call('fs_write_picked', { path, data: bytesToB64(bytes) }),

    openPath: (rel) => call('open_path', { rel }),
    reveal: (rel) => call('reveal_path', { rel }),
    openUrl: (url) => call('open_url', { url }),

    // HTTP without CORS limits. Returns { status, headers, text, bytes?, json() }.
    // multipart: [{ name, value }] for text parts, [{ name, filename, contentType, bytes }] for files.
    async http({ method = 'GET', url, headers = {}, body, json, form, bytes, multipart, binary = false, timeoutMs } = {}) {
      const req = { method, url, headers: { ...headers }, responseBase64: binary, timeoutMs };
      if (multipart) {
        const { boundary, data } = encodeMultipart(multipart);
        req.bodyBase64 = bytesToB64(data);
        req.headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
      } else if (json !== undefined) {
        req.body = JSON.stringify(json);
        req.headers['Content-Type'] = req.headers['Content-Type'] || 'application/json';
      } else if (form) {
        req.body = new URLSearchParams(form).toString();
        req.headers['Content-Type'] = 'application/x-www-form-urlencoded';
      } else if (bytes) {
        req.bodyBase64 = bytesToB64(bytes);
      } else if (body !== undefined) {
        req.body = body;
      }
      const res = await call('http_request', { req });
      const out = { status: res.status, headers: res.headers || {}, ok: res.status >= 200 && res.status < 300 };
      if (binary) out.bytes = b64ToBytes(res.bodyBase64 || '');
      out.text = res.body || '';
      out.json = () => {
        try { return JSON.parse(out.text); } catch { return null; }
      };
      return out;
    },

    secretGet: (name) => call('secret_get', { name }),
    secretSet: (name, value) => call('secret_set', { name, value: typeof value === 'string' ? value : JSON.stringify(value) }),
    secretDelete: (name) => call('secret_delete', { name }),
    secretsBackend: () => call('secrets_backend'),
    async secretJSON(name) {
      const s = await call('secret_get', { name });
      if (!s) return null;
      try { return JSON.parse(s); } catch { return null; }
    },

    oauthStart: () => call('oauth_start'),
    oauthWait: (port, timeoutMs) => call('oauth_wait', { port, timeoutMs }),
    oauthCancel: (port) => call('oauth_cancel', { port }),

    // Photo library + memory cards (absolute paths). The native side only writes inside the
    // library/backup/personal folders set in this computer's config ("photos"), and never deletes photos.
    photos: mobile ? null : {
      volumes: () => call('photos_volumes'),
      pickSource: () => call('photos_pick_source'),
      disk: (path) => call('photos_disk', { path }),
      scan: (path) => call('photos_scan', { path }),
      list: (path) => call('photos_list', { path }),
      mkdir: (path) => call('photos_mkdir', { path }),
      rename: (from, to) => call('photos_rename', { from, to }),
      open: (path) => call('photos_open', { path }),
      eject: (path) => call('photos_eject', { path }),
      copyStart: (items, { verify = true } = {}) => call('photos_copy_start', { items, verify }),
      copyStatus: (id) => call('photos_copy_status', { id }),
      copyCancel: (id) => call('photos_copy_cancel', { id }),
    },

    // dialogs + OS integration
    pickFolder: adapter.pickFolder ? (opts = {}) => adapter.pickFolder(opts) : null,
    pickFile: (opts = {}) => adapter.pickFile(opts),
    pickSave: (opts = {}) => adapter.pickSave(opts),
    notify: (title, body) => adapter.notify(title, body),
    onCloseRequested: (fn) => adapter.onCloseRequested(fn),
    closeWindow: () => adapter.closeWindow(),
    // Phone: scan a QR code with the camera (null on computers). Share a file from the data folder:
    // opens it with the system's app chooser.
    scanQr: adapter.scanQr ? () => adapter.scanQr() : null,
    share: ({ path }) => (adapter.share ? adapter.share({ path }) : call('open_path', { rel: path })),

    // App updates from GitHub releases: { check(), install(onProgress), relaunch() }, or null where
    // the app can't update itself (unit tests).
    updates: adapter.updates || null,
  };
}
