import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { createSyncServer } from '../../server/app.js';
import { SyncClient } from '../../src/core/sync/client.js';
import { pendingChanges } from '../../src/core/sync/local.js';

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
