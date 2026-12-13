import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../../src/core/store.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { setLocalState, pendingChanges, markPushed } from '../../src/core/sync/local.js';
import { queueRequest, requestView, pendingReplies, latestRequest, hasWaitingRequests, phoneContractSend } from '../../src/core/requests.js';
import { serverServices, serverRuns, serverChecksDms, serverTakesReplies, fingerprint, SERVER_SERVICES, SERVICE_LABELS } from '../../src/core/services.js';

async function openStore() {
  const host = nodeHost();
  await host.setDataDir(tmpDir());
  return new Store(host, await loadSql(), { saveDelay: 5 }).open();
}

test('queueRequest stamps the device and queues', async () => {
  const store = await openStore();
  setLocalState(store, { deviceId: 'dev-a' });
  const r = queueRequest(store, 'ig_reply', { thread_id: 't1', text: 'hi' });
  assert.deepEqual([r.kind, r.status, r.device], ['ig_reply', 'queued', 'dev-a']);
  assert.deepEqual(store.get('service_requests', r.id).payload, { thread_id: 't1', text: 'hi' });
  assert.ok(pendingChanges(store).some((c) => c.table === 'service_requests' && c.id === r.id));
  const store2 = await openStore();
  assert.equal(queueRequest(store2, 'esign_send', {}).device, null);
});

test('requestView labels each status', async () => {
  const store = await openStore();
  const r = queueRequest(store, 'ig_reply', { thread_id: 't', text: 'x' });
  assert.deepEqual(requestView(store, r), { state: 'waiting', label: 'Waiting for signal', error: null });
  markPushed(store, pendingChanges(store));
  assert.equal(requestView(store, store.get('service_requests', r.id)).label, 'Sending…');
  assert.equal(requestView(store, { ...r, status: 'sending' }).label, 'Sending…');
  assert.equal(requestView(store, { ...r, status: 'sent' }).label, 'Sent');
  const f = requestView(store, { ...r, status: 'failed', error: 'x' });
  assert.deepEqual([f.state, f.label, f.error], ['failed', 'Not sent: x', 'x']);
  const u = requestView(store, { ...r, status: 'unknown', error: 'May have been sent: check Instagram before trying again.' });
  assert.deepEqual([u.state, u.label], ['unknown', 'May have been sent: check Instagram before trying again.']);
});

test('pendingReplies hides sent and retried', async () => {
  const store = await openStore();
  const a = store.save('service_requests', { kind: 'ig_reply', status: 'failed', payload: { thread_id: 't', text: 'a' }, created_at: '2026-12-01T00:00:01.000Z' });
  store.save('service_requests', { kind: 'ig_reply', status: 'sent', payload: { thread_id: 't', text: 'b' }, created_at: '2026-12-01T00:00:02.000Z' });
  const c = store.save('service_requests', { kind: 'ig_reply', status: 'queued', payload: { thread_id: 't', text: 'c', retry_of: a.id }, created_at: '2026-12-01T00:00:03.000Z' });
  store.save('service_requests', { kind: 'ig_reply', status: 'queued', payload: { thread_id: 'other', text: 'd' } });
  store.save('service_requests', { kind: 'esign_send', status: 'queued', payload: { thread_id: 't' } });
  assert.deepEqual(pendingReplies(store, 't').map((r) => r.id), [c.id]);
});

