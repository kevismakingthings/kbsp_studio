import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openSession } from '../support/fixtures.js';
import { syncJob, needsYou, jobMoney, parseDeliveryDays, monthStats } from '../../src/core/automation.js';
import { createContract, saveContractPdf, setContractStatus, renderContractPdf, contractDataFromJob } from '../../src/core/contracts.js';
import { saveReceipt } from '../../src/core/receipt.js';
import { paymentsCsv, jobsCsv, parseCsv, importSocialCsv, csvCell } from '../../src/core/csv.js';
import { importEditorBackup } from '../../src/core/importEditor.js';
import { getBusiness } from '../../src/core/seed.js';
import { addDays, today } from '../../src/core/util.js';

async function proposalJob(store, shoot = addDays(today(), 10)) {
  const pkg = store.list('packages').find((p) => p.type === 'proposal');
  const client = store.save('clients', { name: 'Nathan', partner_name: 'Ava', source: 'Instagram' });
  const job = store.save('jobs', { client_id: client.id, type: 'proposal', stage: 'inquiry', shoot_date: shoot, start_time: '16:30', location_name: 'Bolsa Chica', package_id: pkg.id });
  return { client, job: syncJob(store, job.id) };
}

test('full booking flow: contract -> sent -> signed + retainer -> booked -> shot -> delivered', async () => {
  const { store, host, dir } = await openSession();
  const { job } = await proposalJob(store);
  assert.equal(job.posting_permission, 'hold');

  const c = createContract(store, job, 'proposal');
  assert.equal(c.data.fields.client_name, 'Nathan');
  assert.equal(c.data.fields.partner_name, 'Ava');
  assert.equal(c.data.lineItems[0].price, '300');

  const { rel } = await saveContractPdf(host, store, c.id, { markSent: true });
  assert.match(rel, /^Clients\/Nathan\/\d{4}-\d{2}-\d{2} Proposal\/KBSP_CONTRACT_NATHAN_PROPOSAL\.pdf$/);
  const pdf = fs.readFileSync(path.join(dir, rel));
  assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
  assert.equal(store.get('jobs', job.id).stage, 'contract_sent');

  // payment schedule from the contract: 40% of 300
  const pays = store.list('payments', { where: { job_id: job.id } });
  assert.deepEqual(pays.map((p) => [p.kind, p.amount]).sort(), [['balance', 180], ['retainer', 120]]);
  assert.equal(pays.find((p) => p.kind === 'balance').due_on, job.shoot_date);

  setContractStatus(store, c.id, 'signed');
  assert.equal(store.get('jobs', job.id).stage, 'contract_sent', 'not booked until the retainer is in');
  store.patch('payments', `pay-retainer-${job.id}`, { received_at: today(), method: 'Zelle' });
  syncJob(store, job.id);
  const booked = store.get('jobs', job.id);
  assert.equal(booked.stage, 'booked');
  assert.equal(booked.delivery_due, addDays(job.shoot_date, 7));
  const cal = store.list('calendar_items', { where: { job_id: job.id } }).map((i) => i.title).sort();
  assert.deepEqual(cal, ['Gallery due: Nathan', 'Nathan · Proposal', 'Sneak peeks: Nathan']);
  assert.ok(store.list('tasks', { where: { job_id: job.id } }).some((t) => /Confirm time/.test(t.title)));
  assert.deepEqual(jobMoney(store, booked), { ...jobMoney(store, booked), total: 300, paid: 120, outstanding: 180 });

  const rr = await saveReceipt(host, store, `pay-retainer-${job.id}`);
  assert.ok(fs.existsSync(path.join(dir, rr)));

  // shoot date passes
  syncJob(store, job.id, { today: addDays(job.shoot_date, 1) });
  assert.equal(store.get('jobs', job.id).stage, 'shot');
  store.patch('jobs', job.id, { delivered_at: new Date().toISOString(), gallery_url: 'https://gallery.example/n' });
  syncJob(store, job.id);
  assert.equal(store.get('jobs', job.id).stage, 'delivered');
  assert.equal(store.list('calendar_items', { where: { job_id: job.id, kind: 'gallery_due' } }).length, 0);
  assert.ok(store.list('tasks', { where: { job_id: job.id } }).find((t) => t.auto_key.startsWith('deliver:')).done_at);
});

test('needs-you list: unsigned contracts, payments due, inquiries, galleries', async () => {
  const { store, host } = await openSession();
  const { job } = await proposalJob(store, addDays(today(), 2));
  const c = createContract(store, job, 'proposal');
  await saveContractPdf(host, store, c.id, { markSent: true });
  store.patch('contracts', c.id, { sent_at: new Date(Date.now() - 5 * 86400000).toISOString() });
  const old = store.save('clients', { name: 'Ava F.' });
  store.save('jobs', { client_id: old.id, type: 'family', stage: 'inquiry', created_at: new Date(Date.now() - 2 * 86400000).toISOString() });
  const items = needsYou(store);
  const texts = items.map((i) => i.text);
  assert.ok(texts.some((t) => /Nathan contract unsigned 5d/.test(t)), texts.join('\n'));
  assert.ok(texts.some((t) => /Nathan retainer \$120/.test(t)), texts.join('\n'));
  assert.ok(texts.some((t) => /Ava F\. inquiry waiting/.test(t)), texts.join('\n'));
  assert.ok(texts.some((t) => /Instagram: log followers/.test(t)));
});

