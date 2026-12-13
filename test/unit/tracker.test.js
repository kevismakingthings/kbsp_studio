import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import {
  syncTracker, trackerFor, autoTrackerStep, startTracker, stopTracker, testTracker, saveTrackerKey, trackerStatus,
  trackerUrl, newTrackerCode,
} from '../../src/core/integrations/tracker.js';
import { syncJob } from '../../src/core/automation.js';
import { saveReceipt } from '../../src/core/receipt.js';
import { createContract } from '../../src/core/contracts.js';
import { addDays, today } from '../../src/core/util.js';

// A stand-in for the tracker API (kev-bot.me repo, cloudflare/tracker-api).
const KEY = 'test-tracker-key';
let server, base;
const pages = new Map();
const files = new Map(); // '<code>/<name>' -> { bytes, type, name, sha256 }
const calls = [];
let oldService = false; // true: a tracker API from before files (file routes answer 404)
const refuse = new Set(); // '<code>/<name>' the service answers 413 for (over 20 MB)
test.before(async () => {
  server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks);
    const body = raw.toString('utf8');
    calls.push(`${req.method} ${req.url}`);
    const send = (status, j) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'missing or wrong key' });
    const l = req.url.match(/^\/track\/([a-z0-9]+)\/files$/);
    if (l && !oldService && req.method === 'GET') {
      const out = {};
      for (const [k, v] of files) if (k.startsWith(`${l[1]}/`)) out[k.slice(l[1].length + 1)] = v.sha256;
      return send(200, { code: l[1], files: out });
    }
    const f = req.url.match(/^\/track\/([a-z0-9]+)\/files\/([a-z_]+)$/);
    if (f && !oldService) {
      const key = `${f[1]}/${f[2]}`;
      if (req.method === 'PUT' && refuse.has(key)) return send(413, { error: 'the file is over 20 MB' });
      if (req.method === 'PUT') { files.set(key, { bytes: new Uint8Array(raw), type: req.headers['content-type'], name: req.headers['x-file-name'], sha256: crypto.createHash('sha256').update(raw).digest('hex') }); return send(200, { code: f[1], name: f[2], size: raw.length }); }
      if (req.method === 'DELETE') return send(200, { deleted: files.delete(key) });
      return send(405, { error: 'method not allowed' });
    }
    const m = req.url.match(/^\/track(?:\/([a-z0-9]+))?$/);
    if (!m) return send(404, { error: 'not found' });
    if (!m[1] && req.method === 'GET') return send(200, { trackers: [...pages.keys()].map((code) => ({ code })) });
    if (req.method === 'PUT') { pages.set(m[1], JSON.parse(body)); return send(200, { code: m[1] }); }
    if (req.method === 'DELETE') {
      for (const k of [...files.keys()]) if (k.startsWith(`${m[1]}/`)) files.delete(k);
      const had = pages.delete(m[1]);
      return had ? send(200, { deleted: true }) : send(404, { error: 'not found' });
    }
    return send(405, { error: 'method not allowed' });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }));

async function setup({ key = KEY } = {}) {
  const SQL = await loadSql();
  const host = nodeHost();
  await host.configSet({ endpoints: { trackerApi: base, trackerPage: 'https://kev-bot.me/track' } });
  const session = new Session(host, SQL);
  await session.start();
  await session.setup({ dataDir: tmpDir() });
  const ctx = { host, store: session.store, config: session.config };
  if (key) await saveTrackerKey(ctx, key);
  const st = ctx.store;
  const client = st.save('clients', { name: 'Sam Rivera', partner_name: 'Alex' });
  const job = st.save('jobs', {
    client_id: client.id, type: 'wedding', stage: 'inquiry', shoot_date: addDays(today(), 60),
    start_time: '15:30', coverage_minutes: 390, location_name: 'The Ranch',
  });
  return { ctx, st, client, job };
}

test('tracker: codes and links', () => {
  const c = newTrackerCode();
  assert.match(c, /^[a-hj-km-np-z2-9]{10}$/);
  assert.notEqual(c, newTrackerCode());
});

