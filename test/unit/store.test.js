import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Store } from '../../src/core/store.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';

async function openStore() {
  const host = nodeHost();
  const dir = tmpDir();
  await host.setDataDir(dir);
  const SQL = await loadSql();
  const store = await new Store(host, SQL, { saveDelay: 5 }).open();
  return { host, dir, SQL, store };
}

test('creates the database file and round-trips rows with types', async () => {
  const { store, dir, host, SQL } = await openStore();
  assert.ok(fs.existsSync(path.join(dir, 'studio.db')));
  const c = store.save('clients', { name: 'Nathan', tags: ['proposal', 'ig'], bogus: 1 });
  const j = store.save('jobs', { client_id: c.id, type: 'proposal', stage: 'inquiry', coverage_minutes: '60', quoted_total: '300', tentative: true });
  assert.deepEqual(store.get('clients', c.id).tags, ['proposal', 'ig']);
  assert.equal(store.get('jobs', j.id).coverage_minutes, 60);
  assert.equal(store.get('jobs', j.id).quoted_total, 300);
  assert.equal(store.get('jobs', j.id).tentative, 1);
  assert.equal(store.list('jobs', { where: { client_id: c.id } }).length, 1);
  await store.flush();
  const again = await new Store(host, SQL).open();
  assert.equal(again.get('clients', c.id).name, 'Nathan');
});

test('remove writes a tombstone; batch rolls back on error', async () => {
  const { store } = await openStore();
  const c = store.save('clients', { name: 'A' });
  store.remove('clients', c.id);
  assert.equal(store.get('clients', c.id), null);
  assert.equal(store.list('tombstones').length, 1);
  assert.throws(() => store.batch(() => {
    store.save('clients', { name: 'B' });
    store.batch(() => store.save('clients', { name: 'C' }));
    throw new Error('boom');
  }));
  assert.equal(store.list('clients').length, 0);
});

test('detects and reloads a database replaced on disk', async () => {
  const { store, host, SQL } = await openStore();
  store.save('clients', { name: 'Local' });
  await store.flush();
  // another computer's copy arrives through sync
  const other = await new Store(host, SQL).open();
  other.save('clients', { name: 'From Mac' });
  await new Promise((r) => setTimeout(r, 20));
  await other.flush();
  assert.equal(await store.changedOnDisk(), true);
  await store.reloadFromDisk();
  assert.deepEqual(store.list('clients', { order: 'name' }).map((c) => c.name), ['From Mac', 'Local']);
  assert.equal(await store.changedOnDisk(), false);
});

test('read-only store refuses writes', async () => {
  const { store } = await openStore();
  store.readOnly = true;
  assert.throws(() => store.save('clients', { name: 'x' }), /another computer/);
});

test('rejects unknown tables, columns and paths outside the data folder', async () => {
  const { store, host } = await openStore();
  assert.throws(() => store.list('nope'));
  assert.throws(() => store.list('clients', { where: { 'name; DROP': 1 } }));
  assert.throws(() => store.list('clients', { order: 'name; DROP TABLE x' }));
  await assert.rejects(() => host.read('../etc/passwd'));
});