test('delivery text parsing', () => {
  assert.equal(parseDeliveryDays('~1 week'), 7);
  assert.equal(parseDeliveryDays('6-8 weeks'), 56);
  assert.equal(parseDeliveryDays('10 days'), 10);
  assert.equal(parseDeliveryDays('48 hours'), 2);
  assert.equal(parseDeliveryDays('soon'), null);
});

test('contract PDF has signature anchors on the last page and can stamp a signature', async () => {
  const { store } = await openSession();
  const { job } = await proposalJob(store);
  const data = contractDataFromJob(store, job, 'wedding');
  const png = fs.readFileSync(new URL('../support/signature.txt', import.meta.url), 'utf8').trim();
  const out = renderContractPdf(data, getBusiness(store), { stamp: { signatureImage: png, date: '2026-12-09' } });
  const names = out.anchors.map((a) => a.name).sort();
  assert.deepEqual(names, ['client_date', 'client_signature', 'photographer_date', 'photographer_signature']);
  const last = Math.max(...out.anchors.map((a) => a.page));
  assert.equal(last, out.pages.length);
  for (const a of out.anchors) { assert.ok(a.x > 0 && a.y > 0 && a.x + a.w < 612 && a.y + a.h < 792, JSON.stringify(a)); }
  assert.equal(out.fileName, 'KBSP_CONTRACT_NATHAN_WEDDING.pdf');
});

test('every built-in template lays out', async () => {
  const { store } = await openSession();
  const { job } = await proposalJob(store);
  for (const t of store.list('templates')) {
    const out = renderContractPdf(contractDataFromJob(store, job, t.id), getBusiness(store));
    assert.ok(out.pages.length >= 2 && out.pages.length <= 4, `${t.id}: ${out.pages.length} pages`);
  }
});

test('CSV export and social CSV import', async () => {
  const { store } = await openSession();
  const { job } = await proposalJob(store);
  store.save('payments', { job_id: job.id, kind: 'retainer', amount: 120, method: 'Venmo', received_at: '2026-11-02T10:00:00Z', note: '=cmd' });
  const csv = paymentsCsv(store, { year: 2026 });
  const rows = parseCsv(csv);
  assert.deepEqual(rows[0].slice(0, 3), ['Date received', 'Client', 'Job']);
  assert.equal(rows[1][1], 'Nathan');
  assert.equal(rows[1][8], "'=cmd");
  assert.ok(jobsCsv(store).includes('Nathan'));
  assert.equal(csvCell('a,"b"'), '"a,""b"""');

  const r1 = importSocialCsv(store, 'Date,Followers,Reach,Profile visits\n2026-12-01,2400,1200,80\n12/02/2026,"2,431",1300,90\n');
  assert.deepEqual(r1, { kind: 'daily stats', added: 2, updated: 0 });
  assert.equal(store.list('social_snapshots', { order: 'date' })[1].followers, 2431);
  const r2 = importSocialCsv(store, 'Post ID,Permalink,Publish time,Post type,Description,Views,Likes,Saves\n1,https://instagram.com/p/x,2026-12-03 10:00,Reel,Biscuit!,5400,320,41\n');
  assert.equal(r2.added, 1);
  assert.equal(store.list('social_posts')[0].views, 5400);
});

test('imports a Contract Editor backup once', async () => {
  const { store } = await openSession();
  const backup = {
    app: 'kbsp-contract-editor', version: 1, exportedAt: '2026-12-06T00:00:00Z',
    settings: { ownerName: 'Alex Rivera', businessName: 'kev_bot’s shots! photography' },
    templates: [],
    contracts: [{
      id: 'c1', templateId: 'proposal', status: 'signed', createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
      template: { id: 'proposal', name: 'Proposal', title: 'PROPOSAL PHOTOGRAPHY CONTRACT', eventRows: [], lineItems: [], clauses: [] },
      fields: { client_name: 'Nathan', partner_name: 'Ava', shoot_date: '2026-12-08', shoot_time: '13:30', location: 'Bolsa Chica' },
      vars: {}, lineItems: [{ desc: 'x', amount: '', price: '300' }], retainerPct: 40,
    }],
  };
  const r = importEditorBackup(store, backup);
  assert.deepEqual(r, { clients: 1, jobs: 1, contracts: 1, templates: 0, skipped: 0 });
  assert.equal(importEditorBackup(store, backup).skipped, 1);
  const job = store.list('jobs')[0];
  assert.equal(job.shoot_date, '2026-12-08');
  assert.equal(store.list('contracts')[0].status, 'signed');
  assert.throws(() => importEditorBackup(store, { app: 'other' }));
});

test('month stats', async () => {
  const { store } = await openSession();
  const { job } = await proposalJob(store, today());
  const c = createContract(store, job, 'proposal');
  setContractStatus(store, c.id, 'signed');
  store.patch('payments', `pay-retainer-${job.id}`, { received_at: new Date().toISOString() });
  syncJob(store, job.id);
  const s = monthStats(store);
  assert.equal(s.booked, 300);
  assert.equal(s.paid, 120);
});