test('tracker: what the page shows', async () => {
  const { ctx, st, job } = await setup();
  assert.equal(trackerFor(st, st.get('jobs', job.id)), null, 'no page until one is made');
  const code = startTracker(st, job.id);
  assert.equal(trackerUrl(ctx, code), `https://kev-bot.me/track/${code}/`);
  const t = trackerFor(st, st.get('jobs', job.id));
  assert.equal(t.name, 'Sam Rivera & Alex');
  assert.equal(t.shoot, 'wedding');
  assert.equal(t.time, '3:30 – 10:00 PM');
  assert.equal(t.location, 'The Ranch');
  assert.equal(t.step, 'inquiry');

  const step = (patch) => { st.patch('jobs', job.id, patch); return autoTrackerStep(st, st.get('jobs', job.id)); };
  assert.equal(step({ stage: 'quoted' }), 'quote');
  assert.equal(step({ stage: 'contract_sent' }), 'contract');
  assert.equal(step({ stage: 'booked', quoted_total: 1000 }), 'planning', 'balance not due yet');
  const bal = st.save('payments', { job_id: job.id, kind: 'balance', amount: 1000, due_on: addDays(today(), 5) });
  assert.equal(step({}), 'final_payment', 'balance due within a week');
  st.patch('payments', bal.id, { due_on: addDays(today(), 30) });
  assert.equal(step({}), 'planning');
  assert.equal(step({ shoot_date: addDays(today(), 3) }), 'final_payment', 'the shoot is close and the balance is unpaid');
  st.patch('payments', bal.id, { received_at: new Date().toISOString() });
  assert.equal(step({}), 'shoot', 'paid in full: the shoot day is next');
  assert.equal(step({ stage: 'shot' }), 'editing');
  assert.equal(step({ stage: 'editing' }), 'editing');
  assert.equal(step({ stage: 'delivered' }), 'gallery');
  assert.equal(step({ stage: 'review_asked' }), 'review');
  assert.equal(step({ reviewed_at: new Date().toISOString() }), 'complete');
  assert.equal(step({ stage: 'closed' }), 'complete');
  assert.equal(step({ stage: 'lost' }), null);

  st.patch('jobs', job.id, {
    stage: 'booked', tracker_step: 'planning', gallery_url: 'https://gallery.example/x', delivery_due: '2027-07-15',
    tracker_links: { planning: 'https://forms.example/q', deposit: 'javascript:alert(1)' }, tracker_notes: { planning: '  Due soon  ', quote: '' },
  });
  const u = trackerFor(st, st.get('jobs', job.id));
  assert.equal(u.step, 'planning', 'set by hand');
  assert.deepEqual(u.links, { planning: 'https://forms.example/q', gallery: 'https://gallery.example/x' }, 'only web links');
  assert.deepEqual(u.notes, { planning: 'Due soon' });
  assert.equal(u.gallery_by, 'July 15');
});

test('tracker: sync sends changes only, and takes pages down', async () => {
  pages.clear();
  const { ctx, st, job } = await setup();
  const code = startTracker(st, job.id);
  assert.equal((await trackerStatus(ctx)).connected, true);
  assert.equal(await testTracker(ctx), 0);

  calls.length = 0;
  assert.deepEqual(await syncTracker(ctx), { saved: 1, removed: 0, uploaded: 0, deleted: 0 });
  assert.equal(pages.get(code).step, 'inquiry');
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 0, uploaded: 0, deleted: 0 }, 'nothing changed');

  st.patch('jobs', job.id, { stage: 'quoted' });
  syncJob(st, job.id);
  assert.deepEqual(await syncTracker(ctx), { saved: 1, removed: 0, uploaded: 0, deleted: 0 });
  assert.equal(pages.get(code).step, 'quote');

  st.patch('jobs', job.id, { stage: 'lost' });
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 1, uploaded: 0, deleted: 0 }, 'lost: page down');
  assert.equal(pages.has(code), false);

  st.patch('jobs', job.id, { stage: 'quoted' });
  await syncTracker(ctx);
  assert.equal(pages.has(code), true, 'back up');
  stopTracker(st, job.id);
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 1, uploaded: 0, deleted: 0 });
  assert.equal(pages.size, 0);

  // a deleted job's page comes down too
  const code2 = startTracker(st, job.id);
  await syncTracker(ctx);
  st.remove('jobs', job.id);
  await syncTracker(ctx);
  assert.equal(pages.has(code2), false);
});

