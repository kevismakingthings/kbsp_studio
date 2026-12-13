// End-to-end: drives the real UI in a browser against the node host bridge and mock services.
// A full booking: connections, inquiry, contract, e-signature, payment, calendar sync, socials,
// CSV export. Run: npm run test:e2e   (screenshots: SHOTS=dir npm run test:e2e)
// To use a real Documenso server instead of the mock (it signs as the client in a second tab):
//   DOCUMENSO_URL=http://localhost:3000 DOCUMENSO_TOKEN=api_... npm run test:e2e
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { startBridge } from '../bridge-server.js';
import { signOnDocumenso } from '../support/documenso-sign.js';
import { createSyncServer } from '../../server/app.js';
import { SyncClient } from '../../src/core/sync/client.js';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql } from '../support/node-host.js';

function loadPlaywright() {
  const tries = [process.cwd() + '/', ...(process.env.NODE_PATH || '').split(':').filter(Boolean).map((p) => p + '/')];
  for (const t of tries) { try { return createRequire(t)('playwright'); } catch { /* next */ } }
  throw new Error('Playwright not found: npm i -D playwright, or set NODE_PATH to a global install.');
}
const { chromium, devices } = loadPlaywright();

const SHOTS = process.env.SHOTS;
const LIVE = process.env.DOCUMENSO_URL ? { url: process.env.DOCUMENSO_URL.replace(/\/+$/, ''), token: process.env.DOCUMENSO_TOKEN } : null;
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const configDir = tmp('kbsp-e2e-cfg-');
const dataDir = tmp('kbsp-e2e-data-');
const outDir = tmp('kbsp-e2e-out-');
const volumesDir = tmp('kbsp-e2e-vols-');
const photoShots = path.join(tmp('kbsp-e2e-lib-'), 'KEV_BOT.dcim', "KEV_BOT'S SHOTS!");
const photoRoot = path.join(photoShots, 'CLIENTS');
const personalRoot = path.join(path.dirname(photoShots), 'PERSONAL');
const bridge = await startBridge({ configDir, mock: true, volumeDirs: [volumesDir] });
// KBSP Sync, for the desktop's Settings → Sync and the phone app
const SYNC_PASSWORD = 'e2e sync password';
// the worker checks DMs every 2 minutes by its clock: the test moves that clock instead of waiting
let serverSkewMs = 0;
const syncServer = createSyncServer({ now: () => Date.now() + serverSkewMs, dbPath: path.join(tmp('kbsp-e2e-sync-'), 'sync.db'), adminPassword: SYNC_PASSWORD, worker: { SQL: await loadSql(), endpoints: bridge.mocks.endpoints } });
const syncUrl = await syncServer.listen(0, '127.0.0.1');
// The phone: its own settings and data folder, the phone page at Pixel 7 size
const phoneBridge = await startBridge({ configDir: tmp('kbsp-e2e-phonecfg-'), defaultDataDir: path.join(tmp('kbsp-e2e-phone-'), 'studio') });
const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 1320, height: 860 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

const steps = [];
async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    steps.push(`ok   ${name} (${Date.now() - t}ms)`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${String(steps.length).padStart(2, '0')}-${name.replace(/[^a-z0-9]+/gi, '-').toLowerCase()}.png`) });
  } catch (e) {
    steps.push(`FAIL ${name}: ${e.message}`);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `FAIL-${name.replace(/[^a-z0-9]+/gi, '-')}.png`) }).catch(() => {});
    throw e;
  }
}
const toast = (text) => page.locator('.toast', { hasText: text }).first().waitFor({ timeout: 10000 });
const nav = (n) => page.click(`.nav:has-text("${n}")`);
const db = (sql) => page.evaluate((q) => window.__kbsp.session.store.all(q), sql);
const control = (what, body) => fetch(`${bridge.url}/__test/${what}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}).then((r) => r.json());
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// The input of the field with exactly this label (inside an open dialog when there is one).
const fieldInput = async (label) => {
  const root = (await page.locator('.modal').count()) ? page.locator('.modal') : page.locator('.main');
  return root.locator('label.field', { has: page.locator('.field-label', { hasText: new RegExp(`^${esc(label)}$`) }) }).locator('input, select, textarea').first();
};
const shootDate = (() => { const d = new Date(); d.setDate(d.getDate() + 5); return d.toISOString().slice(0, 10); })();

