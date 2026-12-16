import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { createSyncServer } from '../../server/app.js';
import { SyncClient } from '../../src/core/sync/client.js';
import { pendingChanges } from '../../src/core/sync/local.js';
import fs from 'node:fs';
import { startMockApis } from '../support/mock-apis.js';
import { fetchSentCopies } from '../../src/core/sync/files.js';
import { serverServices } from '../../src/core/services.js';
import { serviceSecrets, localFingerprint } from '../../src/core/serverkeys.js';
import { connectInstagram } from '../../src/core/integrations/instagram.js';
import { documenso } from '../../src/core/integrations/documenso.js';
import { checkAllPending } from '../../src/core/integrations/esign.js';
import { createContract, contractFileName } from '../../src/core/contracts.js';
import { getBusiness } from '../../src/core/seed.js';
import { queueRequest } from '../../src/core/requests.js';
import { syncJob } from '../../src/core/automation.js';
import { jobFolder } from '../../src/core/datafolder.js';
import { addDays, today } from '../../src/core/util.js';

const PASSWORD = 'correct horse battery';

async function device(name) {
  const host = nodeHost();
  let calls = 0, failFrom = Infinity;
  const http = host.http.bind(host);
  host.http = async (req) => { calls++; if (calls >= failFrom) throw new Error('Network error: connection refused'); return http(req); };
  const session = new Session(host, await loadSql());
  await session.start();
  await session.setup({ dataDir: tmpDir(), deviceName: name });
  const ctx = { host, store: session.store, config: session.config };
  const client = new SyncClient(ctx, { pushDelayMs: 10, pullEveryMs: 100000 });
  return { ctx, store: session.store, client, net: { calls: () => calls, failAfter: (n) => { failFrom = calls + n + 1; }, heal: () => { failFrom = Infinity; } } };
}

async function server(dbPath = path.join(tmpDir('kbsp-sync-'), 'sync.db'), port = 0) {
  const srv = createSyncServer({ dbPath, adminPassword: PASSWORD });
  const url = await srv.listen(port, '127.0.0.1');
  return { srv, url, dbPath, port: Number(new URL(url).port) };
}

async function pairPhone(desk, url) {
  const phone = await device('Pixel');
  const { code } = await desk.client.newPairingCode();
  await phone.client.pair({ url, code, deviceName: 'Pixel' });
  return phone;
}

test('desktop uploads everything on connect; phone pairs and pulls everything', async () => {
  const s = await server();
  const desk = await device('Mac');
  const c = desk.store.save('clients', { name: 'Nathan Park', tags: ['ig'] });
  desk.store.save('jobs', { client_id: c.id, type: 'proposal', stage: 'booked', shoot_date: '2026-12-17' });
  assert.equal(SyncClient.configured(desk.ctx), false);
  await assert.rejects(() => desk.client.connect({ url: s.url, password: 'wrong', deviceName: 'Mac' }), /Wrong password/);
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  assert.equal(SyncClient.configured(desk.ctx), true);
  assert.equal((await desk.ctx.host.configGet()).sync.url, s.url);
  assert.ok(await desk.ctx.host.secretGet('sync-token'));
  assert.equal(pendingChanges(desk.store).length, 0);
  assert.equal(desk.client.status.state, 'ok');

  const phone = await pairPhone(desk, s.url);
  assert.equal(phone.store.get('clients', c.id).name, 'Nathan Park');
  assert.deepEqual(phone.store.get('clients', c.id).tags, ['ig']);
  assert.equal(phone.store.list('jobs')[0].stage, 'booked');
  assert.equal(pendingChanges(phone.store).length, 0, 'pulled records are not sent back');
  assert.deepEqual((await desk.client.devices()).map((d) => d.name).sort(), ['Mac', 'Pixel']);
  await s.srv.close();
});

test('concurrent edits converge', async () => {
  const s = await server();
  const desk = await device('Mac');
  const j = desk.store.save('jobs', { type: 'wedding', stage: 'booked', notes: 'start' });
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  phone.store.patch('jobs', j.id, { notes: 'phone' }); // offline at the park
  await new Promise((r) => setTimeout(r, 15));
  desk.store.patch('jobs', j.id, { notes: 'desk', stage: 'shot' }); // later, on the Mac
  await phone.client.syncOnce();
  await desk.client.syncOnce();
  await phone.client.syncOnce();
  assert.equal(desk.store.get('jobs', j.id).notes, 'desk');
  assert.equal(phone.store.get('jobs', j.id).notes, 'desk');
  assert.equal(phone.store.get('jobs', j.id).stage, 'shot');
  // a delete on one side reaches the other
  phone.store.remove('jobs', j.id);
  await phone.client.syncOnce();
  await desk.client.syncOnce();
  assert.equal(desk.store.get('jobs', j.id), null);
  await s.srv.close();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(s.dbPath);
  assert.ok(db.prepare('SELECT record FROM history WHERE id = ?').all(j.id).some((h) => JSON.parse(h.record).data.notes === 'phone'), 'the phone edit is in history');
  db.close();
});

