import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeRecord, newer, syncTables, SYNC_EXCLUDED } from '../../src/core/sync/merge.js';

const rec = (updated_at, device, data = {}, deleted = 0) => ({ table: 'jobs', id: 'j1', updated_at, device, deleted, data });

test('newer wins', () => {
  assert.equal(newer(rec('2026-12-13T10:00:01.000Z', 'a'), rec('2026-12-13T10:00:00.000Z', 'z')), true);
  const m = mergeRecord(rec('2026-12-13T10:00:00.000Z', 'a', { notes: 'old' }), rec('2026-12-13T10:00:05.000Z', 'b', { notes: 'new' }));
  assert.equal(m.accepted, true);
  assert.equal(m.record.data.notes, 'new');
  assert.equal(m.loser.data.notes, 'old');
});

test('tie goes to higher device', () => {
  const t = '2026-12-13T10:00:00.000Z';
  assert.equal(mergeRecord(rec(t, 'b', { x: 1 }), rec(t, 'a', { x: 2 })).accepted, false);
  assert.equal(mergeRecord(rec(t, 'a', { x: 1 }), rec(t, 'b', { x: 2 })).accepted, true);
});

test('unknown fields kept', () => {
  const m = mergeRecord(rec('2026-12-13T10:00:00.000Z', 'a', { a: 1, b: 2 }), rec('2026-12-13T11:00:00.000Z', 'b', { a: 3 }));
  assert.deepEqual(m.record.data, { a: 3, b: 2 });
});

test('older incoming rejected and returned as loser', () => {
  const cur = rec('2026-12-13T11:00:00.000Z', 'a', { a: 1 });
  const m = mergeRecord(cur, rec('2026-12-13T10:00:00.000Z', 'b', { a: 9 }));
  assert.equal(m.accepted, false);
  assert.deepEqual(m.record, cur);
  assert.deepEqual(m.loser.data, { a: 9 });
});

test('first record is accepted', () => {
  const m = mergeRecord(null, rec('2026-12-13T10:00:00.000Z', 'a', { a: 1 }));
  assert.deepEqual([m.accepted, m.loser], [true, null]);
});

test('delete vs edit', () => {
  const edit = rec('2026-12-13T10:00:00.000Z', 'a', { a: 1 });
  const del = mergeRecord(edit, rec('2026-12-13T10:00:01.000Z', 'b', {}, 1));
  assert.deepEqual([del.accepted, del.record.deleted, del.record.data], [true, 1, {}]);
  const back = mergeRecord(del.record, rec('2026-12-13T10:00:02.000Z', 'a', { a: 2 }));
  assert.deepEqual([back.accepted, back.record.deleted, back.record.data], [true, 0, { a: 2 }]);
  const late = mergeRecord(del.record, rec('2026-12-13T09:00:00.000Z', 'a', { a: 3 }));
  assert.equal(late.accepted, false);
});

test('excluded tables', () => {
  assert.deepEqual(SYNC_EXCLUDED, ['notifications_sent', 'sync_outbox', 'sync_local', 'tombstones']);
  const t = syncTables();
  for (const x of SYNC_EXCLUDED) assert.ok(!t.includes(x), x);
  assert.ok(t.includes('jobs') && t.includes('clients') && t.includes('settings'));
});
