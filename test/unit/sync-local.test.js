import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../src/core/store.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { pendingChanges, markPushed, applyRemote, localState, setLocalState } from '../../src/core/sync/local.js';

async function openStore() {
  const host = nodeHost();
  await host.setDataDir(tmpDir());
  return new Store(host, await loadSql(), { saveDelay: 5 }).open();
}

test('writes queue in the outbox', async () => {
  const store = await openStore();
  setLocalState(store, { deviceId: 'dev-a' });
  const c = store.save('clients', { name: 'Nathan' });
  store.patch('clients', c.id, { phone: '555' });
  const ch = pendingChanges(store);
  assert.equal(ch.length, 1);
  assert.deepEqual([ch[0].table, ch[0].id, ch[0].deleted, ch[0].device, ch[0].data.name, ch[0].data.phone], ['clients', c.id, 0, 'dev-a', 'Nathan', '555']);
  assert.equal(ch[0].updated_at, store.get('clients', c.id).updated_at);
  assert.ok(!('id' in ch[0].data) && !('updated_at' in ch[0].data));
  store.remove('clients', c.id);
  const del = pendingChanges(store);
  assert.deepEqual([del.length, del[0].deleted, del[0].data], [1, 1, {}]);
});

test('notifications_sent, tombstones and local state are not queued', async () => {
  const store = await openStore();
  store.save('notifications_sent', { id: 'r1', at: 'x' });
  setLocalState(store, { cursor: 5 });
  const c = store.save('clients', { name: 'A' });
  store.remove('clients', c.id); // writes a tombstone too
  assert.deepEqual(pendingChanges(store).map((r) => r.table), ['clients']);
  assert.equal(localState(store).cursor, 5);
});

test('applyRemote does not queue and keeps updated_at', async () => {
  const store = await openStore();
  const r = { table: 'clients', id: 'c9', updated_at: '2026-12-01T00:00:00.000Z', created_at: '2026-11-01T00:00:00.000Z', device: 'dev-b', deleted: 0, data: { name: 'Remote', future_field: 'x' } };
  assert.deepEqual(applyRemote(store, [r]), { applied: 1, skipped: 0 });
  const row = store.get('clients', 'c9');
  assert.equal(row.name, 'Remote');
  assert.equal(row.updated_at, '2026-12-01T00:00:00.000Z');
  assert.equal(pendingChanges(store).length, 0);
});

test('older remote record skipped', async () => {
  const store = await openStore();
  const c = store.save('clients', { name: 'Local' });
  const res = applyRemote(store, [{ table: 'clients', id: c.id, updated_at: '2000-01-01T00:00:00.000Z', device: 'z', deleted: 0, data: { name: 'Old' } }]);
  assert.deepEqual(res, { applied: 0, skipped: 1 });
  assert.equal(store.get('clients', c.id).name, 'Local');
});

test('remote delete removes the row', async () => {
  const store = await openStore();
  applyRemote(store, [{ table: 'clients', id: 'c1', updated_at: '2026-12-01T00:00:00.000Z', device: 'b', deleted: 0, data: { name: 'X' } }]);
  applyRemote(store, [{ table: 'clients', id: 'c1', updated_at: '2026-12-02T00:00:00.000Z', device: 'b', deleted: 1, data: {} }]);
  assert.equal(store.get('clients', 'c1'), null);
  assert.equal(pendingChanges(store).length, 0);
  // unknown tables from a newer app are ignored
  assert.deepEqual(applyRemote(store, [{ table: 'from_the_future', id: 'x', updated_at: '2026-12-02T00:00:00.000Z', device: 'b', deleted: 0, data: {} }]), { applied: 0, skipped: 1 });
});

test('markPushed keeps a row edited after the push started', async () => {
  const store = await openStore();
  const a = store.save('clients', { name: 'A' });
  const b = store.save('clients', { name: 'B' });
  const batch = pendingChanges(store);
  await new Promise((r) => setTimeout(r, 5));
  store.patch('clients', b.id, { name: 'B2' });
  markPushed(store, batch);
  const left = pendingChanges(store);
  assert.deepEqual(left.map((r) => [r.id, r.data.name]), [[b.id, 'B2']]);
  assert.ok(a);
});