test('clock offset is corrected', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  const TWO_H = 2 * 3600 * 1000;
  phone.store.clock = () => Date.now() + TWO_H; // the phone's clock is set 2 hours fast (e.g. by hand)
  const early = phone.store.save('clients', { name: 'Written offline with the wrong clock' });
  assert.ok(Date.parse(early.updated_at) > Date.now() + TWO_H - 60000);
  await phone.client.syncOnce(); // refused (409), learns the offset, re-stamps and sends
  const later = phone.store.save('clients', { name: 'Ana' });
  assert.ok(Math.abs(Date.parse(later.updated_at) - Date.now()) < 60000, 'new stamps follow the server clock');
  await phone.client.syncOnce();
  await desk.client.syncOnce();
  const onDesk = desk.store.get('clients', early.id);
  assert.ok(onDesk && Math.abs(Date.parse(onDesk.updated_at) - Date.now()) < 60000, 'records waiting to be sent were re-stamped');
  await s.srv.close();
});

test('revoked token stops sync', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  const phoneId = (await desk.client.devices()).find((d) => d.name === 'Pixel').deviceId;
  await desk.client.revoke(phoneId);
  phone.store.save('clients', { name: 'After removal' });
  await phone.client.syncOnce();
  assert.equal(phone.client.status.state, 'disconnected');
  assert.match(phone.client.status.error, /This device was removed/);
  const n = phone.net.calls();
  await phone.client.syncOnce();
  assert.equal(phone.net.calls(), n, 'no more requests');
  assert.ok(phone.store.save('clients', { name: 'Still saves' }).id);
  await s.srv.close();
});

test('large first sync is paged and resumes', async () => {
  const s = await server();
  const desk = await device('Mac');
  desk.store.batch(() => { for (let i = 0; i < 1200; i++) desk.store.save('clients', { name: 'C' + i }); });
  const before = pendingChanges(desk.store, { limit: 5000 }).length; // the clients and the app's starter data
  assert.ok(before >= 1200);
  desk.net.failAfter(2); // POST /devices, first push; then the network drops
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  assert.equal(desk.client.status.state, 'offline');
  assert.equal(pendingChanges(desk.store, { limit: 5000 }).length, before - 500, 'the first page went through');
  desk.net.heal();
  await desk.client.syncOnce();
  assert.equal(pendingChanges(desk.store, { limit: 5000 }).length, 0);
  const phone = await pairPhone(desk, s.url);
  assert.equal(phone.store.list('clients').length, 1200);
  await s.srv.close();
});

test('server down: status offline, nothing lost, catches up', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  await s.srv.close();
  const c = phone.store.save('clients', { name: 'Offline inquiry' });
  await phone.client.syncOnce();
  assert.equal(phone.client.status.state, 'offline');
  assert.equal(pendingChanges(phone.store).length, 1);
  const s2 = await server(s.dbPath, s.port);
  await phone.client.syncOnce();
  await desk.client.syncOnce();
  assert.equal(phone.client.status.state, 'ok');
  assert.equal(desk.store.get('clients', c.id).name, 'Offline inquiry');
  await s2.srv.close();
});

test('changes are pushed on their own after a write', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  desk.client.start();
  const c = desk.store.save('clients', { name: 'Auto' });
  for (let i = 0; i < 50 && pendingChanges(desk.store).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(pendingChanges(desk.store).length, 0);
  await phone.client.syncOnce();
  assert.equal(phone.store.get('clients', c.id).name, 'Auto');
  desk.client.stop();
  await desk.client.disconnect();
  assert.equal(SyncClient.configured(desk.ctx), false);
  assert.equal(await desk.ctx.host.secretGet('sync-token'), null);
  await s.srv.close();
});