test('pendingReplies hides a reply that did not go out once a newer one was sent in the thread', async () => {
  const store = await openStore();
  const at = (s) => `2026-12-01T00:00:${String(s).padStart(2, '0')}.000Z`;
  const failed = store.save('service_requests', { kind: 'ig_reply', status: 'failed', payload: { thread_id: 't', text: 'a' }, created_at: at(10) });
  const unknown = store.save('service_requests', { kind: 'ig_reply', status: 'unknown', payload: { thread_id: 't', text: 'b' }, created_at: at(20) });
  const queued = store.save('service_requests', { kind: 'ig_reply', status: 'queued', payload: { thread_id: 't', text: 'c' }, created_at: at(5) });
  const elsewhere = store.save('service_requests', { kind: 'ig_reply', status: 'failed', payload: { thread_id: 'other', text: 'd' }, created_at: at(1) });
  // their message, an older reply of mine, and a reply in another thread change nothing
  store.save('ig_messages', { thread_id: 't', from_me: 0, text: 'hi', sent_at: at(30) });
  store.save('ig_messages', { thread_id: 't', from_me: 1, text: 'old', sent_at: at(9) });
  store.save('ig_messages', { thread_id: 'x', from_me: 1, text: 'there', sent_at: at(40) });
  assert.deepEqual(pendingReplies(store, 't').map((r) => r.id), [queued.id, failed.id, unknown.id]);
  // a reply sent after the failed one (from Instagram, a computer or the phone): it goes
  store.save('ig_messages', { thread_id: 't', from_me: 1, text: 'later', sent_at: at(15) });
  assert.deepEqual(pendingReplies(store, 't').map((r) => r.id), [queued.id, unknown.id], 'queued ones stay');
  store.save('ig_messages', { thread_id: 't', from_me: 1, text: 'b', sent_at: at(21) });
  assert.deepEqual(pendingReplies(store, 't').map((r) => r.id), [queued.id]);
  assert.deepEqual(pendingReplies(store, 'other').map((r) => r.id), [elsewhere.id]);
});

test('latestRequest matches payload', async () => {
  const store = await openStore();
  store.save('service_requests', { kind: 'esign_send', status: 'sent', payload: { contract_id: 'c1', email: 'a@x' }, created_at: '2026-12-01T00:00:01.000Z' });
  const n = store.save('service_requests', { kind: 'esign_send', status: 'failed', payload: { contract_id: 'c1', email: 'b@x' }, created_at: '2026-12-01T00:00:02.000Z' });
  store.save('service_requests', { kind: 'esign_send', status: 'sent', payload: { contract_id: 'c2' }, created_at: '2026-12-01T00:00:03.000Z' });
  assert.equal(latestRequest(store, 'esign_send', { contract_id: 'c1' }).id, n.id);
  assert.equal(latestRequest(store, 'esign_send', { contract_id: 'c1', email: 'a@x' }).payload.email, 'a@x');
  assert.equal(latestRequest(store, 'esign_send', { contract_id: 'c9' }), null);
  assert.equal(latestRequest(store, 'ig_reply', {}), null);
});

test('hasWaitingRequests only for 2 minutes', async () => {
  const store = await openStore();
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  const mk = (status, device, ago) => store.save('service_requests', { kind: 'ig_reply', status, device, payload: {}, created_at: new Date(now - ago).toISOString() });
  mk('sent', 'me', 1000);
  mk('queued', 'other', 1000);
  mk('sending', 'me', 3 * 60000);
  assert.equal(hasWaitingRequests(store, 'me', now), false);
  mk('sending', 'me', 90000);
  assert.equal(hasWaitingRequests(store, 'me', now), true);
  assert.equal(hasWaitingRequests(store, 'nobody', now), false);
});

test('serverChecksDms goes stale', async () => {
  const store = await openStore();
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  assert.deepEqual(serverServices(store), {});
  assert.equal(serverChecksDms(store, now), false);
  store.setSetting('server.services', { instagram: { on: true, checkedAt: new Date(now - 9 * 60000).toISOString() } });
  assert.equal(serverRuns(store, 'instagram'), true);
  assert.equal(serverRuns(store, 'esign'), false);
  assert.equal(serverChecksDms(store, now), true);
  store.setSetting('server.services', { instagram: { on: true, checkedAt: new Date(now - 11 * 60000).toISOString() } });
  assert.equal(serverChecksDms(store, now), false);
  store.setSetting('server.services', { instagram: { on: false, checkedAt: new Date(now - 60000).toISOString() } });
  assert.equal(serverChecksDms(store, now), false);
  assert.deepEqual(SERVER_SERVICES, ['instagram', 'esign']);
  assert.equal(SERVICE_LABELS.esign, 'E-signing');
});

