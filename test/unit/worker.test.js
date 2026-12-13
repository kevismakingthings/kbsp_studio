import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { startMockApis } from '../support/mock-apis.js';
import { createSyncServer } from '../../server/app.js';
import { createWorker } from '../../server/worker.js';
import { SyncClient } from '../../src/core/sync/client.js';
import { queueRequest, requestView } from '../../src/core/requests.js';
import { serverServices, serverChecksDms } from '../../src/core/services.js';
import { serviceSecrets, localFingerprint } from '../../src/core/serverkeys.js';
import { connectInstagram } from '../../src/core/integrations/instagram.js';
import { syncInstagramMessages } from '../../src/core/integrations/igmessages.js';
import { documenso } from '../../src/core/integrations/documenso.js';
import { createContract } from '../../src/core/contracts.js';
import { syncJob } from '../../src/core/automation.js';
import { addDays, today } from '../../src/core/util.js';

const PASSWORD = 'correct horse battery';
const HOUR = 3600000;
const WINDOW = 'Instagram only allows replies within 24 hours of their last message. Reply in the Instagram app instead.';

let mock, SQL;
test.before(async () => { mock = await startMockApis(); SQL = await loadSql(); });
test.after(async () => { await mock.close(); });
// closed after each test, passed or not (an open server would keep the run from ending)
const open = [];
test.afterEach(async () => { while (open.length) await open.pop()().catch(() => {}); });

async function device(name) {
  const host = nodeHost();
  await host.configSet({ endpoints: mock.endpoints });
  const session = new Session(host, SQL);
  await session.start();
  await session.setup({ dataDir: tmpDir(), deviceName: name });
  const ctx = { host, store: session.store, config: session.config };
  const client = new SyncClient(ctx, { pushDelayMs: 10, pullEveryMs: 100000 });
  return { ctx, store: session.store, client };
}

// A sync server, a computer, a paired phone and the worker wired to the server by hand.
async function studio({ now, endpoints = mock.endpoints } = {}) {
  const dm = mock.state.dm;
  dm.convs.length = 0; dm.sent.length = 0; dm.messaging = true; dm.expand = true;
  const srv = createSyncServer({ dbPath: path.join(tmpDir('kbsp-sync-'), 'sync.db'), adminPassword: PASSWORD });
  const url = await srv.listen(0, '127.0.0.1');
  const desk = await device('Mac');
  await desk.client.connect({ url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await device('Pixel');
  await phone.client.pair({ url, code: (await desk.client.newPairingCode()).code, deviceName: 'Pixel' });
  const dir = tmpDir('kbsp-worker-');
  const worker = await createWorker({ dir, SQL, endpoints, ...(now ? { now } : {}) });
  const creds = await (await fetch(url + '/pair', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: (await desk.client.newPairingCode()).code, name: 'KBSP Sync server' }) })).json();
  await worker.setCredentials(creds);
  let closed = false;
  const done = async () => { if (closed) return; closed = true; await worker.stop(); await srv.close(); };
  open.push(done);
  return { srv, url, desk, phone, worker, dir, done };
}

// Instagram connected on the computer, a thread with someone who wrote `ago` ms ago, on the phone too.
async function withThread(s, { username = 'nate.k', ago = HOUR } = {}) {
  mock.state.dm.incoming(username, 'Are you free Saturday?', { at: Date.now() - ago });
  await connectInstagram(s.desk.ctx, mock.state.fb.token);
  await syncInstagramMessages(s.desk.ctx, { notify: false });
  await s.desk.client.syncOnce();
  await s.phone.client.syncOnce();
  return s.phone.store.list('ig_threads', { where: { username } })[0];
}