test('a newly paired phone takes the studio as it is: its own starter data is not sent up', async () => {
  const s = await server();
  const desk = await device('Mac');
  desk.store.setSetting('business', { ...desk.store.getSetting('business'), name: 'kev_bot shots' });
  const before = { packages: desk.store.list('packages').length, snippets: desk.store.list('snippets').length };
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  await new Promise((r) => setTimeout(r, 20)); // the phone's starter data is newer than the desktop's
  const phone = await pairPhone(desk, s.url);
  assert.equal(phone.store.getSetting('business').name, 'kev_bot shots');
  assert.equal(phone.store.list('packages').length, before.packages);
  await desk.client.syncOnce();
  assert.equal(desk.store.getSetting('business').name, 'kev_bot shots');
  assert.equal(desk.store.list('packages').length, before.packages);
  assert.equal(desk.store.list('snippets').length, before.snippets);
  await s.srv.close();
});

test('a phone paired again after being removed keeps the changes it made meanwhile', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  const phoneId = (await desk.client.devices()).find((d) => d.name === 'Pixel').deviceId;
  await desk.client.revoke(phoneId);
  const c = phone.store.save('clients', { name: 'Written while removed' });
  await phone.client.syncOnce();
  assert.equal(phone.client.status.state, 'disconnected');
  await phone.client.disconnect(); // "Pair again"
  const { code } = await desk.client.newPairingCode();
  await phone.client.pair({ url: s.url, code, deviceName: 'Pixel' });
  await desk.client.syncOnce();
  assert.equal(desk.store.get('clients', c.id)?.name, 'Written while removed');
  await s.srv.close();
});

