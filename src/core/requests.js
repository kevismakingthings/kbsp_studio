// Requests to the sync server's worker (Instagram replies, e-sign sends), carried in the synced
// service_requests table: the phone queues one, the worker patches status and result.
import { localState } from './sync/local.js';

const WAIT_MS = 2 * 60 * 1000;

export function queueRequest(store, kind, payload) {
  return store.save('service_requests', { kind, payload, status: 'queued', device: localState(store).deviceId || null });
}

function inOutbox(store, id) {
  return store.all('SELECT 1 AS x FROM sync_outbox WHERE id = ?', [`service_requests:${id}`]).length > 0;
}

export function requestView(store, req) {
  const error = req.error || null;
  if (req.status === 'queued') {
    return inOutbox(store, req.id)
      ? { state: 'waiting', label: 'Waiting for signal', error }
      : { state: 'queued', label: 'Sending…', error };
  }
  if (req.status === 'sending') return { state: 'sending', label: 'Sending…', error };
  if (req.status === 'sent') return { state: 'sent', label: 'Sent', error };
  if (req.status === 'failed') return { state: 'failed', label: `Not sent: ${error}`, error };
  return { state: req.status, label: error, error };
}

const byCreated = (a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.updated_at < b.updated_at ? -1 : a.updated_at > b.updated_at ? 1 : 0);

// Replies for a thread that haven't gone out and haven't been retried, oldest first. One that
// failed (or may have gone out) is dropped once a reply was sent in the thread after it.
export function pendingReplies(store, threadId) {
  const all = store.list('service_requests', { where: { kind: 'ig_reply' } });
  const retried = new Set(all.map((r) => r.payload && r.payload.retry_of).filter(Boolean));
  const lastMine = store.list('ig_messages', { where: { thread_id: threadId, from_me: 1 } })
    .map((m) => m.sent_at || m.created_at || '').sort().pop() || '';
  const settled = (r) => (r.status === 'failed' || r.status === 'unknown') && lastMine > (r.created_at || '');
  return all
    .filter((r) => r.payload && r.payload.thread_id === threadId && r.status !== 'sent' && !retried.has(r.id) && !settled(r))
    .sort(byCreated);
}

// Newest request of a kind whose payload has every key/value of match.
export function latestRequest(store, kind, match = {}) {
  const rows = store.list('service_requests', { where: { kind } })
    .filter((r) => Object.entries(match).every(([k, v]) => r.payload && r.payload[k] === v))
    .sort(byCreated);
  return rows[rows.length - 1] || null;
}

// A request this device made in the last 2 minutes is still queued or sending.
export function hasWaitingRequests(store, deviceId, now = Date.now()) {
  return store.list('service_requests', { where: { device: deviceId, status: ['queued', 'sending'] } })
    .some((r) => now - Date.parse(r.created_at) < WAIT_MS);
}

// A contract send asked for on the phone, as the computer's Send button sees it. While the server
// is on it (queued or sending, for up to 10 minutes) the computer waits. A send stuck "sending"
// longer, or one the server can't vouch for, may have gone out: the computer may send, with a
// warning. One left "queued" that long hasn't gone out, and the server never sends a contract that
// is no longer a draft, so it doesn't block.
export function phoneContractSend(store, contract, { now = Date.now(), label } = {}) {
  const none = { busy: false, warning: null };
  const req = contract && latestRequest(store, 'esign_send', { contract_id: contract.id });
  if (!req || contract.status !== 'draft') return none;
  const fresh = now - Date.parse(req.updated_at) < 10 * 60000;
  const maybe = `May have been sent: check ${label} before trying again.`;
  if (req.status === 'queued') return fresh ? { busy: true, warning: null } : none;
  if (req.status === 'sending') return fresh ? { busy: true, warning: null } : { busy: false, warning: maybe };
  if (req.status === 'unknown') return { busy: false, warning: req.error || maybe };
  if (req.status === 'sent') return { busy: true, warning: null }; // the contract's own update is on its way
  return none;
}