// A contract on the computer, Documenso connected there, all synced.
async function withContract(s) {
  const { store } = s.desk;
  const png = fs.readFileSync(new URL('../support/signature.txt', import.meta.url), 'utf8').trim();
  store.setSetting('business', { ...store.getSetting('business'), signatureImage: png });
  const client = store.save('clients', { name: 'Nathan', email: 'nathan@example.com' });
  const pkg = store.list('packages').find((p) => p.type === 'proposal');
  const job = store.save('jobs', { client_id: client.id, type: 'proposal', stage: 'quoted', shoot_date: addDays(today(), 5), start_time: '16:30', coverage_minutes: 60, location_name: 'Bolsa Chica', package_id: pkg.id });
  syncJob(store, job.id);
  const c = createContract(store, store.get('jobs', job.id), 'proposal');
  await documenso.saveConfig(s.desk.ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  await s.desk.client.syncOnce();
  return c;
}

// Forwards to the mock APIs, but drops the connection after passing on a POST (the answer is lost).
async function lossyProxy() {
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const r = await fetch(mock.base + req.url, { method: req.method, headers: { 'content-type': req.headers['content-type'] || 'application/json' }, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
    if (req.method === 'POST') return req.socket.destroy();
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(Buffer.from(await r.arrayBuffer()));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  open.push(() => new Promise((r) => { srv.closeAllConnections?.(); srv.close(r); }));
  return `http://127.0.0.1:${srv.address().port}`;
}

const handOver = async (s, name) => s.worker.setService(name, await serviceSecrets(s.desk.ctx, name));

test('phone reply is sent once and comes back as sent', async () => {
  const s = await studio();
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Yes! Sunset is 4:48.' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const after = s.phone.store.get('service_requests', req.id);
  assert.equal(after.status, 'sent');
  assert.ok(after.result.messageId);
  assert.ok(after.done_at);
  assert.equal(requestView(s.phone.store, after).label, 'Sent');
  assert.deepEqual(mock.state.dm.sent.map((m) => m.text), ['Yes! Sunset is 4:48.']);
  assert.ok(s.phone.store.list('ig_messages', { where: { thread_id: th.id } }).some((m) => m.from_me && m.text === 'Yes! Sunset is 4:48.'), 'the reply shows in the thread');
  await s.worker.tick();
  await s.worker.tick();
  assert.equal(mock.state.dm.sent.length, 1);
  await s.done();
});

test('phone clock ahead never sends twice', async () => {
  const s = await studio();
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  s.phone.store.clock = () => Date.now() + 4 * 60000;
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'From the future' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.worker.tick();
  assert.equal(mock.state.dm.sent.length, 1);
  await s.phone.client.syncOnce();
  assert.equal(s.phone.store.get('service_requests', req.id).status, 'sent');
  await s.worker.tick();
  assert.equal(mock.state.dm.sent.length, 1);
  await s.done();
});

test('interrupted send becomes unknown', async () => {
  const s = await studio();
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Lost in the restart' });
  await s.phone.client.syncOnce();
  // the worker pulled it and marked it sending, then the container stopped
  const ctx = s.worker.ctx;
  await new SyncClient(ctx).syncOnce();
  ctx.store.patch('service_requests', req.id, { status: 'sending' });
  // rows the worker can't make sense of don't hold up the rest
  const odd = [
    ctx.store.save('service_requests', { kind: 'esign_send', payload: { contract_id: { not: 'an id' } }, status: 'sending' }),
    ctx.store.save('service_requests', { kind: 'esign_send', payload: null, status: 'sending' }),
  ];
  await new SyncClient(ctx).syncOnce();
  await s.worker.stop();

  const again = await createWorker({ dir: s.dir, SQL, endpoints: mock.endpoints });
  open.push(() => again.stop());
  assert.equal(again.ctx.store.get('service_requests', req.id).status, 'sending');
  await again.start(s.url);
  await again.tick();
  await s.phone.client.syncOnce();
  const after = s.phone.store.get('service_requests', req.id);
  assert.equal(after.status, 'unknown');
  assert.equal(after.error, 'May have been sent: check Instagram before trying again.');
  assert.equal(requestView(s.phone.store, after).label, 'May have been sent: check Instagram before trying again.');
  for (const o of odd) {
    const r = s.phone.store.get('service_requests', o.id);
    assert.deepEqual([r.status, r.error], ['unknown', 'May have been sent: check Documenso before trying again.']);
  }
  assert.equal(mock.state.dm.sent.length, 0);
  await again.stop();
  await s.done();
});

test('window closed while queued', async () => {
  const s = await studio();
  const th = await withThread(s, { username: 'maya.r', ago: 25 * HOUR });
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Sorry, just saw this!' });
  await s.phone.client.syncOnce();
  mock.state.fb.calls.length = 0;
  await s.worker.tick();
  assert.ok(mock.state.fb.calls.some((c) => /\/conversations$/.test(c)), 'a fresh DM check first');
  await s.phone.client.syncOnce();
  const after = s.phone.store.get('service_requests', req.id);
  assert.equal(after.status, 'failed');
  assert.equal(after.error, WINDOW);
  assert.equal(requestView(s.phone.store, after).label, `Not sent: ${WINDOW}`);
  assert.equal(mock.state.dm.sent.length, 0);
  await s.done();
});

test('service off fails at once', async () => {
  const s = await studio();
  await s.worker.start(s.url);
  const a = queueRequest(s.phone.store, 'ig_reply', { thread_id: 'th_x', text: 'hi' });
  const b = queueRequest(s.phone.store, 'esign_send', { contract_id: 'c_x', email: 'a@b.co', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const ra = s.phone.store.get('service_requests', a.id), rb = s.phone.store.get('service_requests', b.id);
  assert.deepEqual([ra.status, ra.error], ['failed', 'Turn on Instagram replies in Settings → Sync on the computer.']);
  assert.deepEqual([rb.status, rb.error], ['failed', 'Turn on E-signing in Settings → Sync on the computer.']);
  assert.deepEqual(serverServices(s.phone.store), { instagram: { on: false }, esign: { on: false } });
  await s.done();
});

test('contract sent with the exact bytes kept on the server', async () => {
  const s = await studio();
  const c = await withContract(s);
  const { store } = s.desk;
  await handOver(s, 'esign');
  // a synced address pointing elsewhere is not used
  store.setSetting('integration.documenso', { ...store.getSetting('integration.documenso'), baseUrl: 'http://127.0.0.1:9' });
  await s.desk.client.syncOnce();
  await s.worker.start(s.url);
  await s.phone.client.syncOnce();
  const req = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r = s.phone.store.get('service_requests', req.id);
  assert.equal(r.status, 'sent', r.error);
  assert.match(r.result.link, /^https:\/\/sign\.test\/sign\//);
  const copy = s.worker.sentCopy(c.id);
  assert.equal(copy.fileName, 'KBSP_CONTRACT_NATHAN_PROPOSAL.pdf');
  assert.deepEqual(Buffer.from(copy.bytes), Buffer.from(mock.state.documenso.lastFile.bytes));
  const onPhone = s.phone.store.get('contracts', c.id);
  assert.equal(onPhone.sent_copy_on_server, 1);
  assert.equal(onPhone.pdf_path, null);
  assert.equal(onPhone.esign_link, r.result.link);
  assert.equal(s.worker.sentCopy('../secrets'), null);
  const svc = serverServices(s.phone.store).esign;
  assert.deepEqual([svc.on, svc.provider, svc.baseUrl, svc.fingerprint], [true, 'documenso', mock.documensoBase, await localFingerprint(s.desk.ctx, 'esign')]);
  // a computer fetched it and cleared the flag: the server lets its copy go
  await s.desk.client.syncOnce();
  store.patch('contracts', c.id, { sent_copy_on_server: 0, pdf_path: 'Clients/x.pdf' });
  await s.desk.client.syncOnce();
  await s.worker.tick();
  assert.equal(s.worker.sentCopy(c.id), null);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'files', 'contracts')), []);
  await s.done();
});

test('new DMs arrive with checkedAt written', async () => {
  let t = Date.now();
  const s = await studio({ now: () => t });
  await withThread(s);
  await handOver(s, 'instagram');
  mock.state.dm.incoming('sam.photo', 'Do you shoot elopements?');
  await s.worker.start(s.url);
  await s.phone.client.syncOnce();
  const sam = s.phone.store.list('ig_threads', { where: { username: 'sam.photo' } })[0];
  assert.equal(sam.last_text, 'Do you shoot elopements?');
  const ig = serverServices(s.phone.store).instagram;
  assert.equal(ig.on, true);
  assert.ok(ig.checkedAt && ig.since);
  assert.equal(ig.lastError, null);
  assert.equal(ig.fingerprint, await localFingerprint(s.desk.ctx, 'instagram'));
  assert.equal(serverChecksDms(s.phone.store), true);
  assert.ok(!JSON.stringify(s.phone.store.getSetting('server.services')).includes(mock.state.fb.token), 'no key in synced data');
  // not again within two minutes; again after
  mock.state.fb.calls.length = 0;
  t += 60000;
  await s.worker.tick();
  assert.ok(!mock.state.fb.calls.some((c) => /\/conversations$/.test(c)));
  t += 61000;
  await s.worker.tick();
  assert.ok(mock.state.fb.calls.some((c) => /\/conversations$/.test(c)));
  await s.phone.client.syncOnce();
  assert.equal(serverServices(s.phone.store).instagram.checkedAt, new Date(t).toISOString());
  // the token stops working: the error is shown, and the check isn't marked fresh
  mock.state.fb.revoked = true;
  t += 121000;
  await s.worker.tick();
  mock.state.fb.revoked = false;
  await s.phone.client.syncOnce();
  const bad = serverServices(s.phone.store).instagram;
  assert.match(bad.lastError, /stopped working/);
  assert.equal(bad.checkedAt, new Date(t - 121000).toISOString());
  await s.done();
});

test('keys handed over are used and removed', async () => {
  const s = await studio();
  const th = await withThread(s);
  await assert.rejects(s.worker.setService('instagram', { secrets: { 'sync-token': 'x' }, settings: {} }), /instagram_token/);
  await assert.rejects(s.worker.setService('esign', { secrets: { documenso_api_token: 'x' }, settings: { provider: 'documenso' } }), /address/);
  await assert.rejects(s.worker.setService('photos', { secrets: {}, settings: {} }), /Unknown service/);
  await handOver(s, 'instagram');
  const secrets = () => JSON.parse(fs.readFileSync(path.join(s.dir, 'secrets.json'), 'utf8'));
  const services = () => JSON.parse(fs.readFileSync(path.join(s.dir, 'services.json'), 'utf8'));
  assert.ok(secrets().instagram_token);
  assert.equal(services().instagram.on, true);
  assert.equal((fs.statSync(path.join(s.dir, 'secrets.json')).mode & 0o777).toString(8), '600');
  await s.worker.start(s.url);
  const first = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'With the key' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  assert.equal(mock.state.dm.sent.length, 1);

  await s.worker.removeService('instagram');
  assert.equal(secrets().instagram_token, undefined);
  assert.equal(services().instagram.on, false);
  const second = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Without it' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  assert.equal(s.phone.store.get('service_requests', first.id).status, 'sent');
  const r = s.phone.store.get('service_requests', second.id);
  assert.deepEqual([r.status, r.error], ['failed', 'Turn on Instagram replies in Settings → Sync on the computer.']);
  assert.equal(mock.state.dm.sent.length, 1);
  assert.deepEqual(serverServices(s.phone.store).instagram, { on: false });
  assert.equal(await s.worker.credentials().then((c) => !!c.token && c.deviceId.startsWith('dev_')), true);
  await s.done();
});

test('a sent copy that can\'t be kept: contract sent, not flagged as waiting on the server', async () => {
  const s = await studio();
  const c = await withContract(s);
  await handOver(s, 'esign');
  fs.mkdirSync(path.join(s.dir, 'files'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'files', 'contracts'), 'in the way');
  await s.worker.start(s.url);
  await s.phone.client.syncOnce();
  const req = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: false });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  assert.equal(s.phone.store.get('service_requests', req.id).status, 'sent');
  const onPhone = s.phone.store.get('contracts', c.id);
  assert.ok(!onPhone.sent_copy_on_server, 'no copy waiting on the server');
  assert.equal(onPhone.pdf_path, c.pdf_path ?? null);
  assert.equal(onPhone.esign_status, 'sent');
  assert.ok(onPhone.esign_link);
  assert.equal(s.worker.sentCopy(c.id), null);
  assert.match(serverServices(s.phone.store).esign.lastError, /^Couldn't keep the sent contract on the server: /);
  await s.done();
});

test('reply whose answer is lost becomes unknown, never sent again', async () => {
  const proxy = await lossyProxy();
  const s = await studio({ endpoints: { ...mock.endpoints, facebookGraph: `${proxy}/fb/v27.0` } });
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Did this go?' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r = s.phone.store.get('service_requests', req.id);
  assert.deepEqual([r.status, r.error], ['unknown', 'May have been sent: check Instagram before trying again.']);
  assert.deepEqual(mock.state.dm.sent.map((m) => m.text), ['Did this go?'], 'Instagram got it once');
  await s.done();
});

test('contract send that loses the connection becomes unknown', async () => {
  const s = await studio();
  const c = await withContract(s);
  const drop = http.createServer((req) => req.socket.destroy());
  await new Promise((r) => drop.listen(0, '127.0.0.1', r));
  open.push(() => new Promise((r) => { drop.closeAllConnections?.(); drop.close(r); }));
  await s.worker.setService('esign', { secrets: { documenso_api_token: mock.state.documenso.token }, settings: { provider: 'documenso', baseUrl: `http://127.0.0.1:${drop.address().port}` } });
  await s.worker.start(s.url);
  const req = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r = s.phone.store.get('service_requests', req.id);
  assert.deepEqual([r.status, r.error], ['unknown', 'May have been sent: check Documenso before trying again.']);
  // an answer that is an error stays "failed"
  await s.worker.setService('esign', { secrets: { documenso_api_token: 'api_WRONG' }, settings: { provider: 'documenso', baseUrl: mock.documensoBase } });
  const again = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true, retry_of: req.id });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r2 = s.phone.store.get('service_requests', again.id);
  assert.equal(r2.status, 'failed');
  assert.match(r2.error, /token was not accepted/);
  await s.done();
});

