// Instagram messages, read-only on the phone for now: replies are sent from the computer, or in the
// Instagram app (the button opens the conversation there).
import React, { useEffect, useRef } from 'react';
import { Send } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Empty, cx } from '../components/ui.jsx';
import { threadName, isUnread, markRead, partLabel, replyWindow } from '../core/integrations/igmessages.js';
import { fmtAgo } from '../core/util.js';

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
  const store = useStore(['ig_threads', 'ig_messages', 'clients']);
  const { host, navigate } = useApp();
  const th = store.get('ig_threads', id);
  const end = useRef(null);
  const msgs = th ? store.list('ig_messages', { where: { thread_id: th.id }, order: 'sent_at' }) : [];
  useEffect(() => { if (th) markRead(store, th.id); }, [store, th?.id, th?.last_inbound_at]); // eslint-disable-line
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length]);
  if (!th) return <div className="m-page"><Empty>This conversation is gone.</Empty></div>;
  const client = th.client_id ? store.get('clients', th.client_id) : null;
  const w = replyWindow(th);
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
        <div ref={end} />
      </div>
      <div className="m-reply">
        <p className="hint">{w.open ? 'Replies are sent from the computer app, or in Instagram.' : 'Reply in Instagram (the 24-hour window for replying from the app has closed).'}</p>
        {th.username && <button type="button" className="btn btn-primary m-wide" onClick={() => host.openUrl(`https://ig.me/m/${encodeURIComponent(th.username)}`)}><Send size={18} aria-hidden /> Reply in Instagram</button>}
      </div>
    </div>
  );
}
