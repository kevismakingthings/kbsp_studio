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

// ---- server services (the worker inside the server) ----
import { loadSql } from '../support/node-host.js';
const PW = 'correct horse battery';

async function withWorker() {
  const SQL = await loadSql();
  const dbPath = path.join(tmpDir('kbsp-sync-'), 'sync.db');
  const srv = createSyncServer({ dbPath, adminPassword: PW, worker: { SQL } });
  const url = await srv.listen(0, '127.0.0.1');
  const call = async (method, p, { body, token } = {}) => {
    const res = await fetch(url + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, text: await res.text(), headers: res.headers };
  };
  const json = (r) => JSON.parse(r.text);
  const { token } = json(await call('POST', '/devices', { body: { password: PW, name: 'Mac' } }));
  return { srv, url, call, json, token, SQL, dbPath };
}
const IG = { secrets: { 'instagram_token': 'SECRET-TOKEN-123' } };

test('services need the password', async () => {
  const s = await withWorker();
  const put = (body, token = s.token) => s.call('PUT', '/services/instagram', { token, body });
  assert.equal((await put({ password: PW, ...IG }, null)).status, 401);
  assert.equal((await put({ ...IG })).status, 401);
  const wrong = await put({ password: 'nope nope', ...IG });
  assert.deepEqual([wrong.status, s.json(wrong).error], [401, 'Wrong password']);
  assert.equal((await put({ password: PW, ...IG })).status, 200);
  assert.equal((await s.call('DELETE', '/services/instagram', { token: s.token, body: { password: 'nope nope' } })).status, 401);
  assert.equal((await s.call('DELETE', '/services/instagram', { token: s.token, body: { password: PW } })).status, 200);
  assert.equal((await s.call('PUT', '/services/nothing', { token: s.token, body: { password: PW } })).status, 404);
  const bad = await put({ password: PW, secrets: {} });
  assert.equal(bad.status, 400);
  assert.ok(!bad.text.includes('SECRET'));
  for (let i = 0; i < 10; i++) await put({ password: 'nope nope' });
  assert.equal((await put({ password: PW, ...IG })).status, 429);
  await s.srv.close();
});

test('no worker: services answer 404', async () => {
  const s = await start();
  const { json } = await s.call('POST', '/devices', { body: { password: 'correct horse battery', name: 'Mac' } });
  const r = await s.call('PUT', '/services/instagram', { token: json.token, body: { password: 'correct horse battery', secrets: {} } });
  assert.deepEqual([r.status, r.json.error], [404, 'This server has no services']);
  await s.srv.close();
});

test('keys never come back, and the worker device is hidden', async () => {
  const s = await withWorker();
  const seen = [];
  seen.push((await s.call('PUT', '/services/instagram', { token: s.token, body: { password: PW, ...IG } })).text);
  await s.srv.worker.tick(); // publishes server.services
  seen.push((await s.call('GET', '/devices', { token: s.token })).text);
  const pull = await s.call('GET', '/pull?since=0', { token: s.token });
  seen.push(pull.text, (await s.call('GET', '/health')).text);
  seen.push((await s.call('GET', '/files/contracts/nope', { token: s.token })).text);
  const svc = s.json(pull).records.find((r) => r.table === 'settings' && r.id === 'server.services');
  assert.equal(svc && svc.data.value.instagram.on, true, 'server.services is published');
  for (const t of seen) assert.ok(!t.includes('SECRET-TOKEN-123'));
  assert.deepEqual(s.json(await s.call('GET', '/devices', { token: s.token })).map((d) => d.name), ['Mac']);
  await s.srv.close();
});

test('worker device can\'t be removed', async () => {
  const s = await withWorker();
  const { deviceId } = await s.srv.worker.credentials();
  const r = await s.call('DELETE', '/devices/' + deviceId, { token: s.token });
  assert.equal(r.status, 403);
  await s.srv.close();
});