test('idle sync polls do not rewrite the SQLite database on disk', async () => {
  const s = await server();
  const desk = await device('Mac');
  await desk.client.connect({ url: s.url, password: PASSWORD, deviceName: 'Mac' });
  const phone = await pairPhone(desk, s.url);
  await phone.store.flush();
  let writes = 0;
  const origWrite = phone.ctx.host.write;
  phone.ctx.host.write = async (...args) => { writes++; return origWrite(...args); };
  const res = await phone.client.syncOnce();
  assert.deepEqual(res, { pushed: 0, pulled: 0 });
  assert.equal(phone.client.status.state, 'ok');
  assert.equal(phone.store.dirty, false, 'idle poll leaves store clean');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(writes, 0, 'idle poll triggers no disk writes');
  // pause stops polling/scheduled pushes; resume catches up
  phone.client.start();
  await phone.client.syncOnce();
  phone.client.pause();
  const callsWhilePaused = phone.net.calls();
  phone.store.save('clients', { name: 'Saved while paused' });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(phone.net.calls(), callsWhilePaused, 'paused sync does not push until resumed');
  phone.client.resume();
  for (let i = 0; i < 50 && pendingChanges(phone.store).length; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(pendingChanges(phone.store).length, 0, 'resume flushes queued changes');
  phone.client.stop();
  await s.srv.close();
});

// ---- server services: handing keys over, sent copies ----
let mock;
test.before(async () => { mock = await startMockApis(); });
test.after(async () => { await mock.close(); });

// A computer that talks to the mock APIs, with its data folder and settings folder known.
async function computer(name) {
  const configDir = tmpDir('kbsp-config-');
  const host = nodeHost({ configDir });
  await host.configSet({ endpoints: mock.endpoints });
  const session = new Session(host, await loadSql());
  await session.start();
  const dataDir = tmpDir();
  await session.setup({ dataDir, deviceName: name });
  const ctx = { host, store: session.store, config: session.config };
  const client = new SyncClient(ctx, { pushDelayMs: 10, pullEveryMs: 100000 });
  return { ctx, store: session.store, client, dataDir, configDir };
}

async function serverWithWorker() {
  const srv = createSyncServer({ dbPath: path.join(tmpDir('kbsp-sync-'), 'sync.db'), adminPassword: PASSWORD, worker: { SQL: await loadSql(), endpoints: mock.endpoints } });
  const url = await srv.listen(0, '127.0.0.1');
  const desk = await computer('Mac');
  await desk.client.connect({ url, password: PASSWORD, deviceName: 'Mac' });
  return { srv, url, desk };
}

test('handing keys over and taking them back', async () => {
  const dm = mock.state.dm;
  dm.convs.length = 0; dm.sent.length = 0;
  const s = await serverWithWorker();
  const { desk } = s;
  await connectInstagram(desk.ctx, mock.state.fb.token);
  const keys = await serviceSecrets(desk.ctx, 'instagram');
  await assert.rejects(desk.client.setServerService('instagram', { password: 'nope nope', ...keys }), /Wrong password/);
  await desk.client.setServerService('instagram', { password: PASSWORD, ...keys });
  await s.srv.worker.tick();
  await desk.client.syncOnce();
  const ig = serverServices(desk.store).instagram;
  assert.equal(ig.on, true);
  assert.equal(ig.fingerprint, await localFingerprint(desk.ctx, 'instagram'));
  assert.ok(ig.checkedAt, 'the server checked DMs');
  await assert.rejects(desk.client.removeServerService('instagram', 'nope nope'), /Wrong password/);
  await desk.client.removeServerService('instagram', PASSWORD);
  await s.srv.worker.tick();
  await desk.client.syncOnce();
  assert.deepEqual(serverServices(desk.store).instagram, { on: false });
  // the server password is never kept on the computer: not in its settings, keys or data folder
  await desk.store.flush();
  const files = (dir) => fs.readdirSync(dir, { recursive: true }).map((f) => path.join(dir, String(f))).filter((f) => fs.statSync(f).isFile());
  const all = [...files(desk.configDir), ...files(desk.dataDir)];
  assert.ok(all.some((f) => f.endsWith('studio.db')), 'the database is checked too');
  for (const f of all) assert.ok(!fs.readFileSync(f).includes(Buffer.from(PASSWORD)), f);
  await s.srv.close();
});

// A contract made on the computer, sent from the phone by the server's worker, signed by the
// client before this computer fetched the sent copy.
async function signedFromPhone() {
  const s = await serverWithWorker();
  const { desk } = s;
  const { store } = desk;
  const png = fs.readFileSync(new URL('../support/signature.txt', import.meta.url), 'utf8').trim();
  store.setSetting('business', { ...store.getSetting('business'), signatureImage: png });
  const client = store.save('clients', { name: 'Nathan', email: 'nathan@example.com' });
  const pkg = store.list('packages').find((p) => p.type === 'proposal');
  const job = store.save('jobs', { client_id: client.id, type: 'proposal', stage: 'quoted', shoot_date: addDays(today(), 5), start_time: '16:30', coverage_minutes: 60, location_name: 'Bolsa Chica', package_id: pkg.id });
  syncJob(store, job.id);
  const c = createContract(store, store.get('jobs', job.id), 'proposal');
  await documenso.saveConfig(desk.ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  await desk.client.setServerService('esign', { password: PASSWORD, ...await serviceSecrets(desk.ctx, 'esign') });
  await desk.client.syncOnce();
  const phone = await computer('Pixel');
  await phone.client.pair({ url: s.url, code: (await desk.client.newPairingCode()).code, deviceName: 'Pixel' });
  const req = queueRequest(phone.store, 'esign_send', { contract_id: c.id, email: 'nathan@example.com', send_email: true });
  await phone.client.syncOnce();
  await s.srv.worker.tick();
  await phone.client.syncOnce();
  assert.equal(phone.store.get('service_requests', req.id).status, 'sent');
  await desk.client.syncOnce();
  const waiting = store.get('contracts', c.id);
  assert.equal(waiting.sent_copy_on_server, 1);
  assert.equal(waiting.pdf_path, null);
  // the client signs before this computer ever saw the sent copy
  mock.state.documenso.complete(waiting.esign_id);
  const dir = jobFolder(store.get('clients', client.id), store.get('jobs', job.id));
  return { s, desk, store, c, dir };
}

test('sent copy saved before the signature check', async () => {
  const { s, desk, store, c, dir } = await signedFromPhone();
  // one pass of syncIntegrations: sent copies first, then the signature check
  assert.equal(await fetchSentCopies(desk.ctx, desk.client), 1);
  await checkAllPending(desk.ctx);
  const after = store.get('contracts', c.id);
  assert.equal(after.pdf_path, `${dir}/KBSP_CONTRACT_NATHAN_PROPOSAL.pdf`);
  assert.ok(!after.sent_copy_on_server);
  assert.deepEqual(fs.readFileSync(path.join(desk.dataDir, after.pdf_path)), Buffer.from(mock.state.documenso.lastFile.bytes), 'the exact bytes the client got');
  assert.equal(after.signed_pdf_path, `${dir}/KBSP_CONTRACT_NATHAN_PROPOSAL_SIGNED.pdf`);
  assert.ok(fs.existsSync(path.join(desk.dataDir, after.signed_pdf_path)));
  assert.equal(after.status, 'signed');
  // the flag is cleared everywhere, and the server lets its copy go
  assert.equal(await fetchSentCopies(desk.ctx, desk.client), 0);
  await desk.client.syncOnce();
  await s.srv.worker.tick();
  assert.equal(s.srv.worker.sentCopy(c.id), null);
  await s.srv.close();
});

test('signed before the sent copy could be fetched: both still share a name', async () => {
  const { s, desk, store, c, dir } = await signedFromPhone();
  const name = contractFileName(store.get('contracts', c.id).data, getBusiness(store));
  assert.equal(name, 'KBSP_CONTRACT_NATHAN_PROPOSAL.pdf');
  // the server can't be reached for the file, but the signature check goes ahead
  assert.equal(await fetchSentCopies(desk.ctx, { fetchFile: async () => { throw new Error('Network error: timed out'); } }), 0);
  await checkAllPending(desk.ctx);
  const signed = store.get('contracts', c.id);
  assert.equal(signed.signed_pdf_path, `${dir}/KBSP_CONTRACT_NATHAN_PROPOSAL_SIGNED.pdf`);
  assert.equal(signed.sent_copy_on_server, 1);
  // later the sent copy arrives beside it
  assert.equal(await fetchSentCopies(desk.ctx, desk.client), 1);
  const after = store.get('contracts', c.id);
  assert.equal(after.pdf_path, `${dir}/${name}`);
  assert.deepEqual(fs.readFileSync(path.join(desk.dataDir, after.pdf_path)), Buffer.from(mock.state.documenso.lastFile.bytes));
  assert.ok(fs.existsSync(path.join(desk.dataDir, after.signed_pdf_path)));
  await s.srv.close();
});

test('fetchSentCopies does nothing without a flag', async () => {
  const desk = await computer('Mac');
  const { store } = desk;
  const job = store.save('jobs', { client_id: store.save('clients', { name: 'Ana' }).id, type: 'proposal', stage: 'quoted' });
  const plain = store.save('contracts', { job_id: job.id, pdf_path: 'Clients/x.pdf' });
  const calls = [];
  const fake = (answer) => ({ fetchFile: async (p) => { calls.push(p); return answer(p); } });
  assert.equal(await fetchSentCopies(desk.ctx, fake(() => { throw new Error('should not be asked'); })), 0);
  assert.deepEqual(calls, []);
  assert.equal(store.get('contracts', plain.id).pdf_path, 'Clients/x.pdf');
  // not on the server (yet): the flag stays; one that fails doesn't stop the others
  const gone = store.save('contracts', { job_id: job.id, pdf_path: null, sent_copy_on_server: 1 });
  const broken = store.save('contracts', { job_id: job.id, pdf_path: null, sent_copy_on_server: 1 });
  const fine = store.save('contracts', { job_id: job.id, pdf_path: null, sent_copy_on_server: 1 });
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
  const n = await fetchSentCopies(desk.ctx, fake((p) => {
    if (p.endsWith(gone.id)) return null;
    if (p.endsWith(broken.id)) throw new Error('Network error: connection reset');
    return { bytes, fileName: 'Ana – Contract.pdf' };
  }));
  assert.equal(n, 1);
  assert.deepEqual(calls.sort(), [gone.id, broken.id, fine.id].map((id) => `/files/contracts/${id}`).sort());
  assert.equal(store.get('contracts', gone.id).sent_copy_on_server, 1);
  assert.equal(store.get('contracts', broken.id).sent_copy_on_server, 1);
  const done = store.get('contracts', fine.id);
  assert.ok(!done.sent_copy_on_server);
  assert.match(done.pdf_path, /^Clients\/Ana\/.+\/Ana – Contract\.pdf$/);
  assert.deepEqual(new Uint8Array(fs.readFileSync(path.join(desk.dataDir, done.pdf_path))), bytes);
  // its job isn't on this computer: skipped, the flag stays so the copy is fetched once the job arrives
  const orphanJob = store.save('jobs', { client_id: store.list('clients')[0].id, type: 'proposal', stage: 'quoted' });
  const orphan = store.save('contracts', { job_id: orphanJob.id, pdf_path: null, sent_copy_on_server: 1 });
  store.remove('jobs', orphanJob.id);
  calls.length = 0;
  assert.equal(await fetchSentCopies(desk.ctx, fake(() => ({ bytes, fileName: 'x.pdf' }))), 2, 'the two left waiting are saved this time');
  assert.deepEqual(calls.sort(), [gone.id, broken.id].map((id) => `/files/contracts/${id}`).sort(), 'the orphan is not asked for');
  assert.equal(store.get('contracts', orphan.id).sent_copy_on_server, 1);
  calls.length = 0;
  assert.equal(await fetchSentCopies(desk.ctx, fake(() => ({ bytes, fileName: 'x.pdf' }))), 0, 'and again: no throw, nothing fetched');
  assert.deepEqual(calls, []);
  assert.equal(store.get('contracts', orphan.id).sent_copy_on_server, 1);
});
