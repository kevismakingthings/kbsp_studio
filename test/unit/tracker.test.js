import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import {
  syncTracker, trackerFor, autoTrackerStep, startTracker, stopTracker, testTracker, saveTrackerKey, trackerStatus,
  trackerUrl, newTrackerCode,
} from '../../src/core/integrations/tracker.js';
import { syncJob } from '../../src/core/automation.js';
import { addDays, today } from '../../src/core/util.js';

// A stand-in for the tracker API (kev-bot.me repo, cloudflare/tracker-api).
const KEY = 'test-tracker-key';
let server, base;
const pages = new Map();
const calls = [];
test.before(async () => {
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push(`${req.method} ${req.url}`);
    const send = (status, j) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
    if (req.headers.authorization !== `Bearer ${KEY}`) return send(401, { error: 'missing or wrong key' });
    const m = req.url.match(/^\/track(?:\/([a-z0-9]+))?$/);
    if (!m) return send(404, { error: 'not found' });
    if (!m[1] && req.method === 'GET') return send(200, { trackers: [...pages.keys()].map((code) => ({ code })) });
    if (req.method === 'PUT') { pages.set(m[1], JSON.parse(body)); return send(200, { code: m[1] }); }
    if (req.method === 'DELETE') { const had = pages.delete(m[1]); return had ? send(200, { deleted: true }) : send(404, { error: 'not found' }); }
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
  assert.deepEqual(await syncTracker(ctx), { saved: 1, removed: 0 });
  assert.equal(pages.get(code).step, 'inquiry');
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 0 }, 'nothing changed');

  st.patch('jobs', job.id, { stage: 'quoted' });
  syncJob(st, job.id);
  assert.deepEqual(await syncTracker(ctx), { saved: 1, removed: 0 });
  assert.equal(pages.get(code).step, 'quote');

  st.patch('jobs', job.id, { stage: 'lost' });
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 1 }, 'lost: page down');
  assert.equal(pages.has(code), false);

  st.patch('jobs', job.id, { stage: 'quoted' });
  await syncTracker(ctx);
  assert.equal(pages.has(code), true, 'back up');
  stopTracker(st, job.id);
  assert.deepEqual(await syncTracker(ctx), { saved: 0, removed: 1 });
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
