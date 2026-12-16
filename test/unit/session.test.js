import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { listBackups, isConflictName } from '../../src/core/datafolder.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';

test('first run asks for a folder, then seeds templates, packages and a backup', async () => {
  const SQL = await loadSql();
  const host = nodeHost({ hostname: 'ubuntu-box' });
  const s = new Session(host, SQL);
  assert.equal((await s.start()).state, 'setup');
  const dir = tmpDir();
  assert.equal((await s.setup({ dataDir: dir, deviceName: 'Ubuntu desktop' })).state, 'ready');
  assert.ok(s.store.list('templates').length >= 8);
  assert.ok(s.store.list('packages').find((p) => p.name === 'Proposal' && p.price === 300));
  assert.ok(fs.existsSync(path.join(dir, 'studio.lock')));
  assert.equal((await listBackups(host)).length, 1);
  await s.close();
  assert.ok(!fs.existsSync(path.join(dir, 'studio.lock')));
  // config remembered
  const s2 = new Session(host, SQL);
  assert.equal((await s2.start()).state, 'ready');
  await s2.close();
});

test('a fresh lock from the other computer blocks; a stale one does not', async () => {
  const SQL = await loadSql();
  const dir = tmpDir();
  const mac = new Session(nodeHost({ hostname: 'macbook' }), SQL);
  await mac.start(); await mac.setup({ dataDir: dir, deviceName: 'MacBook' });

  const ubuntu = new Session(nodeHost({ hostname: 'ubuntu-box' }), SQL);
  await ubuntu.start();
  const r = await ubuntu.setup({ dataDir: dir, deviceName: 'Ubuntu' });
  assert.equal(r.state, 'locked');
  assert.equal(r.lock.device, 'MacBook');

  // the Mac went to sleep without closing the app: lock goes stale after 3 minutes
  const lock = JSON.parse(fs.readFileSync(path.join(dir, 'studio.lock'), 'utf8'));
  lock.heartbeat = new Date(Date.now() - 4 * 60 * 1000).toISOString();
  fs.writeFileSync(path.join(dir, 'studio.lock'), JSON.stringify(lock));
  assert.equal((await ubuntu.open()).state, 'ready');

  // when the Mac wakes up its heartbeat notices and it stops saving
  let taken = null;
  mac.on('taken-over', (l) => { taken = l; });
  await mac.tick();
  assert.equal(taken.device, 'Ubuntu');
  assert.equal(mac.store.readOnly, true);
  await mac.close();
  assert.ok(fs.existsSync(path.join(dir, 'studio.lock')), 'mac must not delete the Ubuntu lock');
  await ubuntu.close();
});

test('picks up a database changed by the other computer', async () => {
  const SQL = await loadSql();
  const dir = tmpDir();
  const a = new Session(nodeHost({ hostname: 'a' }), SQL);
  await a.start(); await a.setup({ dataDir: dir });
  a.store.save('clients', { name: 'Maya' });
  await a.close();

  const b = new Session(nodeHost({ hostname: 'b' }), SQL);
  await b.start(); await b.setup({ dataDir: dir });
  assert.equal(b.store.list('clients')[0].name, 'Maya');
  // simulate sync bringing a newer file while b is open
  const a2 = new Session(nodeHost({ hostname: 'a' }), SQL);
  await a2.start(); await a2.setup({ dataDir: dir }).catch(() => {});
  await a2.open({ force: true });
  a2.store.save('clients', { name: 'Jordan' });
  await new Promise((r) => setTimeout(r, 20));
  await a2.store.flush();
  assert.equal(await b.checkExternalChanges(), true);
  assert.equal(b.store.list('clients').length, 2);
  await a2.close(); await b.close();
});

test('recognises sync conflict copies', () => {
  for (const n of ['studio (conflicted copy 2026-12-01).db', 'studio.sync-conflict-20261201-120000-ABC.db', 'studio (1).db', "studio (Kevin's MacBook's conflicted copy).db"]) assert.ok(isConflictName(n), n);
  for (const n of ['studio.db', 'studio.lock', 'other.db']) assert.ok(!isConflictName(n), n);
});

test('mobile session skips desktop folder locking, daily backups, and heartbeat timer', async () => {
  const SQL = await loadSql();
  const host = { ...nodeHost({ hostname: 'pixel' }), mobile: true };
  const s = new Session(host, SQL);
  assert.equal((await s.start()).state, 'setup');
  const dir = tmpDir();
  assert.equal((await s.setup({ dataDir: dir, deviceName: 'Phone' })).state, 'ready');
  assert.equal(s.timer, null, 'no 60s lock-heartbeat timer on mobile');
  assert.ok(!fs.existsSync(path.join(dir, 'studio.lock')), 'no studio.lock on mobile');
  assert.equal((await listBackups(host)).length, 0, 'no daily Backups copy on mobile');
  assert.ok(fs.existsSync(path.join(dir, 'studio.db')), 'studio.db is created');
  await s.close();
});
