// Drives the real Tauri binary (WebKitGTK) through tauri-driver on Linux, so the Rust side is
// exercised for real: data folder + atomic writes, keychain fallback, HTTP, the Google sign-in
// loopback listener, PDF files on disk.
//
//   cargo install tauri-driver --locked
//   npm run build -- --no-bundle        (or any build that produces src-tauri/target/release/kbsp-studio)
//   xvfb-run -a node test/e2e/native.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMockApis } from '../support/mock-apis.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const APP = process.env.KBSP_APP || path.join(ROOT, 'src-tauri/target/release/kbsp-studio');
const SHOTS = process.env.SHOTS;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const configDir = tmp('kbsp-native-cfg-');
const dataDir = tmp('kbsp-native-data-');
const stubDir = tmp('kbsp-native-bin-');

// "Browser" for sign-in: the app opens the Google URL with xdg-open; follow its redirect to the
// app's loopback listener like a real browser would.
fs.writeFileSync(path.join(stubDir, 'xdg-open'), '#!/bin/sh\ncurl -s -L --noproxy "*" "$1" > /dev/null 2>&1 &\nexit 0\n', { mode: 0o755 });

const mocks = await startMockApis();
fs.writeFileSync(path.join(configDir, 'config.json'), JSON.stringify({ endpoints: mocks.endpoints }));

