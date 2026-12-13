// Instagram direct messages: read your conversations and reply from the app.
//
// Uses the same connection as the rest of Instagram (see instagram.js). With Unified login:
//   GET  graph.facebook.com/{ig-id}/conversations?platform=instagram   (list, newest first)
//   GET  graph.facebook.com/{conversation-id}?fields=messages{...}      (the latest messages)
//   POST graph.facebook.com/{ig-id}/messages {recipient:{id}, message:{text}}
// It needs the instagram_manage_messages permission in the app's Unified login configuration, and
// "Allow access to messages" turned on in the Instagram app (Settings > Messages and story replies >
// Message controls > Connected tools).
//
// Meta's rules the app follows:
// - You can only reply within 24 hours of the person's last message. After that, reply in the
//   Instagram app (it has no such limit).
// - Only the 20 most recent messages of a conversation can be read; the app keeps what it has seen,
//   so the history in the app grows over time.
// - Message requests that have been quiet for 30 days aren't returned.
// - Reading messages here doesn't mark them read in Instagram; replying does.
import { IntegrationError, afterSend, getIntegration, setIntegration } from './context.js';
import { get, post, failure, refreshToken, instagramStatus } from './instagram.js';
import { logActivity } from '../automation.js';
import { localState, setLocalState } from '../sync/local.js';
import { nowIso } from '../util.js';

export const REPLY_WINDOW_MS = 24 * 3600 * 1000;
export const MAX_TEXT_BYTES = 1000;
const KEY = 'igmessages';
const RICH = 'id,created_time,from,to,message,attachments,shares,story,is_unsupported';
const PLAIN = 'id,created_time,from,to,message';