test('serverChecksDms: a checkedAt far in the future is stale', async () => {
  const store = await openStore();
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  store.setSetting('server.services', { instagram: { on: true, checkedAt: new Date(now + 9 * 60000).toISOString() } });
  assert.equal(serverChecksDms(store, now), true, 'a little ahead: clocks differ a bit');
  store.setSetting('server.services', { instagram: { on: true, checkedAt: new Date(now + 11 * 60000).toISOString() } });
  assert.equal(serverChecksDms(store, now), false);
  store.setSetting('server.services', { instagram: { on: true, checkedAt: 'not a date' } });
  assert.equal(serverChecksDms(store, now), false);
});

test('serverTakesReplies: the phone replies through the server only while its worker checks lately', async () => {
  const store = await openStore();
  const now = Date.parse('2026-12-10T12:00:00.000Z');
  const set = (ig) => store.setSetting('server.services', { instagram: ig });
  assert.equal(serverTakesReplies(store, now), false);
  set({ on: true, checkedAt: new Date(now - 9 * 60000).toISOString() });
  assert.equal(serverTakesReplies(store, now), true);
  // the worker stopped: the switch is still on, but nothing would send
  set({ on: true, checkedAt: new Date(now - 11 * 60000).toISOString() });
  assert.equal(serverRuns(store, 'instagram'), true);
  assert.equal(serverTakesReplies(store, now), false);
  set({ on: true, checkedAt: null });
  assert.equal(serverTakesReplies(store, now), false);
  set({ on: true, checkedAt: new Date(now + 11 * 60000).toISOString() });
  assert.equal(serverTakesReplies(store, now), false, 'a clock far ahead');
  set({ on: true, checkedAt: new Date(now + 9 * 60000).toISOString() });
  assert.equal(serverTakesReplies(store, now), true, 'a little ahead');
  set({ on: false, checkedAt: new Date(now).toISOString() });
  assert.equal(serverTakesReplies(store, now), false);
});

test('fingerprint is stable and order-independent', async () => {
  const a = await fingerprint({ token: 't', user: 'u' });
  assert.match(a, /^[0-9a-f]{12}$/);
  assert.equal(a, await fingerprint({ user: 'u', token: 't' }));
  assert.notEqual(a, await fingerprint({ token: 't2', user: 'u' }));
});

test('phoneContractSend: the computer waits for a phone send, and is warned when it may have gone', async () => {
  const store = await openStore();
  const contract = { id: 'c1', status: 'draft' };
  const now = Date.parse(store.stamp());
  const opts = (mins) => ({ now: now + mins * 60000, label: 'Documenso' });
  const warn = 'May have been sent: check Documenso before trying again.';
  assert.deepEqual(phoneContractSend(store, contract, opts(0)), { busy: false, warning: null }, 'no phone send');

  const r = queueRequest(store, 'esign_send', { contract_id: 'c1', email: 'a@b.co', send_email: true });
  assert.deepEqual(phoneContractSend(store, contract, opts(1)), { busy: true, warning: null }, 'queued: wait');
  assert.deepEqual(phoneContractSend(store, contract, opts(11)), { busy: false, warning: null }, 'queued a long time: nothing went out yet, the server would refuse a sent contract');

  store.patch('service_requests', r.id, { status: 'sending' });
  assert.deepEqual(phoneContractSend(store, contract, opts(1)), { busy: true, warning: null }, 'sending: wait');
  assert.deepEqual(phoneContractSend(store, contract, opts(11)), { busy: false, warning: warn }, 'stuck sending: may have gone');

  store.patch('service_requests', r.id, { status: 'unknown', error: warn });
  assert.deepEqual(phoneContractSend(store, contract, opts(1)), { busy: false, warning: warn });

  store.patch('service_requests', r.id, { status: 'failed', error: 'x' });
  assert.deepEqual(phoneContractSend(store, contract, opts(1)), { busy: false, warning: null });

  store.patch('service_requests', r.id, { status: 'sent' });
  assert.deepEqual(phoneContractSend(store, contract, opts(30)), { busy: true, warning: null }, 'sent, the contract not updated here yet');

  store.patch('service_requests', r.id, { status: 'sending' });
  assert.deepEqual(phoneContractSend(store, { id: 'c1', status: 'sent' }, opts(11)), { busy: false, warning: null }, 'no longer a draft: nothing to warn about');
});