const driver = spawn(process.env.TAURI_DRIVER || path.join(os.homedir(), '.cargo/bin/tauri-driver'), [], {
  env: {
    ...process.env, KBSP_CONFIG_DIR: configDir, KBSP_SECRETS: 'file', PATH: `${stubDir}:${process.env.PATH}`,
    NO_PROXY: '127.0.0.1,localhost', no_proxy: '127.0.0.1,localhost',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let driverLog = '';
driver.stdout.on('data', (d) => { driverLog += d; });
driver.stderr.on('data', (d) => { driverLog += d; });

const WD = 'http://127.0.0.1:4444';
async function wd(method, p, body) {
  const r = await fetch(WD + p, { method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (j.value && j.value.error) throw new Error(`${p}: ${j.value.error}: ${j.value.message}`);
  return j.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, { timeout = 20000, what = 'condition' } = {}) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v; } catch (e) { last = e; }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${what}${last ? ': ' + last.message : ''}`);
}

for (let i = 0; i < 50; i++) { try { await fetch(WD + '/status'); break; } catch { await sleep(200); } }

let sid;
const steps = [];
let failed = false;
const js = (script, ...args) => wd('POST', `/session/${sid}/execute/sync`, { script, args });
const jsAsync = (script, ...args) => wd('POST', `/session/${sid}/execute/async`, { script, args });
const find = async (css) => { const v = await wd('POST', `/session/${sid}/element`, { using: 'css selector', value: css }); return Object.values(v)[0]; };
// innermost <tag> whose text contains `text`
const findText = async (tag, text) => {
  const t = JSON.stringify(text);
  const v = await wd('POST', `/session/${sid}/element`, { using: 'xpath', value: `//${tag}[contains(normalize-space(.), ${t}) and not(.//${tag}[contains(normalize-space(.), ${t})])]` });
  return Object.values(v)[0];
};
const click = async (el) => wd('POST', `/session/${sid}/element/${el}/click`, {});
const type = async (el, text) => { await wd('POST', `/session/${sid}/element/${el}/clear`, {}); return wd('POST', `/session/${sid}/element/${el}/value`, { text }); };
const shot = async (name) => {
  if (!SHOTS) return;
  const b64 = await wd('GET', `/session/${sid}/screenshot`);
  fs.writeFileSync(path.join(SHOTS, `native-${String(steps.length).padStart(2, '0')}-${name}.png`), Buffer.from(b64, 'base64'));
};
async function step(name, fn) {
  try { await fn(); if (process.env.SLOW) await sleep(Number(process.env.SLOW)); steps.push(`ok   ${name}`); await shot(name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()); }
  catch (e) { steps.push(`FAIL ${name}: ${e.message}`); await shot('FAIL-' + name.replace(/[^a-z0-9]+/gi, '-')).catch(() => {}); throw e; }
}
const toast = (text) => waitFor(() => js(`return [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(arguments[0]))`, text), { what: `toast "${text}"` });
const nav = async (label) => click(await findText('button', label));
const sql = (q) => js('return window.__kbsp.session.store.all(arguments[0])', q);

try {
  const s = await wd('POST', '/session', { capabilities: { alwaysMatch: { 'tauri:options': { application: APP } } } });
  sid = s.sessionId;

  await step('native app starts on the setup screen', async () => {
    await waitFor(() => js("return !!document.querySelector('.setup-card')"), { what: 'setup screen' });
    const info = await jsAsync('const done = arguments[arguments.length - 1]; window.__kbsp.host.info().then(done, (e) => done({ error: String(e) }))');
    assert.equal(info.configDir, configDir);
    assert.equal(await js('return window.__kbsp.host.kind'), 'tauri');
  });

  await step('contract font loads in WebKit', async () => {
    const fonts = await waitFor(async () => {
      const f = await js("return [...document.fonts].filter((x) => x.family.includes('KB Mono')).map((x) => x.status)");
      return f.length && f.every((x) => x !== 'loading') ? f : null;
    }, { what: 'fonts settled' });
    assert.deepEqual(fonts, ['loaded', 'loaded', 'loaded'], 'KB Mono faces: ' + JSON.stringify(fonts));
  });

  await step('choose data folder (Rust writes the database and lock)', async () => {
    await type(await find('.setup-card input'), dataDir);
    await click(await findText('button', 'Open studio'));
    await waitFor(() => js("return !!document.querySelector('.sidebar')"), { what: 'main window' });
    await waitFor(() => fs.existsSync(path.join(dataDir, 'studio.db')), { what: 'studio.db' });
    const lock = JSON.parse(fs.readFileSync(path.join(dataDir, 'studio.lock'), 'utf8'));
    assert.equal(lock.hostname, os.hostname());
  });

  await step('connect Google through the loopback sign-in', async () => {
    await nav('Settings');
    await click(await findText('button', 'Connections'));
    const card = "//section[contains(@class,'card')][.//h3[contains(.,'Google Calendar')]]";
    const idInput = Object.values(await wd('POST', `/session/${sid}/element`, { using: 'xpath', value: `${card}//label[contains(.,'OAuth client ID')]//input` }))[0];
    await type(idInput, 'cid.apps.googleusercontent.com');
    const btn = Object.values(await wd('POST', `/session/${sid}/element`, { using: 'xpath', value: `${card}//button[normalize-space(.)='Connect']` }))[0];
    await click(btn);
    await toast('Google Calendar connected');
    const secrets = JSON.parse(fs.readFileSync(path.join(configDir, 'secrets.json'), 'utf8'));
    assert.ok(secrets.google_tokens, 'tokens stored by Rust in the secrets file');
    assert.ok(!fs.readFileSync(path.join(dataDir, 'studio.db')).includes(Buffer.from('refresh')), 'no tokens in the shared database');
  });

  await step('create a job and save its contract PDF', async () => {
    await js(`
      const { store } = window.__kbsp.session;
      const c = store.save('clients', { name: 'Native Test', email: 'n@example.com' });
      const d = new Date(Date.now() + 6 * 86400000).toISOString().slice(0, 10);
      window.__jobId = store.save('jobs', { client_id: c.id, type: 'headshot', stage: 'inquiry', shoot_date: d, start_time: '17:00', quoted_total: 100 }).id;
    `);
    await nav('Pipeline');
    await click(await findText('div', 'Native Test'));
    await click(await findText('button', 'Create contract'));
    await waitFor(() => js("return document.querySelectorAll('.page-svg svg').length > 0"), { what: 'contract preview' });
    // WebKit must lay the preview text out at the same widths as the PDF (0.6em per character).
    const worst = await js(`
      let worst = 0;
      for (const t of document.querySelectorAll('.page-svg text')) {
        const str = t.textContent; if (str.trim().length < 20 || /\\s$/.test(str)) continue;
        const svg = t.ownerSVGElement;
        const scale = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
        const want = str.length * 0.6 * parseFloat(t.getAttribute('font-size')) * scale;
        const got = t.getBoundingClientRect().width;
        worst = Math.max(worst, Math.abs(got - want) / want);
      }
      return worst;`);
    assert.ok(worst < 0.04, 'preview text width off by ' + (worst * 100).toFixed(1) + '%');
    await click(await findText('button', 'Save PDF & mark sent'));
    await toast('Saved KBSP_CONTRACT_NATIVE_TEST');
    const dir = path.join(dataDir, 'Clients', 'Native Test');
    const pdf = fs.readdirSync(dir, { recursive: true }).map(String).find((f) => f.endsWith('.pdf'));
    assert.ok(pdf, 'PDF written');
    const head = fs.readFileSync(path.join(dir, pdf)).subarray(0, 5).toString();
    assert.equal(head, '%PDF-');
  });

  await step('calendar renders and pushes to Google', async () => {
    await nav('Calendar');
    await waitFor(() => js("return [...document.querySelectorAll('.fc-event')].some((e) => e.textContent.includes('Native Test'))"), { what: 'calendar event' });
    // a background sync may be running (it starts a few seconds after a job changes): wait for it
    await waitFor(() => js("return [...document.querySelectorAll('button')].some((b) => b.textContent.includes('Sync Google') && !b.disabled)"), { what: 'Sync Google button', timeout: 60000 });
    await click(await findText('button', 'Sync Google'));
    await toast('Google Calendar synced');
    assert.ok([...mocks.state.google.events.values()].some((e) => /Native Test/.test(e.summary)));
  });

  await step('send for e-signature through the native HTTP layer', async () => {
    // Documenso takes the PDF as a multipart upload, which goes through Rust's http_request as raw
    // bytes. Mock by default; DOCUMENSO_URL + DOCUMENSO_TOKEN use a real server.
    const live = process.env.DOCUMENSO_URL;
    const xinput = async (label) => Object.values(await wd('POST', `/session/${sid}/element`, { using: 'xpath', value: `//label[contains(normalize-space(.), ${JSON.stringify(label)})]//input` }))[0];
    await nav('Settings');
    await click(await findText('button', 'Connections'));
    await type(await xinput('Server address'), live || mocks.documensoBase);
    await type(await xinput('API token'), live ? process.env.DOCUMENSO_TOKEN : mocks.state.documenso.token);
    await js("[...document.querySelectorAll('.card')].find((c) => c.textContent.includes('E-signature')).querySelector('button.btn-primary').click()");
    await toast('Documenso works');
    await nav('Pipeline');
    await click(await findText('div', 'Native Test'));
    await click(await findText('button', 'Send for e-signature'));
    await waitFor(() => js("return !!document.querySelector('.modal')"), { what: 'send dialog' });
    await js("[...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Send').click()");
    const link = await waitFor(() => js("const i = document.querySelector('.modal input[readonly]'); return i && i.value"), { what: 'signing link', timeout: 60000 });
    assert.match(link, live ? /\/sign\// : /^https:\/\/sign\.test\/sign\//);
    await shot('esign-sent');
    await js("[...document.querySelectorAll('.modal button')].find((b) => b.textContent.trim() === 'Done').click()");
    const [c] = await js("return window.__kbsp.session.store.all('select esign_provider, esign_status, pdf_path from contracts')");
    assert.deepEqual([c.esign_provider, c.esign_status], ['documenso', 'sent']);
    if (!live) {
      const sent = mocks.state.documenso.lastFile.bytes;
      const saved = fs.readFileSync(path.join(dataDir, c.pdf_path));
      assert.ok(sent.length > 2000 && sent.equals(saved), `uploaded PDF (${sent.length} bytes) is byte-for-byte the saved one (${saved.length} bytes)`);
      assert.equal(mocks.state.documenso.lastPayload.recipients.at(-1).email, 'n@example.com');
    }
  });

  await step('sync to-dos with Home Assistant through the native HTTP layer', async () => {
    const LIST = 'todo.kev_bot_s_shots';
    mocks.state.ha.addList(LIST, "KEV_BOT'S SHOTS!", { features: 103, items: [{ summary: 'Arrange call w/ Nathan' }] });
    const xinput = async (label) => Object.values(await wd('POST', `/session/${sid}/element`, { using: 'xpath', value: `//label[contains(normalize-space(.), ${JSON.stringify(label)})]//input` }))[0];
    await nav('To-do');
    await waitFor(() => js("return !!document.querySelector('input[aria-label=\"New to-do\"]')"), { what: 'to-do input' });
    await type(Object.values(await wd('POST', `/session/${sid}/element`, { using: 'css selector', value: 'input[aria-label="New to-do"]' }))[0], 'Charge camera batteries');
    await click(await findText('button', 'Add'));
    await nav('Settings');
    await click(await findText('button', 'Connections'));
    await type(await xinput('Home Assistant address'), mocks.haBase);
    await type(await xinput('Long-lived access token'), mocks.state.ha.token);
    await js("[...document.querySelectorAll('.card')].find((c) => c.textContent.includes('Home Assistant to-do list')).querySelector('button.btn-primary').click()");
    await toast('Home Assistant works');
    await waitFor(() => mocks.state.ha.lists.get(LIST).items.some((i) => i.summary === 'Charge camera batteries'), { what: 'to-do sent to HA' });
    await nav('To-do');
    await waitFor(() => js("return document.body.innerText.includes('Arrange call w/ Nathan')"), { what: 'HA item in the app' });
    await shot('todo');
  });

  await step('other screens render in WebKit', async () => {
    for (const n of ['Today', 'Clients', 'Payments', 'Socials', 'Contracts', 'Help & setup']) {
      await nav(n);
      await sleep(process.env.SLOW ? 1800 : 300);
      assert.equal(await js("return document.querySelector('.fatal') ? 'fatal' : 'ok'"), 'ok');
    }
  });
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  if (sid) await wd('DELETE', `/session/${sid}`).catch(() => {});
  driver.kill();
  await mocks.close();
  console.log(steps.join('\n'));
  if (failed) console.log('\ntauri-driver log:\n' + driverLog.slice(-3000));
}
console.log(failed ? '\nNATIVE E2E FAILED' : `\nNative e2e passed (${steps.length} steps)`);
process.exit(failed ? 1 : 0);