let failed = false;
// The paired phone page, kept open for the steps after 'phone screens'.
let ctxPhone, phone, phoneDb, noOverflow, tab;
try {
  await step('setup', async () => {
    await page.goto(bridge.url);
    await page.waitForSelector('.setup-card');
    await page.locator('.setup-card input').first().fill(dataDir);
    await page.click('text=Open studio');
    await page.waitForSelector('.sidebar');
    assert.ok(fs.existsSync(path.join(dataDir, 'studio.db')), 'database file created');
    assert.ok(fs.existsSync(path.join(dataDir, 'studio.lock')), 'lock file created');
  });

  await step('connect services', async () => {
    const mock = await control('mock');
    await nav('Settings');
    await page.click('.tab:has-text("Connections")');
    // E-signature: Documenso is the default; self-hosted address pointing at the mock
    const es = page.locator('.card', { hasText: 'E-signature' });
    const svc = es.locator('label.field', { hasText: 'Service' }).locator('select');
    assert.equal(await svc.inputValue(), 'documenso');
    await svc.selectOption('docuseal'); // the other service's form swaps in, then back
    await es.locator('label.field', { hasText: 'API key' }).waitFor();
    await svc.selectOption('documenso');
    assert.equal(await es.locator('label.field', { hasText: 'Server' }).first().locator('select').inputValue(), 'self');
    await es.locator('label.field', { hasText: 'Server address' }).locator('input').fill(LIVE ? LIVE.url : mock.documensoBase + '/api/v2');
    await es.locator('label.field', { hasText: 'API token' }).locator('input').fill(LIVE ? LIVE.token : mock.documensoToken);
    await es.locator('button:has-text("Save & test")').click();
    await toast('Documenso works');
    await es.locator('.pill:has-text("Connected")').waitFor();
    if (SHOTS) await es.screenshot({ path: path.join(SHOTS, 'e-signature-settings.png') });
    // Google
    const g = page.locator('.card', { hasText: 'Google Calendar' }).first();
    await g.locator('label.field', { hasText: 'OAuth client ID' }).locator('input').fill('cid.apps.googleusercontent.com');
    await g.locator('input[type=password]').fill('secret');
    await g.locator('button:has-text("Connect")').click();
    await toast('Google Calendar connected');
    // Instagram
    // Instagram: a Unified login system-user token (what new Meta apps give)
    const ig = page.locator('.card').filter({ has: page.locator('.card-head h3', { hasText: /^Instagram/ }) });
    await ig.locator('input[type=password]').fill(mock.fbToken);
    await ig.locator('button:has-text("Connect")').click();
    await toast('Instagram connected');
    await ig.locator('text=@kev_bots_shots').waitFor();
    assert.match(await ig.innerText(), /doesn’t expire/);
    // Google reviews
    const rv = page.locator('.card', { hasText: 'Google reviews' }).first();
    await rv.locator('input[type=password]').fill('PLACESKEY');
    await rv.locator('button:has-text("Find my business")').click();
    await rv.locator('.place-results button').first().click();
    await toast('Google reviews connected');
    await page.waitForSelector('.card:has-text("Google reviews") .pill-good');
    assert.equal((await page.locator('.pill-good', { hasText: 'Connected' }).count()), 4);
  });

  await step('signature', async () => {
    await page.click('.tab:has-text("Business")');
    const pad = page.locator('.sig-pad');
    const b = await pad.boundingBox();
    await page.mouse.move(b.x + 30, b.y + 80);
    await page.mouse.down();
    for (let i = 0; i <= 20; i++) await page.mouse.move(b.x + 30 + i * 15, b.y + 80 - Math.sin(i / 2) * 30);
    await page.mouse.up();
    await page.click('text=Use this signature');
    await page.waitForSelector('.sig-current img');
  });

  let jobId;
  await step('new inquiry', async () => {
    await page.click('.sidebar button:has-text("New inquiry")');
    await (await fieldInput('Name')).fill('Nathan Park');
    await (await fieldInput('Shoot type')).selectOption('proposal');
    await (await fieldInput('Phone, email or @instagram')).fill('nathan@example.com');
    await (await fieldInput('Rough date')).fill(shootDate);
    await (await fieldInput('Time (optional)')).fill('16:30');
    await page.click('.modal button:has-text("Add inquiry")');
    await page.waitForSelector('text=Nathan Park');
    [{ id: jobId }] = await db("select id from jobs");
    assert.ok(jobId);
  });

  await step('pick package and location', async () => {
    await (await fieldInput('Package')).selectOption({ label: 'Proposal · $300' });
    const loc = await fieldInput('Location');
    await loc.fill('Crystal Cove State Park');
    await loc.press('Enter');
    await page.click('button:has-text("Find on map")');
    await page.locator('.place-results button').first().click();
    await toast('Location pinned');
  });

  await step('contract', async () => {
    await page.click('button:has-text("Create contract")');
    await page.waitForSelector('.page-svg svg');
    const text = await page.locator('.pages').innerText();
    assert.match(text, /Nathan Park/);
    assert.match(text, /\$300/);
    assert.match(text, /\$120/); // 40% retainer
    await page.locator('[data-field="location"]').fill('Crystal Cove State Park, Laguna Beach');
    await page.waitForTimeout(500);
    assert.match(await page.locator('.pages').innerText(), /Laguna Beach/);
    await page.click('button:has-text("Save PDF & mark sent")');
    await toast('Saved KBSP_CONTRACT_');
    const files = fs.readdirSync(path.join(dataDir, 'Clients', 'Nathan Park'), { recursive: true }).map(String);
    assert.ok(files.some((f) => /KBSP_CONTRACT_NATHAN.*\.pdf$/i.test(f)), 'contract PDF in the client folder: ' + files);
    await page.click('button:has-text("Back to job")');
  });

  await step('e-signature', async () => {
    await page.click('button:has-text("Send for e-signature")');
    await page.click('.modal button:has-text("Send")');
    await page.waitForSelector('.modal >> text=Documenso emails nathan@example.com a link to sign');
    const link = await page.locator('.modal input[readonly]').inputValue();
    assert.ok(link.startsWith(LIVE ? LIVE.url + '/sign/' : 'https://sign.test/sign/'), link);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'e-signature-sent.png') });
    await page.click('.modal button:has-text("Done")');
    const [c] = await db('select esign_id, esign_provider from contracts');
    assert.equal(c.esign_provider, 'documenso');
    if (LIVE) await signOnDocumenso(browser, link, { shots: SHOTS && path.join(SHOTS, 'documenso') });
    else await control('documenso-complete', { id: c.esign_id });
    // a real server seals the PDF in the background, so it can take a moment
    for (let i = 0; ; i++) {
      await page.click('button:has-text("Check status")');
      const t = await page.locator('.toast', { hasText: 'Status:' }).last().innerText({ timeout: 15000 });
      if (/completed/.test(t)) break;
      if (i > 20) throw new Error('Never completed: ' + t);
      await page.waitForTimeout(1500);
    }
    const [c2] = await db('select status, signed_pdf_path from contracts');
    assert.equal(c2.status, 'signed');
    assert.ok(fs.existsSync(path.join(dataDir, c2.signed_pdf_path)), 'signed PDF downloaded');
    assert.match(c2.signed_pdf_path, /KBSP_CONTRACT_NATHAN_PARK_PROPOSAL_SIGNED\.pdf$/);
    assert.ok(fs.existsSync(path.join(dataDir, path.dirname(c2.signed_pdf_path), 'Signature audit log.pdf')), 'audit log saved');
  });

  await step('retainer payment and receipt', async () => {
    const row = page.locator('tr', { hasText: 'Retainer' });
    await row.locator('button:has-text("Record")').click();
    await (await fieldInput('Method')).selectOption('Zelle');
    await page.click('.modal button:has-text("Save")');
    await page.waitForSelector('tr:has-text("Retainer") >> text=Zelle');
    await page.locator('tr', { hasText: 'Retainer' }).locator('button:has-text("Make receipt")').click();
    await toast('Receipt saved');
    const [j] = await db(`select stage from jobs where id='${jobId}'`);
    assert.equal(j.stage, 'booked');
  });

  await step('client tracker', async () => {
    // on the job: make a page before the key is set up (it waits), then add the key
    const card = page.locator('.card', { has: page.locator('.card-head h3', { hasText: 'Client tracker' }) });
    await card.locator('text=Add the tracker key').waitFor();
    await card.locator('button:has-text("Make a tracker page")').click();
    const url = await card.locator('code.tracker-link').innerText();
    assert.match(url, /^https:\/\/kev-bot\.me\/track\/[a-z2-9]{10}\/$/);
    const code = url.split('/')[4];
    await nav('Settings');
    await page.click('.tab:has-text("Connections")');
    const tc = page.locator('.card', { has: page.locator('.card-head h3', { hasText: 'Client tracker' }) });
    await tc.locator('input[type=password]').fill((await control('mock')).trackerKey);
    await tc.locator('button:has-text("Save & test")').click();
    await toast('The shoot tracker works');
    await tc.locator('.pill:has-text("Connected")').waitFor();
    let pages = await control('tracker-pages');
    assert.deepEqual(Object.keys(pages), [code], 'the page went online');
    assert.equal(pages[code].name, 'Nathan Park');
    assert.equal(pages[code].shoot, 'proposal');
    assert.equal(pages[code].date, shootDate);
    assert.equal(pages[code].step, 'final_payment', 'booked, shoot in 5 days, balance unpaid');
    assert.equal(pages[code].package, 'Proposal');
    // the deposit receipt and the signed contract went up, with the exact bytes, and the page links them
    const sha = (rel) => crypto.createHash('sha256').update(fs.readFileSync(path.join(dataDir, rel))).digest('hex');
    const tfiles = await control('tracker-files');
    const [dep] = await db(`select receipt_path from payments where job_id='${jobId}' and kind='retainer'`);
    const [sc] = await db(`select signed_pdf_path from contracts where job_id='${jobId}' and status='signed'`);
    assert.equal(tfiles[`${code}/deposit_receipt`].sha256, sha(dep.receipt_path));
    assert.equal(tfiles[`${code}/deposit_receipt`].type, 'application/pdf');
    assert.equal(tfiles[`${code}/signed_contract`].sha256, sha(sc.signed_pdf_path));
    assert.match(pages[code].docs.deposit, new RegExp(`/track/${code}/files/deposit_receipt\\?v=${sha(dep.receipt_path).slice(0, 8)}$`));
    assert.match(pages[code].docs.contract, new RegExp(`/track/${code}/files/signed_contract\\?v=[0-9a-f]{8}$`));
    assert.equal(pages[code].docs.final_payment, undefined, 'no balance receipt yet');
    // back on the job: a note and a link reach the page
    await nav('Pipeline');
    await page.locator('.kcard', { hasText: 'Nathan Park' }).click();
    await card.waitFor();
    if (SHOTS) await card.screenshot({ path: path.join(SHOTS, 'client-tracker.png') });
    await (await fieldInput('Note on "Final payment"')).fill('Zelle or Venmo is fine');
    await (await fieldInput('Questionnaire link')).fill('https://forms.example/q');
    await (await fieldInput('Questionnaire link')).press('Tab');
    await page.waitForFunction(async (c) => {
      const p = await (await fetch('/__test/tracker-pages')).json();
      return p[c] && p[c].notes.final_payment === 'Zelle or Venmo is fine' && p[c].links.planning === 'https://forms.example/q';
    }, code, { timeout: 15000 });
    // set the step by hand
    await (await fieldInput('Step shown')).selectOption('planning');
    await page.waitForFunction(async (c) => (await (await fetch('/__test/tracker-pages')).json())[c].step === 'planning', code, { timeout: 15000 });
    await (await fieldInput('Step shown')).selectOption('');
  });

  await step('calendar and google sync', async () => {
    await nav('Calendar');
    await page.locator('.fc-event', { hasText: 'Nathan Park' }).first().waitFor();
    await page.click('button:has-text("Sync Google")');
    await toast('Google Calendar synced');
    const gEvents = [...bridge.mocks.state.google.events.values()];
    assert.ok(gEvents.some((e) => /Nathan Park/.test(e.summary) && e.start.dateTime && e.start.dateTime.startsWith(shootDate)), 'shoot pushed to Google');
    await page.click('.fc-timeGridWeek-button');
    await page.waitForTimeout(300);
  });

  await step('payments page and csv', async () => {
    await nav('Payments');
    await page.waitForSelector('text=Still to collect');
    assert.match(await page.locator('.tile', { hasText: 'Still to collect' }).innerText(), /\$180/);
    assert.match(await page.locator('.tile', { hasText: 'Collected in' }).innerText(), /\$120/);
    const out = path.join(outDir, 'payments.csv');
    await control('dialog', out);
    await page.click('button:has-text("Export CSV")');
    await page.click('.menu button:has-text("Payments received")');
    await toast('Saved payments.csv');
    const csv = fs.readFileSync(out, 'utf8');
    assert.match(csv, /Nathan Park.*retainer,Zelle,120/);
  });

  await step('socials', async () => {
    await nav('Socials');
    await page.click('button:has-text("Update Instagram")');
    await toast('Instagram updated');
    assert.match(await page.locator('.tile', { hasText: 'Instagram followers' }).innerText(), /2,431/);
    assert.match(await page.locator('.tile', { hasText: 'Google rating' }).innerText(), /★/);
    await page.click('.tab:has-text("Posts")');
    await page.waitForSelector('table');
    await page.click('.tab:has-text("Plan")');
    await page.waitForSelector('text=Planned posts');
    await page.click('.tab:has-text("Reviews")');
    await page.waitForSelector('text=Kevin was amazing!');
  });

  await step('instagram messages', async () => {
    await control('ig-dm', { username: 'lena.ortiz', text: 'Hi! Are you free for a proposal shoot in March?' });
    await control('ig-dm', { username: 'old.friend', text: 'Thanks again!', hoursAgo: 30 });
    await nav('Messages');
    await page.click('button:has-text("Check now")');
    await toast('Messages updated');
    await page.locator('.nav:has-text("Messages") .nav-badge', { hasText: '2' }).waitFor();
    await page.locator('.thread-row.unread', { hasText: '@lena.ortiz' }).click();
    await page.locator('.bubble.theirs', { hasText: 'proposal shoot in March' }).waitFor();
    await page.locator('.convo-head', { hasText: 'Reply window' }).waitFor();
    await page.locator('.nav:has-text("Messages") .nav-badge', { hasText: '1' }).waitFor();
    await page.fill('.composer textarea', 'Yes! March has a few openings. What date were you thinking?');
    await page.click('.composer button:has-text("Send")');
    await page.locator('.bubble.mine', { hasText: 'What date were you thinking?' }).waitFor();
    const sent = await control('ig-sent');
    assert.equal(sent.at(-1).text, 'Yes! March has a few openings. What date were you thinking?');
    // turn the chat into an inquiry: the @handle and their message come along
    await page.click('.convo-head button:has-text("New inquiry")');
    assert.equal(await (await fieldInput('Phone, email or @instagram')).inputValue(), '@lena.ortiz');
    await (await fieldInput('Name')).fill('Lena Ortiz');
    await page.click('.modal button:has-text("Add inquiry")');
    await toast('Added Lena Ortiz');
    await page.locator('.convo-head h2', { hasText: 'Lena Ortiz' }).waitFor();
    const [cl] = await db("SELECT instagram, source FROM clients WHERE name = 'Lena Ortiz'");
    assert.deepEqual([cl.instagram, cl.source], ['lena.ortiz', 'Instagram']);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'messages.png') });
    // past the 24-hour window: answer in Instagram
    await page.locator('.thread-row', { hasText: '@old.friend' }).click();
    await page.locator('.composer.closed button:has-text("Reply in Instagram")').waitFor();
    await page.locator('.nav:has-text("Messages") .nav-badge').waitFor({ state: 'detached' });
  });

  await step('today and pipeline', async () => {
    await nav('Today');
    await page.locator('.week-shoot', { hasText: 'Nathan Park' }).waitFor();
    await nav('Pipeline');
    await page.locator('.kcol', { hasText: 'Booked' }).locator('.kcard', { hasText: 'Nathan Park' }).waitFor();
  });

  await step('to-do and home assistant', async () => {
    const mock = await control('mock');
    const LIST = 'todo.kev_bot_s_shots';
    await control('ha-list', { id: LIST, name: "KEV_BOT'S SHOTS!", features: 103, items: [{ summary: 'Arrange call w/ Nathan' }, { summary: 'Finish editing S + R wedding', due: '2026-12-20T12:00:00-08:00' }] });
    await control('ha-list', { id: 'todo.shopping_list', name: 'Shopping List', features: 127 });
    // a to-do of my own before connecting
    await nav('To-do');
    await page.locator('.todo', { hasText: 'Confirm time & spot with Nathan' }).waitFor();
    assert.equal(await page.locator('.todo', { hasText: 'Confirm time & spot with Nathan' }).locator('.todo-tag', { hasText: 'auto' }).count(), 1);
    await page.fill('input[aria-label="New to-do"]', 'Charge camera batteries');
    await page.press('input[aria-label="New to-do"]', 'Enter');
    await page.locator('.todo', { hasText: 'Charge camera batteries' }).waitFor();
    // connect: Settings card -> guide link opens Help at the right section, then back
    await page.click('button:has-text("Connect Home Assistant")');
    const ha = page.locator('.card', { hasText: 'Home Assistant to-do list' });
    await ha.locator('button:has-text("How to set this up")').click();
    await page.locator('.help-page h3#to-do-list-home-assistant').waitFor();
    await page.waitForFunction(() => { const r = document.querySelector('#to-do-list-home-assistant').getBoundingClientRect(); return r.top >= 0 && r.top < 200; });
    assert.equal(await page.locator('.help-toc a.active').innerText(), 'To-do list (Home Assistant)');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'help-home-assistant.png') });
    await nav('Settings');
    await page.click('.tab:has-text("Connections")');
    await ha.locator('label.field', { hasText: 'Home Assistant address' }).locator('input').fill(mock.haBase);
    await ha.locator('label.field', { hasText: 'Long-lived access token' }).locator('input').fill(mock.haToken);
    await ha.locator('button:has-text("Save & test")').click();
    await toast('Home Assistant works');
    await ha.locator('.pill:has-text("Connected")').waitFor();
    assert.equal(await ha.locator('select[aria-label="Home Assistant list"]').inputValue(), LIST, 'picked the shots list');
    if (SHOTS) await ha.screenshot({ path: path.join(SHOTS, 'home-assistant-settings.png') });
    // one list, both ways
    let items = await control('ha-items', { id: LIST });
    const names = items.map((i) => i.summary);
    for (const n of ['Charge camera batteries', 'Confirm time & spot with Nathan', 'Deliver gallery to Nathan', 'Arrange call w/ Nathan']) assert.ok(names.includes(n), `${n} in HA: ${names}`);
    await nav('To-do');
    await page.locator('.todo', { hasText: 'Finish editing S + R wedding' }).waitFor();
    assert.ok((await page.locator('.ha-state').innerText()).includes("KEV_BOT'S SHOTS!"));
    // checked off in the app -> completed in HA (a few seconds later)
    await page.locator('.todo', { hasText: 'Charge camera batteries' }).locator('input[type=checkbox]').click();
    await page.locator('.todo', { hasText: 'Charge camera batteries' }).waitFor({ state: 'detached' }); // moves to Done
    const charge = items.find((i) => i.summary === 'Charge camera batteries');
    for (let i = 0; i < 40 && (await control('ha-items', { id: LIST })).find((x) => x.uid === charge.uid).status !== 'completed'; i++) await page.waitForTimeout(250);
    assert.equal((await control('ha-items', { id: LIST })).find((x) => x.uid === charge.uid).status, 'completed');
    // added in Vikunja -> shows up after Sync now
    await control('ha-add', { id: LIST, item: { summary: 'Rent the 70-200 for Saturday' } });
    await page.click('.ha-state button:has-text("Sync now")');
    await page.locator('.todo', { hasText: 'Rent the 70-200 for Saturday' }).waitFor();
    // edit one in the app: notes and job
    await page.locator('.todo', { hasText: 'Arrange call w/ Nathan' }).locator('.todo-main').click();
    await (await fieldInput('Notes')).fill('Ask about the ring box');
    await (await fieldInput('Job')).selectOption({ index: 1 });
    await page.locator('.modal button:has-text("Done")').click();
    await page.locator('.todo', { hasText: 'Arrange call w/ Nathan' }).locator('.todo-job').waitFor();
    const [t] = await db("select notes, job_id from tasks where title = 'Arrange call w/ Nathan'");
    assert.equal(t.notes, 'Ask about the ring box');
    assert.ok(t.job_id);
    await page.click('.ha-state button:has-text("Sync now")');
    const callItem = async () => (await control('ha-items', { id: LIST })).find((i) => i.summary.startsWith('Arrange call'));
    for (let i = 0; i < 40 && !(await callItem()).description; i++) await page.waitForTimeout(250);
    const call = await callItem();
    assert.equal(call.description, 'Ask about the ring box');
    assert.equal(call.summary, 'Arrange call w/ Nathan', 'already names the client: no suffix');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'todo.png') });
  });

  await step('help page', async () => {
    await nav('Help & setup');
    await page.locator('.help-body h2#install').waitFor();
    // the version shows in the sidebar and on the Help page
    const { version } = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    assert.equal((await page.locator('.sidebar .app-version').textContent()).trim(), `Version ${version}`);
    assert.ok((await page.locator('.page-head').textContent()).includes(`version ${version}`));
    assert.ok(await page.locator('.help-toc a', { hasText: 'Running Documenso on your Proxmox server' }).count());
    await page.locator('.help-toc a', { hasText: 'Running Documenso on your Proxmox server' }).click();
    await page.waitForFunction(() => { const r = document.querySelector('#running-documenso-on-your-proxmox-server').getBoundingClientRect(); return r.top >= 0 && r.top < 200; });
    await page.locator('#running-documenso-on-your-proxmox-server ~ .code .copy-code').first().click();
    await toast('Copied');
    // links to the web go through the host (the system browser), not the app window
    const before = (await control('opened')).length;
    await page.locator('.help-body a[href^="https://github.com/documenso"]').first().click();
    await page.waitForTimeout(200);
    assert.ok(page.url().startsWith(bridge.url), 'stayed in the app');
    const opened = await control('opened');
    assert.ok(opened.length > before && /github\.com\/documenso/.test(opened.at(-1).target), JSON.stringify(opened.at(-1)));
    // Settings cards no longer carry their own copies of the steps
    await nav('Settings');
    await page.click('.tab:has-text("Connections")');
    assert.equal(await page.locator('details.steps').count(), 0);
  });

  await step('template editor', async () => {
    await nav('Contracts');
    await page.click('.tab:has-text("Templates")');
    await page.waitForSelector('.page-svg svg');
    await page.locator('.editor-form select').first().selectOption('wedding');
    await page.waitForTimeout(300);
    assert.match(await page.locator('.pages').innerText(), /WEDDING/i);
  });

  await step('data and backups', async () => {
    await nav('Settings');
    await page.click('.tab:has-text("Data & backups")');
    await page.click('button:has-text("Back up now")');
    await toast('Backed up');
    assert.ok(fs.readdirSync(path.join(dataDir, 'Backups')).length >= 1);
  });

  await step('app updates', async () => {
    // nothing new: Settings says so
    await nav('Settings');
    await page.click('.tab:has-text("Updates")');
    await page.click('.card:has(h3:text-is("Updates")) button:has-text("Check now")');
    await page.waitForSelector('text=You have the latest version.');
    assert.equal(await page.locator('.update-badge').count(), 0);
    // a new version: a background check installs it by itself, and the sidebar offers a restart
    await control('update', { available: { version: '9.9.9', notes: 'New: faster calendar' } });
    await page.evaluate(() => window.__kbsp.updater.check({ quiet: true }));
    await page.locator('.sidebar .update-badge button:has-text("Restart to update")').waitFor();
    await page.waitForSelector('.update-box >> text=New: faster calendar');
    assert.equal((await control('update')).installed, '9.9.9');
    // "What's new" opens the release page in the browser
    await page.click('.update-box button:has-text("What\'s new")');
    await page.waitForTimeout(200);
    assert.match((await control('opened')).at(-1).target, /github\.com\/kevismakingthings\/kbsp_studio\/releases\/tag\/v9\.9\.9/);
    // restart saves, closes the data folder (lock released), then relaunches
    await page.click('.update-box button:has-text("Restart now")');
    await page.waitForFunction(() => fetch('/__test/update').then((r) => r.json()).then((u) => u.relaunched === 1));
    await control('update', { available: null });
    await page.reload();
    await page.waitForSelector('.sidebar');
  });

  await step('photo library and card import', async () => {
    const [y, mo, d] = shootDate.split('-').map(Number);
    const yy = String(y).slice(2), mm = String(mo).padStart(2, '0'), dd = String(d).padStart(2, '0');
    fs.mkdirSync(path.join(photoRoot, String(y), `5. RODRIGO + SHOKO WEDDING (11.21.${yy})`, 'RAWS'), { recursive: true });
    await nav('Settings');
    await page.click('.tab:has-text("Photos")');
    await control('dialog', photoShots); // the folder above CLIENTS: its CLIENTS folder is used
    await page.locator('label.field', { hasText: 'Clients folder' }).locator('button:has-text("Choose…")').click();
    await toast('Using the CLIENTS folder');
    assert.equal(await page.locator('label.field', { hasText: 'Clients folder' }).locator('input').inputValue(), photoRoot);
    await control('dialog', personalRoot);
    await page.locator('label.field', { hasText: 'Personal photos' }).locator('button:has-text("Choose…")').click();
    await page.locator('label.field', { hasText: 'Personal photos' }).locator(`input[value="${personalRoot}"]`).waitFor();
    await page.click('.card button:has-text("Save")');
    await toast('Photo library saved');
    await page.locator('.card-head', { hasText: 'Photo library' }).locator('.pill', { hasText: 'Found' }).waitFor();
    assert.match(await page.locator('label.field-wide', { hasText: 'Folder name' }).innerText(), /2026\/5\. RODRIGO \+ SHOKO WEDDING \(11\.21\.26\)/);
    // Nathan's booked shoot gets the next number in its year, with RAWS / EDITS / DELIVER
    const folder = path.join(photoRoot, String(y), `6. NATHAN PROPOSAL (${mm}.${dd}.${yy})`);
    for (let i = 0; i < 50 && !fs.existsSync(path.join(folder, 'DELIVER')); i++) await page.waitForTimeout(100);
    for (const sub of ['RAWS', 'EDITS', 'DELIVER']) assert.ok(fs.existsSync(path.join(folder, sub)), sub);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'photo-settings.png'), fullPage: true });

    // a memory card: a personal walk in the morning, then Nathan's shoot (RAW+JPEG)
    const dcim = path.join(volumesDir, 'EOS_DIGITAL', 'DCIM', '100CANON');
    fs.mkdirSync(dcim, { recursive: true });
    const put = (name, size, h, m) => { const f = path.join(dcim, name); fs.writeFileSync(f, Buffer.alloc(size, 1)); const t = new Date(y, mo - 1, d, h, m); fs.utimesSync(f, t, t); };
    put('IMG_0001.JPG', 900, 9, 5);
    put('IMG_0002.JPG', 901, 9, 20);
    for (let i = 3; i <= 6; i++) for (const ext of ['CR3', 'JPG']) put(`IMG_000${i}.${ext}`, ext === 'CR3' ? 5000 + i : 1200 + i, 16, 30 + i);
    await page.locator('.banner-card', { hasText: 'EOS_DIGITAL' }).waitFor({ timeout: 10000 });
    await page.click('.banner-card button:has-text("Import photos")');
    const modal = page.locator('.modal', { hasText: 'Import from EOS_DIGITAL' });
    await modal.locator('.import-day').nth(1).waitFor();
    const groups = modal.locator('.import-day');
    assert.equal(await groups.count(), 2);
    assert.equal(await groups.nth(0).locator('select').inputValue(), '', 'the walk stays on the card');
    assert.match(await groups.nth(0).innerText(), /Stays on the card/);
    assert.match(await groups.nth(1).locator('select option:checked').innerText(), /★ Nathan Park/);
    await modal.locator('.import-summary', { hasText: '8 new files' }).waitFor();
    await modal.locator('label.check', { hasText: 'Leave JPEG twins' }).locator('input').check();
    await modal.locator('.import-summary', { hasText: '4 new files' }).waitFor();
    assert.match(await groups.nth(1).locator('.import-dest').innerText(), new RegExp(`${y}/6\\. NATHAN PROPOSAL \\(${mm}\\.${dd}\\.${yy}\\)/RAWS`));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'import-review.png') });
    await modal.locator('button:has-text("Import 4 files")').click();
    await modal.locator('.import-done', { hasText: '4 files copied' }).waitFor({ timeout: 15000 });
    await modal.locator('.banner', { hasText: "Don't format EOS_DIGITAL yet" }).waitFor(); // the walk and the JPEGs stayed on the card
    assert.deepEqual(fs.readdirSync(path.join(folder, 'RAWS')).sort(), ['IMG_0003.CR3', 'IMG_0004.CR3', 'IMG_0005.CR3', 'IMG_0006.CR3']);
    assert.ok(!fs.existsSync(personalRoot));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'import-done.png') });
    await modal.locator('button:has-text("Done")').click();

    // again, everything: the walk to the personal folder; card safe to format and ejected
    await page.click('.sidebar button:has-text("Import photos")');
    const m2 = page.locator('.modal', { hasText: 'Import from EOS_DIGITAL' });
    await m2.locator('.import-day').nth(1).waitFor();
    await m2.locator('.import-day').nth(0).locator('select').selectOption({ label: 'Personal photos → personal folder' });
    await m2.locator('.import-summary', { hasText: '6 new files' }).waitFor();
    await m2.locator('.import-day .pill', { hasText: '4 already imported' }).waitFor();
    await m2.locator('button:has-text("Import 6 files")').click();
    await m2.locator('.banner-good', { hasText: 'you can format it' }).waitFor({ timeout: 15000 });
    assert.deepEqual((await control('photo')).ejected, [path.join(volumesDir, 'EOS_DIGITAL')]);
    assert.deepEqual(fs.readdirSync(path.join(personalRoot, String(y), `${y}-${mm}-${dd}`)).sort(), ['IMG_0001.JPG', 'IMG_0002.JPG']);
    await m2.locator('button:has-text("Go to job")').click();

    // the job: moved to Editing, photo counts, folders open
    const card = page.locator('.card:has(.photo-counts)');
    await card.locator('.photo-counts', { hasText: '8' }).waitFor();
    assert.equal(await page.locator('select[aria-label="Stage"]').inputValue(), 'editing');
    await card.getByRole('button', { name: 'DELIVER', exact: true }).click();
    let opened = [];
    for (let i = 0; i < 20 && !opened.length; i++) { opened = (await control('photo')).opened; if (!opened.length) await page.waitForTimeout(100); }
    assert.deepEqual(opened, [path.join(folder, 'DELIVER')]);
    const open = await db(`SELECT id FROM tasks WHERE auto_key LIKE 'import:%' AND done_at IS NULL`);
    assert.equal(open.length, 0, 'no import to-do left open');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'job-photos.png') });
  });

  await step('sync and add a phone', async () => {
    const PASSWORD = SYNC_PASSWORD;
    {
      await nav('Settings');
      await page.click('.tab:has-text("Sync")');
      await (await fieldInput('Server address')).fill(syncUrl);
      await (await fieldInput('Server password')).fill(PASSWORD);
      await (await fieldInput('Name for this computer')).fill('Studio Mac');
      await page.locator('.main button', { hasText: /^Connect$/ }).click();
      await toast('Connected');
      await page.locator('.pill', { hasText: /^Synced/ }).first().waitFor({ timeout: 15000 });

      await page.click('button:has-text("Add a phone")');
      const shown = (await page.locator('.pairing-code').innerText()).replace(/\s/g, '');
      assert.match(shown, /^[A-Z0-9]{8}$/);
      assert.equal(await page.locator('.pairing canvas').count(), 1);

      // A phone (the shared core in node) pairs with the code shown and pulls everything.
      const host = nodeHost();
      const phone = new Session(host, await loadSql());
      await phone.start();
      await phone.setup({ dataDir: tmp('kbsp-e2e-phone-'), deviceName: 'Pixel' });
      const pctx = { host, store: phone.store, config: phone.config };
      const pclient = new SyncClient(pctx, { pushDelayMs: 10, pullEveryMs: 1e9 });
      await pclient.pair({ url: syncUrl, code: shown, deviceName: 'Pixel' });
      const [job] = await db("select j.id from jobs j join clients c on c.id = j.client_id where c.name = 'Nathan Park'");
      assert.ok(phone.store.get('jobs', job.id), 'the phone has the booking');
      await page.click('.pairing button:has-text("Done")');
      await page.locator('.sync-devices li', { hasText: 'Pixel' }).waitFor();

      // An edit on the phone reaches the desktop job page.
      phone.store.save('jobs', { ...phone.store.get('jobs', job.id), notes: 'Ring box in the left pocket' });
      await pclient.syncOnce();
      assert.equal(pclient.status.state, 'ok');
      await page.evaluate(() => window.__kbsp.sync.syncOnce());
      const [after] = await db(`select notes from jobs where id = '${job.id}'`);
      assert.equal(after.notes, 'Ring box in the left pocket');

      // Remove the phone: its next sync is refused.
      await page.locator('.sync-devices li', { hasText: 'Pixel' }).locator('button:has-text("Remove")').click();
      await page.click('.modal button:has-text("Remove")');
      await toast('Pixel removed');
      await pclient.syncOnce();
      assert.equal(pclient.status.state, 'disconnected');
      pclient.stop();
    }
  });

  await step('phone screens', async () => {
    ctxPhone = await browser.newContext({ ...devices['Pixel 7'] });
    phone = await ctxPhone.newPage();
    phone.on('pageerror', (e) => errors.push('phone: ' + e.message));
    phone.on('console', (m) => { if (m.type() === 'error') errors.push('phone: ' + m.text()); });
    phoneDb = (sql) => phone.evaluate((q) => window.__kbsp.session.store.all(q), sql);
    noOverflow = async (what) => {
      const [sw, w] = await phone.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);
      assert.ok(sw <= w, `${what}: page is ${sw}px wide on a ${w}px screen`);
      if (SHOTS) await phone.screenshot({ path: path.join(SHOTS, `phone-${what}.png`) });
    };
    tab = async (name) => { await phone.locator('.m-tabs button', { hasText: name }).click(); await phone.locator('.m-tabs button.active', { hasText: name }).waitFor(); };
    try {
      // first run: pair with a code from the desktop
      await phone.goto(phoneBridge.url + '/mobile.html');
      await phone.locator('.m-pair').waitFor();
      await noOverflow('pair');
      const { code } = await page.evaluate(() => window.__kbsp.sync.newPairingCode());
      await phone.getByLabel('Server address').fill(syncUrl);
      await phone.getByLabel('Pairing code').fill(code.slice(0, 4) + ' ' + code.slice(4).toLowerCase());
      await phone.getByRole('button', { name: 'Connect' }).click();

      // Today: Nathan's shoot, with directions
      await phone.locator('.m-tabs').waitFor({ timeout: 20000 });
      const shoot = phone.locator('.m-shoot', { hasText: 'Nathan Park' });
      await shoot.waitFor();
      await shoot.getByRole('button', { name: 'Directions' }).click();
      const opened = await phoneBridge.commands.opened;
      assert.ok(opened.some((o) => o.kind === 'url' && /google\.com\/maps.*Crystal/.test(o.target)), JSON.stringify(opened));
      await noOverflow('today');

      // the job: stage, a payment, a receipt
      await shoot.locator('.m-shoot-main').click();
      await phone.locator('.m-job').waitFor();
      await phone.getByLabel('Stage').selectOption('shot');
      await phone.getByRole('button', { name: 'Record payment' }).click();
      await phone.getByLabel('Amount').fill('120');
      await phone.getByLabel('Method').selectOption('Zelle');
      await phone.getByRole('button', { name: 'Save payment' }).click();
      await phone.locator('.m-payment', { hasText: '$120 Balance · Zelle' }).waitFor();
      await noOverflow('job');
      await phone.getByRole('button', { name: 'Back' }).click();

      // pipeline, calendar, messages
      await tab('Pipeline');
      await phone.locator('.m-row', { hasText: 'Nathan Park' }).first().waitFor();
      await noOverflow('pipeline');
      await tab('Calendar');
      await phone.locator('.m-day', { hasText: 'Nathan Park' }).first().waitFor();
      await noOverflow('calendar');
      await tab('Messages');
      await phone.locator('.m-row').first().click();
      await phone.locator('.m-msg').first().waitFor();
      await phone.getByRole('button', { name: 'Reply in Instagram' }).waitFor();
      await noOverflow('messages');
      await phone.getByRole('button', { name: 'Back' }).click();

      // a to-do and a new inquiry
      await tab('To-do');
      await phone.getByLabel('New to-do').fill('Pick up the ring box');
      await phone.getByRole('button', { name: 'Add' }).click();
      await phone.locator('.m-todo', { hasText: 'Pick up the ring box' }).waitFor();
      await noOverflow('todo');
      await phone.getByRole('button', { name: 'New inquiry' }).click();
      await phone.getByLabel('Name').fill('Ana Ruiz');
      await phone.getByLabel('Phone, email or @instagram').fill('@ana.ruiz');
      await phone.getByRole('button', { name: 'Add inquiry' }).click();
      await phone.locator('.m-job', { hasText: 'Ana Ruiz' }).waitFor();
      await noOverflow('new-inquiry');

      // everything reaches the desktop
      await phone.evaluate(() => window.__kbsp.sync.syncOnce());
      assert.deepEqual(await phoneDb('select count(*) as n from sync_outbox'), [{ n: 0 }], 'phone sent everything');
      await page.evaluate(() => window.__kbsp.sync.syncOnce());
      const [job] = await db("select j.stage from jobs j join clients c on c.id = j.client_id where c.name = 'Nathan Park' and j.type = 'proposal'");
      assert.equal(job.stage, 'shot');
      assert.equal((await db("select count(*) as n from payments where amount = 120 and kind = 'balance' and method = 'Zelle' and received_at is not null"))[0].n, 1);
      assert.equal((await db("select count(*) as n from tasks where title = 'Pick up the ring box'"))[0].n, 1);
      assert.equal((await db("select count(*) as n from clients where name = 'Ana Ruiz' and instagram = 'ana.ruiz'"))[0].n, 1);
    } catch (e) {
      await ctxPhone.close();
      throw e;
    }
  });

  await step('phone actions through the server', async () => {
    const mock = await control('mock');
    const syncBoth = async () => {
      await syncServer.worker.tick();
      await phone.evaluate(() => window.__kbsp.sync.syncOnce());
      await page.evaluate(() => window.__kbsp.sync.syncOnce());
    };
    // computer: hand both services over with the server password
    await nav('Settings');
    await page.click('.tab:has-text("Sync")');
    const card = page.locator('.card', { has: page.locator('.card-head h3', { hasText: 'Server services' }) });
    for (const [label, ok] of [['Instagram replies', 'Turn on'], ['E-signing', 'Turn on']]) {
      await card.getByRole('switch', { name: label }).click();
      await page.locator('.modal input[type=password]').fill(SYNC_PASSWORD);
      await page.locator(`.modal button:has-text("${ok}")`).click();
      await toast(`${label}: on`);
    }
    for (let i = 0; i < 40 && (await card.locator('.pill', { hasText: 'Running on the server' }).count()) < 2; i++) { await syncBoth(); await page.waitForTimeout(250); }
    assert.equal(await card.locator('.pill', { hasText: 'Running on the server' }).count(), 2);
    assert.equal(await card.locator('.banner').count(), 0, 'no stale-key or error banner');

    // a new person messages: it reaches the phone after one worker tick
    serverSkewMs += 3 * 60000; // the next worker tick is due a DM check
    await control('ig-dm', { username: 'mia.chen', text: 'Hello! Do you do engagement sessions?' });
    await syncServer.worker.tick();
    await phone.evaluate(() => window.__kbsp.sync.syncOnce());
    await phone.locator('.m-tabs').waitFor();
    await tab('Messages');
    const row = phone.locator('.m-row', { hasText: 'mia.chen' });
    await row.waitFor({ timeout: 15000 });
    await row.click();
    await phone.locator('.m-msg.theirs', { hasText: 'engagement sessions' }).waitFor();

    // reply from the phone: Sent, and the mock got it once
    await phone.getByLabel('Reply', { exact: true }).fill('Yes! When are you thinking?');
    await phone.getByRole('button', { name: 'Send', exact: true }).click();
    await phone.locator('.m-msg.mine', { hasText: 'Yes! When are you thinking?' }).waitFor(); // queued: the pending bubble
    // "Sent" shows on the bubble until the sent message itself arrives and replaces it
    for (let i = 0; i < 40; i++) {
      const [r] = await phoneDb("select status from service_requests where kind = 'ig_reply'");
      if (r && r.status === 'sent') break;
      assert.ok(i < 39, 'the reply was never sent: ' + JSON.stringify(r));
      await syncServer.worker.tick();
      await phone.evaluate(() => window.__kbsp.sync.syncOnce());
      await phone.waitForTimeout(250);
    }
    await phone.locator('.m-msg.mine', { hasText: 'Yes! When are you thinking?' }).waitFor();
    await syncServer.worker.tick();
    assert.equal((await control('ig-sent')).filter((m) => m.text === 'Yes! When are you thinking?').length, 1, 'the reply went out exactly once');
    await noOverflow('thread');

    // a new inquiry made on the phone with an email: create, check, change the price, send by email
    await phone.getByRole('button', { name: 'Back' }).click();
    await tab('To-do');
    await phone.getByRole('button', { name: 'New inquiry' }).click();
    await phone.getByLabel('Name').fill('Mia Chen');
    await phone.getByLabel('Phone, email or @instagram').fill('mia.chen@example.com');
    await phone.getByRole('button', { name: 'Add inquiry' }).click();
    await phone.locator('.m-job', { hasText: 'Mia Chen' }).waitFor();
    await phone.getByRole('button', { name: 'Create contract' }).click();
    await phone.locator('.m-contract-check').waitFor();
    const price = phone.getByLabel('Price').first();
    await price.fill('777');
    await price.blur();
    await phone.getByLabel('Email', { exact: true }).waitFor();
    assert.equal(await phone.getByLabel('Email', { exact: true }).inputValue(), 'mia.chen@example.com');
    await noOverflow('contract-check');
    await phone.getByRole('button', { name: 'Send for signature' }).click();
    await phone.locator('.m-job').waitFor();
    for (let i = 0; i < 40 && !(await phone.getByText('Sent to mia.chen@example.com').count()); i++) {
      await syncServer.worker.tick();
      await phone.evaluate(() => window.__kbsp.sync.syncOnce());
      await phone.waitForTimeout(250);
    }
    await phone.getByText('Sent to mia.chen@example.com').waitFor({ timeout: 15000 });
    await noOverflow('job-sent');
    const got = Buffer.from(bridge.mocks.state.documenso.lastFile.bytes);
    assert.equal(bridge.mocks.state.documenso.lastDistribute.meta.distributionMethod, 'EMAIL');
    assert.deepEqual(bridge.mocks.state.documenso.lastPayload.recipients.map((r) => r.email), ['mia.chen@example.com']);

    // the computer's next sync leaves the sent PDF in that job's folder, byte for byte
    await syncBoth();
    await syncServer.worker.tick(); // a send is never repeated, however many ticks follow
    const miaEnvelopes = [...bridge.mocks.state.documenso.envelopes.values()].filter((e) => e.recipients.some((r) => r.email === 'mia.chen@example.com'));
    assert.equal(miaEnvelopes.length, 1, 'the contract went out exactly once');
    assert.equal(bridge.mocks.state.documenso.lastDistribute.envelopeId, miaEnvelopes[0].id);
    const [miaRow] = await db("select c.esign_id, c.data from contracts c join jobs j on j.id = c.job_id join clients cl on cl.id = j.client_id where cl.name = 'Mia Chen'");
    assert.equal(miaRow.esign_id, miaEnvelopes[0].id, 'the contract carries the envelope id');
    const sentData = typeof miaRow.data === 'string' ? JSON.parse(miaRow.data) : miaRow.data;
    assert.equal(String(sentData.lineItems[0].price), '777', 'the price changed on the phone is what was sent');
    const sel = "select c.id, c.pdf_path, c.sent_copy_on_server from contracts c join jobs j on j.id = c.job_id join clients cl on cl.id = j.client_id where cl.name = 'Mia Chen'";
    let [mine] = await db(sel);
    // one sync round (syncBoth above) brings the flag in; the copy is fetched right after it
    for (let i = 0; i < 60 && !(mine && mine.pdf_path); i++) { await page.waitForTimeout(250); [mine] = await db(sel); }
    assert.ok(mine && mine.pdf_path, 'the sent contract is in the job folder: ' + JSON.stringify(mine));
    assert.equal(mine.sent_copy_on_server, 0);
    assert.match(mine.pdf_path, /Mia Chen/i);
    const onDisk = fs.readFileSync(path.join(dataDir, mine.pdf_path));
    assert.ok(Buffer.compare(onDisk, got) === 0, 'the PDF in the folder equals the bytes the Documenso mock received');

    // Instagram replies off on the computer: removed from the server, the phone says how to turn it on
    await nav('Settings');
    await page.click('.tab:has-text("Sync")');
    await card.getByRole('switch', { name: 'Instagram replies' }).click();
    await page.locator('.modal input[type=password]').fill(SYNC_PASSWORD);
    await page.locator('.modal button:has-text("Turn off")').click();
    await toast('Instagram replies: off');
    await tab('Messages');
    await phone.locator('.m-row', { hasText: 'mia.chen' }).click();
    for (let i = 0; i < 40 && !(await phone.getByText('Turn on Instagram replies in Settings → Sync on the computer to reply from here.', { exact: true }).count()); i++) { await syncBoth(); await phone.waitForTimeout(250); }
    await phone.getByText('Turn on Instagram replies in Settings → Sync on the computer to reply from here.', { exact: true }).waitFor({ timeout: 15000 });
    await noOverflow('thread-off');
  });

  await step('persists across restart', async () => {
    await page.evaluate(() => window.__kbsp.session.close());
    await page.reload();
    await page.waitForSelector('.sidebar');
    const [n] = await db('select count(*) as n from jobs');
    assert.equal(n.n, 4); // Nathan's booking, the inquiry from Instagram, Ana's and Mia's inquiries from the phone
    const [m] = await db('select count(*) as n from ig_messages');
    assert.equal(m.n, 5); // plus Mia's message and our reply, from the server
  });

  const real = errors.filter((e) => !/favicon|Failed to load resource: the server responded with a status of 404/.test(e));
  assert.deepEqual(real, [], 'no console errors');
} catch (e) {
  failed = true;
  console.error(e);
} finally {
  console.log(steps.join('\n'));
  if (errors.length) console.log('console errors:\n  ' + errors.join('\n  '));
  await ctxPhone?.close().catch(() => {});
  await browser.close();
  await bridge.close();
  await phoneBridge.close();
  await syncServer.close();
}
console.log(failed ? '\nE2E FAILED' : `\nE2E passed (${steps.length} steps)`);
process.exit(failed ? 1 : 0);
