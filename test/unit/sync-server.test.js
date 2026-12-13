import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSyncServer } from '../../server/app.js';
import { tmpDir } from '../support/node-host.js';

async function start({ now } = {}) {
  const dbPath = path.join(tmpDir('kbsp-sync-'), 'sync.db');
  let t = Date.parse('2026-12-13T12:00:00.000Z');
  const clock = now || (() => t);
  const srv = createSyncServer({ dbPath, adminPassword: 'correct horse battery', now: clock });
  const url = await srv.listen(0);
  const call = async (method, p, { body, token, clientTime = new Date(clock()).toISOString(), ip } = {}) => {
    const res = await fetch(url + p, {
      method,
      headers: { 'content-type': 'application/json', 'x-client-time': clientTime, ...(token ? { authorization: `Bearer ${token}` } : {}), ...(ip ? { 'x-forwarded-for': ip } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { srv, url, call, dbPath, advance: (ms) => { t += ms; }, at: () => new Date(t).toISOString() };
}
const rec = (id, updated_at, device, data, deleted = 0) => ({ table: 'jobs', id, created_at: updated_at, updated_at, device, deleted, data });

test('health', async () => {
  const s = await start();
  const r = await s.call('GET', '/health');
  assert.deepEqual([r.status, r.json.ok, r.json.serverTime], [200, true, '2026-12-13T12:00:00.000Z']);
  await s.srv.close();
});

test('first device with password; wrong password 401', async () => {
  const s = await start();
  assert.equal((await s.call('POST', '/devices', { body: { password: 'nope', name: 'Mac' } })).status, 401);
  const r = await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } });
  assert.equal(r.status, 200);
  assert.ok(r.json.token.length >= 32 && r.json.deviceId);
  const list = await s.call('GET', '/devices', { token: r.json.token });
  assert.deepEqual(list.json.map((d) => d.name), ['Mac']);
  await s.srv.close();
});

test('pairing code works once and expires after 10 minutes', async () => {
  const s = await start();
  const { token } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  const { code, expiresAt } = (await s.call('POST', '/pairing-codes', { token })).json;
  assert.match(code, /^[A-Z0-9]{8}$/);
  assert.equal(expiresAt, '2026-12-13T12:10:00.000Z');
  const phone = await s.call('POST', '/pair', { body: { code, name: 'Pixel' } });
  assert.equal(phone.status, 200);
  assert.equal((await s.call('POST', '/pair', { body: { code, name: 'Again' } })).status, 401, 'single use');
  const c2 = (await s.call('POST', '/pairing-codes', { token })).json.code;
  s.advance(10 * 60000 + 1000);
  assert.equal((await s.call('POST', '/pair', { body: { code: c2, name: 'Late' } })).status, 401, 'expired');
  assert.equal((await s.call('POST', '/pairing-codes', {})).status, 401, 'needs a device');
  await s.srv.close();
});

test('pairing is rate limited', async () => {
  const s = await start();
  for (let i = 0; i < 10; i++) assert.equal((await s.call('POST', '/pair', { body: { code: 'WRONG' + i, name: 'x' }, ip: '9.9.9.9' })).status, 401);
  assert.equal((await s.call('POST', '/pair', { body: { code: 'WRONG', name: 'x' }, ip: '9.9.9.9' })).status, 429);
  assert.equal((await s.call('POST', '/devices', { body: { password: 'guess', name: 'x' }, ip: '9.9.9.9' })).status, 429, 'password guesses count too');
  s.advance(61000);
  assert.equal((await s.call('POST', '/pair', { body: { code: 'WRONG', name: 'x' }, ip: '9.9.9.9' })).status, 401);
  await s.srv.close();
});

test('push then pull returns the record with seq; older push rejected and kept in history', async () => {
  const s = await start();
  const { token, deviceId } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  const p1 = await s.call('POST', '/push', { token, body: { records: [rec('j1', '2026-12-13T11:00:00.000Z', deviceId, { notes: 'a', stage: 'booked' })] } });
  assert.deepEqual(p1.json.results, [{ table: 'jobs', id: 'j1', accepted: true }]);
  await s.call('POST', '/push', { token, body: { records: [rec('j1', '2026-12-13T11:30:00.000Z', deviceId, { notes: 'b' })] } });
  const old = await s.call('POST', '/push', { token, body: { records: [rec('j1', '2026-12-13T10:00:00.000Z', deviceId, { notes: 'stale' })] } });
  assert.equal(old.json.results[0].accepted, false);
  const pull = await s.call('GET', '/pull?since=0', { token });
  assert.equal(pull.json.records.length, 1);
  const r = pull.json.records[0];
  assert.deepEqual([r.id, r.data.notes, r.data.stage, r.device], ['j1', 'b', 'booked', deviceId], 'fields not sent are kept');
  assert.ok(r.seq > 0 && pull.json.next === r.seq && pull.json.more === false);
  assert.equal((await s.call('GET', `/pull?since=${r.seq}`, { token })).json.records.length, 0);
  await s.srv.close();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(s.dbPath);
  const hist = db.prepare('SELECT record FROM history WHERE tbl = ? AND id = ?').all('jobs', 'j1').map((h) => JSON.parse(h.record).data.notes).sort();
  assert.deepEqual(hist, ['a', 'stale']);
  const tok = db.prepare('SELECT token_hash FROM devices').all()[0].token_hash;
  assert.notEqual(tok, token);
  assert.ok(!fs.readFileSync(s.dbPath).includes(Buffer.from(token)), 'tokens stored hashed');
  db.close();
});

test('history keeps the last 20 per record', async () => {
  const s = await start();
  const { token, deviceId } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  for (let i = 0; i < 25; i++) await s.call('POST', '/push', { token, body: { records: [rec('j1', `2026-12-13T11:${String(i).padStart(2, '0')}:00.000Z`, deviceId, { n: i })] } });
  await s.srv.close();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(s.dbPath);
  assert.equal(db.prepare('SELECT count(*) n FROM history').get().n, 20);
  db.close();
});

test('pull pages by 500', async () => {
  const s = await start();
  const { token, deviceId } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  const records = Array.from({ length: 1200 }, (_, i) => rec('j' + i, '2026-12-13T11:00:00.000Z', deviceId, { n: i }));
  await s.call('POST', '/push', { token, body: { records } });
  const a = (await s.call('GET', '/pull?since=0', { token })).json;
  assert.deepEqual([a.records.length, a.more], [500, true]);
  const b = (await s.call('GET', `/pull?since=${a.next}&limit=1000`, { token })).json;
  assert.deepEqual([b.records.length, b.more], [500, true], 'limit capped at 500');
  const c = (await s.call('GET', `/pull?since=${b.next}`, { token })).json;
  assert.deepEqual([c.records.length, c.more], [200, false]);
  await s.srv.close();
});

test('revoked device gets 401 revoked', async () => {
  const s = await start();
  const mac = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  const { code } = (await s.call('POST', '/pairing-codes', { token: mac.token })).json;
  const phone = (await s.call('POST', '/pair', { body: { code, name: 'Pixel' } })).json;
  assert.equal((await s.call('DELETE', `/devices/${phone.deviceId}`, { token: mac.token })).status, 200);
  const r = await s.call('GET', '/pull?since=0', { token: phone.token });
  assert.deepEqual([r.status, r.json.error], [401, 'revoked']);
  assert.deepEqual((await s.call('GET', '/devices', { token: mac.token })).json.map((d) => d.name), ['Mac']);
  await s.srv.close();
});

test('clock 6 minutes off gives 409 with serverTime', async () => {
  const s = await start();
  const { token, deviceId } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  const off = new Date(Date.parse(s.at()) + 6 * 60000).toISOString();
  const r = await s.call('POST', '/push', { token, clientTime: off, body: { records: [rec('j1', off, deviceId, {})] } });
  assert.deepEqual([r.status, r.json.serverTime], [409, s.at()]);
  const ok = await s.call('POST', '/push', { token, clientTime: new Date(Date.parse(s.at()) + 4 * 60000).toISOString(), body: { records: [] } });
  assert.equal(ok.status, 200);
  await s.srv.close();
});

test('bad requests', async () => {
  const s = await start();
  const { token } = (await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } })).json;
  assert.equal((await s.call('POST', '/push', { token, body: { records: [{ table: 'jobs' }] } })).status, 400);
  assert.equal((await s.call('GET', '/nope', { token })).status, 404);
  await s.srv.close();
});