// Meta writes times as 2026-12-12T19:11:07+0000.
export const isoTime = (s) => {
  if (s == null || s === '') return null;
  if (typeof s === 'number' || /^\d+$/.test(String(s))) return new Date(Number(s) * (String(s).length <= 10 ? 1000 : 1)).toISOString();
  const d = new Date(String(s).replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

export const utf8Bytes = (text) => new TextEncoder().encode(String(text || '')).length;

const flagged = (e, flags) => Object.assign(e, flags);

const PERMISSION_HELP = 'In your Meta app (Use cases > Instagram > API setup with Unified login), make sure the configuration includes instagram_manage_messages and generate a new token. Then, in the Instagram app, turn on Settings > Messages and story replies > Message controls > Connected tools > Allow access to messages.';

// A friendlier message for the errors people actually hit.
export function messagingError(r, t) {
  const j = (r.json && r.json()) || {};
  const e = j.error || {};
  const text = String(e.message || '');
  if (e.error_subcode === 2534022 || /outside of allowed window/i.test(text)) {
    return flagged(new IntegrationError('Instagram only allows replies within 24 hours of their last message. Reply in the Instagram app instead.', { status: r.status, detail: j }), { window: true });
  }
  if (e.code === 551 || e.error_subcode === 1545041) {
    return new IntegrationError("Instagram says this person can't receive messages right now (they may have blocked the account or deactivated theirs).", { status: r.status, detail: j });
  }
  if (e.code === 3 || e.code === 10 || e.code === 200 || e.code === 230 || /permission/i.test(text)) {
    return flagged(new IntegrationError(`Instagram didn't allow messaging (${text.replace(/^\(#\d+\)\s*/, '') || 'no permission'}). ${PERMISSION_HELP}`, { status: r.status, detail: j }), { permission: true });
  }
  return failure(r, t);
}

export async function messagesStatus(ctx) {
  const ig = await instagramStatus(ctx);
  const cfg = getIntegration(ctx.store, KEY);
  return { connected: ig.connected, lastSync: cfg.lastSync, lastError: cfg.lastError || null, myId: ig.accountId || getIntegration(ctx.store, 'instagram').userId };
}

// Quick check, used when connecting: can this token read conversations?
export async function checkMessagingAccess(ctx, t) {
  const r = await get(ctx, t, '/me/conversations', { platform: 'instagram', limit: 1 });
  return r.ok ? null : messagingError(r, t).message;
}

function myIdentity(ctx, t) {
  const cfg = getIntegration(ctx.store, 'instagram');
  return { id: String(t.kind === 'unified' ? t.ig_id : cfg.userId || ''), username: (cfg.username || '').toLowerCase() };
}
const isMe = (who, me) => !!who && ((who.id && String(who.id) === me.id) || (who.username && who.username.toLowerCase() === me.username));

// Attachments, shares and story replies, reduced to what the app shows.
export function messageParts(m) {
  const out = [];
  for (const a of (m.attachments && m.attachments.data) || []) {
    if (a.image_data) out.push({ type: a.image_data.animated_gif_url ? 'gif' : 'image', url: a.image_data.url || a.image_data.preview_url || null, preview: a.image_data.preview_url || a.image_data.url || null });
    else if (a.video_data) out.push({ type: 'video', url: a.video_data.url || null, preview: a.video_data.preview_url || null });
    else if (a.audio_data) out.push({ type: 'audio', url: a.audio_data.url || null });
    else if (a.file_url) out.push({ type: 'file', url: a.file_url, name: a.name || null });
    else out.push({ type: a.type || 'attachment', url: a.url || (a.payload && a.payload.url) || null });
  }
  for (const s of (m.shares && m.shares.data) || []) out.push({ type: 'share', url: s.link || null, name: s.name || null });
  if (m.story) {
    if (m.story.mention) out.push({ type: 'story_mention', url: m.story.mention.link || null });
    if (m.story.reply_to) out.push({ type: 'story_reply', url: m.story.reply_to.link || null });
  }
  if (m.is_unsupported) out.push({ type: 'unsupported' });
  return out;
}

export function partLabel(p) {
  return {
    image: 'Photo', gif: 'GIF', video: 'Video', audio: 'Voice message', file: 'File', share: 'Shared a post',
    story_mention: 'Mentioned you in their story', story_reply: 'Replied to your story', unsupported: "A message the API can't show (open Instagram)",
  }[p.type] || 'Attachment';
}

export function previewText(text, parts) {
  if (text && text.trim()) return text.trim().replace(/\s+/g, ' ').slice(0, 140);
  return parts && parts.length ? partLabel(parts[0]) : '';
}

const threadByExternal = (store, id) => store.list('ig_threads', { where: { external_id: id } })[0];
const messageByExternal = (store, id) => store.list('ig_messages', { where: { external_id: id } })[0];

function clientForUsername(store, username) {
  const u = String(username || '').toLowerCase();
  if (!u) return null;
  return store.list('clients').find((c) => String(c.instagram || '').replace(/^@/, '').trim().toLowerCase() === u) || null;
}

// Recompute a thread's summary from its stored messages.
export function refreshThread(store, threadId) {
  const th = store.get('ig_threads', threadId);
  if (!th) return null;
  const msgs = store.list('ig_messages', { where: { thread_id: threadId }, order: 'sent_at' });
  const last = msgs[msgs.length - 1];
  const lastIn = [...msgs].reverse().find((m) => !m.from_me);
  return store.patch('ig_threads', threadId, {
    last_at: last ? last.sent_at : th.last_at,
    last_text: last ? previewText(last.text, last.attachments) : th.last_text,
    last_from_me: last ? (last.from_me ? 1 : 0) : th.last_from_me,
    last_inbound_at: lastIn ? lastIn.sent_at : th.last_inbound_at || null,
  });
}

let messageFields = RICH;

async function fetchMessages(ctx, t, conversationId) {
  const ask = (fields) => get(ctx, t, `/${conversationId}`, { fields: `messages.limit(20){${fields}}` });
  let r = await ask(messageFields);
  if (!r.ok && messageFields === RICH && (r.json()?.error?.code === 100)) {
    messageFields = PLAIN; // an older API version without one of the extra fields
    r = await ask(messageFields);
  }
  if (!r.ok) throw messagingError(r, t);
  const list = ((r.json() || {}).messages || {}).data || [];
  // Field expansion not honoured: ask for each new message on its own.
  const out = [];
  for (const m of list) {
    if (m.from || m.message != null) { out.push(m); continue; }
    if (messageByExternal(ctx.store, m.id)) continue;
    const one = await get(ctx, t, `/${m.id}`, { fields: messageFields });
    if (one.ok) out.push(one.json());
  }
  return out;
}

// Bring conversations up to date. Returns { threads, newMessages, notified }.
export async function syncInstagramMessages(ctx, { notify = true, pages = 1 } = {}) {
  const { store } = ctx;
  const t = await refreshToken(ctx);
  const me = myIdentity(ctx, t);
  const prev = getIntegration(store, KEY);
  const firstSync = !prev.lastSync;

  const convs = [];
  let after = null;
  for (let i = 0; i < pages; i++) {
    const r = await get(ctx, t, '/me/conversations', { platform: 'instagram', fields: 'id,updated_time,participants', limit: 25, after });
    if (!r.ok) {
      const e = messagingError(r, t);
      setIntegration(store, KEY, { lastError: e.message, lastSync: e.permission ? nowIso() : prev.lastSync });
      throw e;
    }
    const j = r.json() || {};
    convs.push(...(j.data || []));
    after = j.paging && j.paging.cursors && j.paging.next ? j.paging.cursors.after : null;
    if (!after) break;
  }

  let newMessages = 0;
  const fresh = [];
  for (const c of convs) {
    const updated = isoTime(c.updated_time);
    const existing = threadByExternal(store, c.id);
    if (existing && existing.synced_at && updated && existing.synced_at >= updated) continue;
    const other = ((c.participants && c.participants.data) || []).find((p) => !isMe(p, me)) || {};
    const msgs = await fetchMessages(ctx, t, c.id);
    // who the other person is, if participants didn't say
    const fromThem = msgs.map((m) => m.from).find((f) => f && !isMe(f, me));
    const toThem = msgs.map((m) => m.to && m.to.data && m.to.data[0]).find((f) => f && !isMe(f, me));
    const person = other.id ? other : fromThem || toThem || {};

    store.batch(() => {
      let th = existing || store.save('ig_threads', { external_id: c.id });
      const username = person.username || th.username || null;
      const patch = { igsid: person.id ? String(person.id) : th.igsid, username, synced_at: updated || nowIso() };
      if (!th.client_id) {
        const client = clientForUsername(store, username);
        if (client) patch.client_id = client.id;
      }
      if (!existing && firstSync) patch.read_at = nowIso(); // don't flag years of history as unread
      th = store.patch('ig_threads', th.id, patch);
      for (const m of msgs) {
        if (!m || !m.id) continue;
        const known = messageByExternal(store, m.id);
        if (known) {
          // Meta's clock wins (a reply sent from here was stamped with this computer's time)
          const at = isoTime(m.created_time);
          if (at && known.sent_at !== at) store.patch('ig_messages', known.id, { sent_at: at });
          continue;
        }
        const fromMe = isMe(m.from, me);
        if (fromMe) {
          // a reply sent from the app whose ID came back in another form: claim it rather than doubling it
          const at = new Date(isoTime(m.created_time) || Date.now()).getTime();
          const mine = store.list('ig_messages', { where: { thread_id: th.id, from_me: 1 } })
            .find((x) => !x.claimed && x.text === (m.message || '') && Math.abs(new Date(x.sent_at).getTime() - at) < 15 * 60000 && !msgs.some((y) => y.id === x.external_id));
          if (mine) { store.patch('ig_messages', mine.id, { external_id: m.id, claimed: 1, sent_at: isoTime(m.created_time) || mine.sent_at }); continue; }
        }
        const row = store.save('ig_messages', { thread_id: th.id, external_id: m.id, from_me: fromMe ? 1 : 0, text: m.message || '', attachments: messageParts(m), sent_at: isoTime(m.created_time) || nowIso() });
        if (!fromMe) { newMessages++; if (!firstSync) fresh.push({ thread: th, msg: row }); }
      }
      refreshThread(store, th.id);
    });
  }

  const notified = notify ? await showNotifications(ctx, fresh) : 0;
  setIntegration(store, KEY, { lastSync: nowIso(), lastError: null });
  return { threads: convs.length, newMessages, notified };
}

// A desktop notification for the latest new message of each thread (three threads at most),
// unless the thread was read since. fresh: [{ thread, msg }], oldest first.
async function showNotifications({ store, host }, fresh) {
  if (!fresh.length || !host.notify) return 0;
  let notified = 0;
  const byThread = new Map();
  for (const f of fresh) byThread.set(f.thread.id, f);
  for (const { thread, msg } of [...byThread.values()].slice(0, 3)) {
    const th = store.get('ig_threads', thread.id);
    if (!th || (th.read_at && th.read_at >= msg.sent_at)) continue;
    const who = threadName(store, th);
    await Promise.resolve(host.notify(`Instagram: ${who}`, previewText(msg.text, msg.attachments) || 'New message')).catch(() => {});
    notified++;
  }
  return notified;
}

// New messages that came in through sync (the sync server checked DMs, not this computer): notify
// for those from them sent after this device's mark, then move the mark past them. The mark is kept
// in this device's own sync state. The first run only sets it (to now at the earliest), so history
// arriving later never notifies; notify: false only moves it (after this computer's own check).
export async function notifyNewMessages(ctx, { notify = true } = {}) {
  const { store } = ctx;
  const mark = localState(store).igNotifiedAt || null;
  const inbound = store.list('ig_messages', { where: { from_me: 0 }, order: 'sent_at' }).filter((m) => m.sent_at);
  const latest = inbound.length ? inbound[inbound.length - 1].sent_at : '';
  if (!mark) {
    const now = store.stamp();
    setLocalState(store, { igNotifiedAt: latest > now ? latest : now });
    return { notified: 0 };
  }
  const fresh = inbound.filter((m) => m.sent_at > mark)
    .map((msg) => ({ thread: store.get('ig_threads', msg.thread_id), msg }))
    .filter((f) => f.thread);
  if (latest > mark) setLocalState(store, { igNotifiedAt: latest });
  return { notified: notify ? await showNotifications(ctx, fresh) : 0 };
}

export function threadName(store, th) {
  const c = th.client_id ? store.get('clients', th.client_id) : null;
  if (c) return c.name;
  return th.username ? '@' + th.username : 'Instagram user';
}

export const isUnread = (th) => !!th.last_inbound_at && !th.hidden_at && (!th.read_at || th.read_at < th.last_inbound_at);
export const unreadCount = (store) => store.list('ig_threads').filter(isUnread).length;

// When the 24-hour reply window closes (null if they never wrote).
export function replyWindow(th, now = Date.now()) {
  if (!th || !th.last_inbound_at) return { open: false, closesAt: null, msLeft: 0 };
  const closesAt = new Date(th.last_inbound_at).getTime() + REPLY_WINDOW_MS;
  return { open: closesAt > now, closesAt: new Date(closesAt).toISOString(), msLeft: Math.max(0, closesAt - now) };
}

export function markRead(store, threadId) {
  const th = store.get('ig_threads', threadId);
  // (never earlier than their last message, in case this computer's clock is behind Meta's)
  if (th && isUnread(th)) { const n = nowIso(); store.patch('ig_threads', threadId, { read_at: n > th.last_inbound_at ? n : th.last_inbound_at }); }
}

export function linkClient(store, threadId, clientId) {
  const th = store.patch('ig_threads', threadId, { client_id: clientId || null });
  if (clientId && th.username) {
    const c = store.get('clients', clientId);
    if (c && !c.instagram) store.patch('clients', clientId, { instagram: th.username });
  }
  return th;
}

export async function sendInstagramMessage(ctx, threadId, rawText) {
  const { store } = ctx;
  const text = String(rawText || '').trim();
  if (!text) throw new IntegrationError('Write a message first.');
  if (utf8Bytes(text) > MAX_TEXT_BYTES) throw new IntegrationError(`Instagram messages can be up to ${MAX_TEXT_BYTES} bytes. Shorten it, or send it in two parts.`);
  const th = store.get('ig_threads', threadId);
  if (!th || !th.igsid) throw new IntegrationError("This conversation can't be answered from the app (the other person's ID is missing). Reply in Instagram.");
  if (!replyWindow(th).open) throw flagged(new IntegrationError('Instagram only allows replies within 24 hours of their last message. Reply in the Instagram app instead.'), { window: true });
  const t = await refreshToken(ctx);
  const r = await post(ctx, t, '/me/messages', { recipient: { id: th.igsid }, message: { text } });
  if (!r.ok) throw messagingError(r, t);
  // Instagram has it now: an error from here on must not read as "not sent"
  let j;
  try {
    j = r.json() || {};
    const at = nowIso();
    store.batch(() => {
      store.save('ig_messages', { thread_id: th.id, external_id: j.message_id || null, from_me: 1, text, attachments: [], sent_at: at, claimed: 0 });
      refreshThread(store, th.id);
      store.patch('ig_threads', th.id, { read_at: at });
      if (th.client_id) {
        const job = store.list('jobs', { where: { client_id: th.client_id }, order: 'created_at desc' }).find((x) => x.stage !== 'lost' && x.stage !== 'closed');
        logActivity(store, { client_id: th.client_id, job_id: job ? job.id : null, kind: 'dm', body: text.length > 200 ? text.slice(0, 197) + '…' : text });
      }
    });
  } catch (e) { throw afterSend(e); }
  return { messageId: j.message_id || null };
}