test('tracker: a wrong key is reported', async () => {
  const { ctx, st, job } = await setup({ key: 'nope' });
  startTracker(st, job.id);
  await assert.rejects(syncTracker(ctx), /didn't accept the key/);
  await assert.rejects(testTracker(ctx), /didn't accept the key/);
});

// ---------- receipts and the signed contract ----------
const sha = async (bytes) => Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex');
const putCalls = (code) => calls.filter((c) => c.startsWith(`PUT /track/${code}/files/`));

// A booked job with a received retainer and balance (receipts made) and a signed contract (copy kept).
async function withPaperwork() {
  pages.clear(); files.clear(); refuse.clear(); oldService = false;
  const s = await setup();
  const { ctx, st, job } = s;
  st.patch('jobs', job.id, { stage: 'booked' });
  const dep = st.save('payments', { job_id: job.id, kind: 'retainer', amount: 500, method: 'zelle', received_at: '2026-12-01T18:00:00.000Z' });
  const bal = st.save('payments', { job_id: job.id, kind: 'balance', amount: 1500, method: 'zelle', received_at: '2026-12-10T18:00:00.000Z' });
  await saveReceipt(ctx.host, st, dep.id);
  await saveReceipt(ctx.host, st, bal.id);
  const c = createContract(st, st.get('jobs', job.id));
  const signedRel = 'Clients/SIGNED_CONTRACT.pdf';
  const signedBytes = new Uint8Array([37, 80, 68, 70, 9, 8, 7]);
  await ctx.host.write(signedRel, signedBytes);
  st.patch('contracts', c.id, { status: 'signed', signed_at: '2026-12-02T18:00:00.000Z', signed_pdf_path: signedRel });
  const code = startTracker(st, job.id);
  return { ...s, dep, bal, contract: c, code, signedBytes };
}

test('tracker: receipts and the signed contract reach the page', async () => {
  const { ctx, st, dep, bal, code, signedBytes } = await withPaperwork();
  const r = await syncTracker(ctx);
  assert.deepEqual([r.saved, r.uploaded, r.deleted], [1, 3, 0]);
  const depBytes = await ctx.host.read(st.get('payments', dep.id).receipt_path);
  const balBytes = await ctx.host.read(st.get('payments', bal.id).receipt_path);
  assert.deepEqual(files.get(`${code}/deposit_receipt`).bytes, depBytes);
  assert.deepEqual(files.get(`${code}/final_receipt`).bytes, balBytes);
  assert.deepEqual(files.get(`${code}/signed_contract`).bytes, signedBytes);
  assert.equal(files.get(`${code}/deposit_receipt`).type, 'application/pdf');
  assert.match(files.get(`${code}/deposit_receipt`).name, /_RECEIPT_.*_RETAINER\.pdf$/);
  const v = async (b) => (await sha(b)).slice(0, 8);
  assert.deepEqual(pages.get(code).docs, {
    deposit: `${base}/track/${code}/files/deposit_receipt?v=${await v(depBytes)}`,
    final_payment: `${base}/track/${code}/files/final_receipt?v=${await v(balBytes)}`,
    contract: `${base}/track/${code}/files/signed_contract?v=${await v(signedBytes)}`,
  });
  // files go up before the page links to them
  const order = calls.filter((c) => c.includes(`/track/${code}`));
  assert.ok(order.indexOf(`PUT /track/${code}`) > order.indexOf(`PUT /track/${code}/files/signed_contract`));
});

test('tracker: remade receipt is uploaded again', async () => {
  const { ctx, st, dep, code } = await withPaperwork();
  await syncTracker(ctx);
  calls.length = 0;
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 0, uploaded: 0, deleted: 0 }, 'unchanged files are not sent again');
  const before = pages.get(code).docs.deposit;
  await ctx.host.write(st.get('payments', dep.id).receipt_path, new Uint8Array([37, 80, 68, 70, 1, 1, 1]));
  const r = await syncTracker(ctx);
  assert.deepEqual([r.saved, r.uploaded], [1, 1]);
  assert.deepEqual(putCalls(code), [`PUT /track/${code}/files/deposit_receipt`]);
  assert.deepEqual(files.get(`${code}/deposit_receipt`).bytes, new Uint8Array([37, 80, 68, 70, 1, 1, 1]));
  assert.notEqual(pages.get(code).docs.deposit, before, 'a new ?v= so the old copy is never shown');
});

