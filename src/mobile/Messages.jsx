// Instagram messages on the phone. When the sync server runs Instagram replies, a reply is queued
// here and the server's worker sends it; otherwise (service off, window closed, no recipient ID)
// the button opens the conversation in the Instagram app.
import React, { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Empty, cx, useUi } from '../components/ui.jsx';
import { threadName, isUnread, markRead, partLabel, replyWindow, utf8Bytes, MAX_TEXT_BYTES } from '../core/integrations/igmessages.js';
import { fmtAgo, fillTemplate } from '../core/util.js';
import { queueRequest, pendingReplies, requestView } from '../core/requests.js';
import { serverRuns, serverTakesReplies } from '../core/services.js';
import { snippetContext } from '../views/common.jsx';

export function Messages() {
  const store = useStore(['ig_threads', 'clients']);
  const { navigate } = useApp();
  const threads = store.list('ig_threads').filter((t) => !t.hidden_at && t.last_at).sort((a, b) => (b.last_at || '').localeCompare(a.last_at || ''));
  return (
    <div className="m-page">
      {threads.length === 0 && <Empty>No Instagram messages yet. They come in through the computer app once Instagram is connected there.</Empty>}
      <ul className="m-list">
        {threads.map((t) => (
          <li key={t.id}>
            <button type="button" className={cx('m-row', isUnread(t) && 'unread')} onClick={() => navigate('thread', t.id)}>
              <span className="grow m-two">
                <b>{threadName(store, t)}</b>
                <span className="muted m-ellipsis">{t.last_from_me ? 'You: ' : ''}{t.last_text || ''}</span>
              </span>
              <span className="muted m-when">{fmtAgo(t.last_at)}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Thread({ id }) {
  const store = useStore(['ig_threads', 'ig_messages', 'clients', 'jobs', 'snippets', 'service_requests', 'settings']);
  const { host, navigate, sync } = useApp();
  const { toast } = useUi();
  const [text, setText] = useState('');
  // markPushed clears the outbox row without a store change: redraw after each sync round
  const [, bump] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    const off = sync?.on?.('synced', bump);
    return () => { if (typeof off === 'function') off(); };
  }, [sync]);
  const th = store.get('ig_threads', id);
  const end = useRef(null);
  const msgs = th ? store.list('ig_messages', { where: { thread_id: th.id }, order: 'sent_at' }) : [];
  useEffect(() => { if (th) markRead(store, th.id); }, [store, th?.id, th?.last_inbound_at]); // eslint-disable-line
  const pending = th ? pendingReplies(store, th.id) : [];
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length, pending.length]);
  const client = th && th.client_id ? store.get('clients', th.client_id) : null;
  const job = client ? store.list('jobs', { where: { client_id: client.id }, order: 'created_at desc' })[0] : null;
  const sctx = useMemo(() => snippetContext(store, job, client), [store, job, client]);
  if (!th) return <div className="m-page"><Empty>This conversation is gone.</Empty></div>;
  const w = replyWindow(th);
  // by the server's clock; a worker that stopped checking takes no replies
  const runs = serverTakesReplies(store, Date.parse(store.stamp()));
  const canReply = runs && w.open && !!th.igsid;
  const bytes = utf8Bytes(text);
  const snippets = store.list('snippets', { order: 'sort' });
  const send = () => {
    const t = text.trim();
    if (!t || bytes > MAX_TEXT_BYTES) return;
    try {
      queueRequest(store, 'ig_reply', { thread_id: th.id, text: t });
      setText('');
    } catch (e) { toast(e.message || String(e), { error: true }); }
  };
  const retry = (r) => {
    try { queueRequest(store, 'ig_reply', { thread_id: th.id, text: r.payload.text, retry_of: r.id }); }
    catch (e) { toast(e.message || String(e), { error: true }); }
  };
  const igButton = th.username && <button type="button" className="btn btn-primary m-wide" onClick={() => host.openUrl(`https://ig.me/m/${encodeURIComponent(th.username)}`)}><Send size={18} aria-hidden /> Reply in Instagram</button>;
  return (
    <div className="m-page m-thread">
      <div className="m-page-head">
        <h1>{threadName(store, th)}</h1>
        {client && <button type="button" className="link" onClick={() => navigate('client', client.id)}>Open client</button>}
      </div>
      <div className="m-msgs">
        {msgs.map((m) => (
          <div key={m.id} className={cx('m-msg', m.from_me ? 'mine' : 'theirs')}>
            {m.text && <div className="m-msg-text">{m.text}</div>}
            {(Array.isArray(m.attachments) ? m.attachments : []).map((p, i) => <div key={i} className="m-msg-part muted">{partLabel(p)}</div>)}
            <div className="m-msg-time">{fmtAgo(m.sent_at)}</div>
          </div>
        ))}
        {pending.map((r) => {
          const v = requestView(store, r);
          return (
            <div key={r.id} className="m-msg mine pending">
              <div className="m-msg-text">{r.payload.text}</div>
              <div className="m-msg-time">{v.label}</div>
              {(v.state === 'failed' || v.state === 'unknown') && (canReply
                ? <button type="button" className="btn btn-small" onClick={() => retry(r)}>Try again</button>
                : th.username && <button type="button" className="btn btn-small" onClick={() => host.openUrl(`https://ig.me/m/${encodeURIComponent(th.username)}`)}>Reply in Instagram</button>)}
            </div>
          );
        })}
        <div ref={end} />
      </div>
      <div className="m-reply">
        {canReply ? (
          <>
            <label className="field">
              <span>Reply</span>
              <textarea rows={3} value={text} onChange={(e) => setText(e.target.value)} />
            </label>
            {snippets.length > 0 && (
              <div className="m-chips">
                {snippets.map((sn) => <button key={sn.id} type="button" className="m-chip" onClick={() => setText(fillTemplate(sn.body, sctx))}>{sn.title}</button>)}
              </div>
            )}
            {bytes > MAX_TEXT_BYTES * 0.8 && <span className={cx('muted', bytes > MAX_TEXT_BYTES && 'bad')}>{bytes}/{MAX_TEXT_BYTES}</span>}
            <button type="button" className="btn btn-primary m-wide" disabled={!text.trim() || bytes > MAX_TEXT_BYTES} onClick={send}><Send size={18} aria-hidden /> Send</button>
          </>
        ) : (
          <>
            <p className="hint">{w.open ? 'Replies are sent from the computer app, or in Instagram.' : 'Reply in Instagram (the 24-hour window for replying from the app has closed).'}</p>
            {w.open && !serverRuns(store, 'instagram') && <p className="hint">Turn on Instagram replies in Settings → Sync on the computer to reply from here.</p>}
            {igButton}
          </>
        )}
      </div>
    </div>
  );
}