test('a contract that is no longer a draft is never sent again', async () => {
  const s = await studio();
  const c = await withContract(s);
  await s.worker.setService('esign', { secrets: { documenso_api_token: mock.state.documenso.token }, settings: { provider: 'documenso', baseUrl: mock.documensoBase } });
  await s.worker.start(s.url);
  s.desk.store.patch('contracts', c.id, { status: 'sent' });
  await s.desk.client.syncOnce();
  await s.phone.client.syncOnce();
  const before = mock.state.documenso.lastFile;
  const req = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r = s.phone.store.get('service_requests', req.id);
  assert.deepEqual([r.status, r.error], ['failed', 'This contract was already sent.']);
  assert.equal(mock.state.documenso.lastFile, before);
  await s.done();
});

test('offline: the sending mark is not pushed, so the request goes back to queued and nothing is sent', async () => {
  const s = await studio();
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const { host, store } = s.worker.ctx;
  const real = host.http;
  let offline = true;
  host.http = async (req) => {
    if (offline && /\/push$/.test(req.url) && req.json.records.some((x) => x.table === 'service_requests')) throw Object.assign(new Error('Network error: connection refused'), { noResponse: true });
    return real(req);
  };
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Once the signal is back' });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  assert.equal(store.get('service_requests', req.id).status, 'queued');
  assert.equal(mock.state.dm.sent.length, 0);
  offline = false;
  await s.worker.tick();
  await s.phone.client.syncOnce();
  assert.equal(s.phone.store.get('service_requests', req.id).status, 'sent');
  assert.equal(mock.state.dm.sent.length, 1);
  await s.done();
});