test('a revoked worker device is replaced on start', async () => {
  const SQL = await loadSql();
  const dbPath = path.join(tmpDir('kbsp-sync-'), 'sync.db');
  const a = createSyncServer({ dbPath, adminPassword: PW, worker: { SQL } });
  await a.listen(0, '127.0.0.1');
  const first = (await a.worker.credentials()).deviceId;
  await a.close();
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(dbPath);
  db.prepare('UPDATE devices SET revoked_at = ? WHERE id = ?').run('2026-01-01T00:00:00.000Z', first);
  db.close();
  const b = createSyncServer({ dbPath, adminPassword: PW, worker: { SQL } });
  await b.listen(0, '127.0.0.1');
  const second = (await b.worker.credentials()).deviceId;
  assert.notEqual(second, first);
  await b.close();
});

test('sent copy download', async () => {
  const s = await withWorker();
  const root = path.join(path.dirname(s.dbPath), 'worker', 'files', 'contracts');
  fs.mkdirSync(root, { recursive: true });
  const bytes = Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 255, 1, 2]);
  fs.writeFileSync(path.join(root, 'c1.pdf'), bytes);
  fs.writeFileSync(path.join(root, 'c1.json'), JSON.stringify({ fileName: 'Nathan – Contract.pdf' }));
  const res = await fetch(s.url + '/files/contracts/c1', { headers: { authorization: `Bearer ${s.token}` } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(decodeURIComponent(res.headers.get('x-file-name')), 'Nathan – Contract.pdf');
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(bytes));
  assert.equal((await s.call('GET', '/files/contracts/other', { token: s.token })).status, 404);
  assert.equal((await s.call('GET', '/files/contracts/c1')).status, 401);
  await s.srv.close();
});

test('a worker that can\'t start leaves plain sync running', async () => {
  const SQL = await loadSql();
  const base = tmpDir('kbsp-sync-');
  fs.writeFileSync(path.join(base, 'blocked'), 'a file, not a folder');
  const srv = createSyncServer({ dbPath: path.join(base, 'sync.db'), adminPassword: PW, worker: { SQL, dir: path.join(base, 'blocked', 'worker') } });
  const url = await srv.listen(0, '127.0.0.1');
  assert.equal(srv.worker, null);
  const r = await fetch(url + '/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PW, name: 'Mac' }) });
  assert.equal(r.status, 200);
  const { token } = await r.json();
  const put = await fetch(url + '/services/instagram', { method: 'PUT', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ password: PW, secrets: {} }) });
  assert.deepEqual([put.status, (await put.json()).error], [404, 'This server has no services']);
  await srv.close();
});

test('sql.js that can\'t load only turns the services off', async () => {
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  try {
    const srv = createSyncServer({ dbPath: path.join(tmpDir('kbsp-sync-'), 'sync.db'), adminPassword: PW, worker: { loadSql: async () => { throw new Error('sql-wasm.wasm is missing'); } } });
    const url = await srv.listen(0, '127.0.0.1');
    assert.equal(srv.worker, null);
    assert.equal((await fetch(url + '/health')).status, 200);
    const r = await fetch(url + '/devices', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PW, name: 'Mac' }) });
    assert.equal(r.status, 200);
    assert.ok(errors.some((e) => /the services worker could not start; syncing without it: sql-wasm\.wasm is missing/.test(e)), errors.join('\n'));
    await srv.close();
  } finally { console.error = realError; }
});

test('a bad file id answers 404', async () => {
  const s = await withWorker();
  assert.equal((await s.call('GET', '/files/contracts/%E0', { token: s.token })).status, 404);
  await s.srv.close();
});

test('a 1.7 database (devices without kind) still works', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const crypto = await import('node:crypto');
  const dbPath = path.join(tmpDir('kbsp-sync-'), 'sync.db');
  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT, token_hash TEXT UNIQUE, created_at TEXT, last_seen TEXT, revoked_at TEXT)');
  db.prepare('INSERT INTO devices (id, name, token_hash, created_at, last_seen) VALUES (?,?,?,?,?)').run('dev_old', 'Old Mac', crypto.createHash('sha256').update('old-token').digest('hex'), '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  db.close();
  const srv = createSyncServer({ dbPath, adminPassword: PW });
  const url = await srv.listen(0, '127.0.0.1');
  const res = await fetch(url + '/devices', { headers: { authorization: 'Bearer old-token' } });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).map((d) => d.name), ['Old Mac']);
  await srv.close();
});