test('tracker: a file not on this computer is left alone', async () => {
  const { ctx, st, dep, bal, code } = await withPaperwork();
  // the balance receipt was made on another computer: not here, and not uploaded yet
  st.patch('payments', bal.id, { receipt_path: 'Elsewhere/NOT_HERE.pdf' });
  await syncTracker(ctx);
  assert.equal(files.has(`${code}/final_receipt`), false);
  assert.equal(pages.get(code).docs.final_payment, undefined);
  // the deposit receipt was uploaded, then its copy here went missing: it stays on the page
  const link = pages.get(code).docs.deposit;
  await ctx.host.remove(st.get('payments', dep.id).receipt_path);
  calls.length = 0;
  await syncTracker(ctx);
  assert.equal(files.has(`${code}/deposit_receipt`), true);
  assert.equal(pages.get(code).docs.deposit, link);
  assert.equal(calls.some((c) => c.startsWith('DELETE')), false);
});

test('tracker: files go when no longer wanted', async () => {
  const { ctx, st, bal, contract, code } = await withPaperwork();
  await syncTracker(ctx);
  calls.length = 0;
  st.patch('contracts', contract.id, { status: 'void' });
  st.remove('payments', bal.id);
  const r = await syncTracker(ctx);
  assert.deepEqual([r.saved, r.deleted], [1, 2]);
  assert.deepEqual(Object.keys(pages.get(code).docs), ['deposit']);
  assert.equal(files.has(`${code}/signed_contract`), false);
  assert.equal(files.has(`${code}/final_receipt`), false);
  const save = calls.indexOf(`PUT /track/${code}`);
  assert.ok(save >= 0 && calls.indexOf(`DELETE /track/${code}/files/signed_contract`) > save, 'the page stops linking first');
  // the page coming down takes its files
  stopTracker(st, st.get('contracts', contract.id).job_id);
  await syncTracker(ctx);
  assert.equal([...files.keys()].some((k) => k.startsWith(`${code}/`)), false);
});

test('tracker: an old service still updates pages', async () => {
  const { ctx, code } = await withPaperwork();
  oldService = true;
  await syncTracker(ctx);
  assert.equal(pages.get(code).step !== undefined, true, 'the page was saved');
  assert.equal(pages.get(code).docs, undefined);
  assert.equal((await trackerStatus(ctx)).lastError, 'Update the tracker service (see the README) to show receipts and signed contracts.');
  oldService = false;
  await syncTracker(ctx);
  assert.equal(Object.keys(pages.get(code).docs).length, 3, 'once updated, the files go up');
  assert.equal((await trackerStatus(ctx)).lastError, null);
});

test('tracker: the service, not the synced record, says what is up', async () => {
  const { ctx, code } = await withPaperwork();
  await syncTracker(ctx);
  // another computer took it down (or it was lost): this computer's record still says it is up
  files.delete(`${code}/deposit_receipt`);
  const r = await syncTracker(ctx);
  assert.equal(r.uploaded, 1, 'sent again');
  assert.equal(files.has(`${code}/deposit_receipt`), true);
  assert.match(pages.get(code).docs.deposit, /deposit_receipt\?v=/);
});

test('tracker: one file that can\'t go up doesn\'t stop the pages', async () => {
  const { ctx, st, client, code } = await withPaperwork();
  const other = st.save('jobs', { client_id: client.id, type: 'engagement', stage: 'quoted', shoot_date: addDays(today(), 30) });
  const code2 = startTracker(st, other.id);
  refuse.add(`${code}/deposit_receipt`);
  const r = await syncTracker(ctx);
  assert.equal(r.saved, 2, 'both pages saved');
  assert.equal(pages.get(code2).step, 'quote');
  assert.deepEqual(Object.keys(pages.get(code).docs).sort(), ['contract', 'final_payment'], 'never links to what isn\'t up');
  assert.match((await trackerStatus(ctx)).lastError, /Sam Rivera.*deposit receipt.*over 20 MB/);
  refuse.clear();
  await syncTracker(ctx);
  assert.ok(pages.get(code).docs.deposit, 'goes up once it can');
  assert.equal((await trackerStatus(ctx)).lastError, null);
});

test('tracker: a sync asked for while one runs waits for it', async () => {
  const { ctx, st, job, code } = await withPaperwork();
  const first = syncTracker(ctx);
  stopTracker(st, job.id); // taken down while the first sync is still uploading
  const second = syncTracker(ctx);
  await Promise.all([first, second]);
  assert.equal(pages.has(code), false, 'the page came down');
  assert.equal([...files.keys()].some((k) => k.startsWith(`${code}/`)), false, 'with its files');
});