test('a pushed request wakes the worker', async () => {
  const dm = mock.state.dm;
  dm.convs.length = 0; dm.sent.length = 0; dm.messaging = true; dm.expand = true;
  const srv = createSyncServer({ dbPath: path.join(tmpDir('kbsp-sync-'), 'sync.db'), adminPassword: PASSWORD, worker: { SQL, endpoints: mock.endpoints } });
  const url = await srv.listen(0, '127.0.0.1');
  open.push(() => srv.close());
  const desk = await device('Mac');
  await desk.client.connect({ url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await device('Pixel');
  await phone.client.pair({ url, code: (await desk.client.newPairingCode()).code, deviceName: 'Pixel' });
  const s = { desk, phone };
  const th = await withThread(s);
  const res = await fetch(url + '/services/instagram', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${await desk.ctx.host.secretGet('sync-token')}` }, body: JSON.stringify({ password: PASSWORD, ...(await serviceSecrets(desk.ctx, 'instagram')) }) });
  assert.equal(res.status, 200);
  const req = queueRequest(phone.store, 'ig_reply', { thread_id: th.id, text: 'Woken up' });
  await phone.client.syncOnce();
  const until = Date.now() + 2000;
  while (Date.now() < until && phone.store.get('service_requests', req.id).status !== 'sent') {
    await new Promise((r) => setTimeout(r, 100));
    await phone.client.syncOnce();
  }
  assert.equal(phone.store.get('service_requests', req.id).status, 'sent');
  assert.deepEqual(mock.state.dm.sent.map((m) => m.text), ['Woken up']);
});

test('a server in UTC uses the time zone the computer handed over', async () => {
  const { execFile } = await import('node:child_process');
  const script = new URL('../support/worker-zone.js', import.meta.url).pathname;
  const stdout = await new Promise((resolve, reject) => {
    execFile(process.execPath, [script], { env: { ...process.env, TZ: 'UTC' }, timeout: 30000 }, (e, out, err) => (e ? reject(new Error(err || e.message)) : resolve(out)));
  });
  const r = JSON.parse(stdout.trim().split('\n').pop());
  assert.deepEqual(r.start, { tz: 'UTC', zone: 'UTC', date: '2026-12-14' });
  assert.deepEqual(r.bogus, { tz: 'UTC', zone: 'UTC' }, 'a zone that is not real is not applied');
  assert.deepEqual(r.handed, { tz: 'America/Los_Angeles', zone: 'America/Los_Angeles', date: '2026-12-13' });
  assert.equal(r.documensoZone, 'America/Los_Angeles');
  assert.deepEqual(r.restart, { tz: 'America/Los_Angeles', zone: 'America/Los_Angeles', date: '2026-12-13' });
});

test('a contract the service took but whose answer can\'t be read is "may have been sent"', async () => {
  const s = await studio();
  const c = await withContract(s);
  await handOver(s, 'esign');
  await s.worker.start(s.url);
  const { host } = s.worker.ctx;
  const realHttp = host.http;
  // distribute goes through, then the answer is garbled (a proxy's error page, say)
  host.http = async (req) => {
    const r = await realHttp(req);
    if (req.method === 'POST' && /\/envelope\/distribute$/.test(req.url)) return { ...r, text: '<html>', json: () => null };
    return r;
  };
  await s.phone.client.syncOnce();
  const req = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const r = s.phone.store.get('service_requests', req.id);
  assert.deepEqual([r.status, r.error], ['unknown', 'May have been sent: check Documenso before trying again.']);
  await s.done();
});

test('a send whose "sent" mark can\'t be written is never "not sent"', async () => {
  const s = await studio();
  const th = await withThread(s);
  await handOver(s, 'instagram');
  await s.worker.start(s.url);
  const { store } = s.worker.ctx;
  const realPatch = store.patch.bind(store);
  let broke = false;
  store.patch = (table, id, fields) => {
    if (table === 'service_requests' && fields && fields.status === 'sent') { broke = true; throw new Error('disk full'); }
    return realPatch(table, id, fields);
  };
  await s.phone.client.syncOnce();
  const req = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'Went out' });
  await s.phone.client.syncOnce();
  const logged = console.error;
  console.error = () => {};
  try { await s.worker.tick(); } finally { console.error = logged; }
  await s.phone.client.syncOnce();
  assert.ok(broke, 'the sent mark was attempted');
  const r = s.phone.store.get('service_requests', req.id);
  assert.notEqual(r.status, 'failed');
  assert.deepEqual(mock.state.dm.sent.map((m) => m.text), ['Went out']);
  await s.done();
});

test('a send that went out but whose bookkeeping fails is "may have been sent", never "not sent"', async () => {
  const s = await studio();
  const th = await withThread(s);
  const c = await withContract(s);
  await handOver(s, 'instagram');
  await handOver(s, 'esign');
  await s.worker.start(s.url);
  const { host, store } = s.worker.ctx;
  // the service answers OK, then the next write to the database fails
  const realHttp = host.http, realBatch = store.batch.bind(store);
  let answered = false;
  host.http = async (req) => {
    const r = await realHttp(req);
    if (req.method === 'POST' && /\/messages(\?|$)|\/envelope\/distribute$/.test(req.url)) answered = true;
    return r;
  };
  store.batch = (fn) => {
    if (answered) { answered = false; throw new Error('database is locked'); }
    return realBatch(fn);
  };
  await s.phone.client.syncOnce();
  const a = queueRequest(s.phone.store, 'ig_reply', { thread_id: th.id, text: 'It went' });
  const b = queueRequest(s.phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await s.phone.client.syncOnce();
  await s.worker.tick();
  await s.phone.client.syncOnce();
  const ra = s.phone.store.get('service_requests', a.id), rb = s.phone.store.get('service_requests', b.id);
  assert.deepEqual([ra.status, ra.error], ['unknown', 'May have been sent: check Instagram before trying again.']);
  assert.deepEqual([rb.status, rb.error], ['unknown', 'May have been sent: check Documenso before trying again.']);
  assert.deepEqual(mock.state.dm.sent.map((m) => m.text), ['It went']);
  assert.equal(mock.state.documenso.lastPayload.externalId, c.id);
  await s.done();
});
