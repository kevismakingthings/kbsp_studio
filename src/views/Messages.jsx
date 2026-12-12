// Instagram direct messages: an inbox, the conversation, and a reply box.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, RefreshCw, Send } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Button, Empty, Pill, Select, Tabs, cx, useUi } from '../components/ui.jsx';
import { QuickInquiry } from './QuickInquiry.jsx';
import { snippetContext } from './common.jsx';
import { GuideLink } from './Help.jsx';
import { getIntegration } from '../core/integrations/context.js';
import {
  messagesStatus, sendInstagramMessage, markRead, linkClient, threadName, isUnread, replyWindow,
  partLabel, utf8Bytes, MAX_TEXT_BYTES,
} from '../core/integrations/igmessages.js';
import { fillTemplate, fmtAgo } from '../core/util.js';

const FILTERS = [['all', 'All'], ['unread', 'Unread'], ['reply', 'Needs reply']];

const hoursLeft = (ms) => (ms >= 3600000 ? `${Math.floor(ms / 3600000)}h` : `${Math.max(1, Math.round(ms / 60000))}m`);
const timeOf = (iso) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return sameDay ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};
const igLink = (th) => (th && th.username ? `https://ig.me/m/${encodeURIComponent(th.username)}` : 'https://www.instagram.com/direct/inbox/');

export function Messages({ id }) {
  const store = useStore(['ig_threads', 'ig_messages', 'clients', 'settings']);
  const { ctx, navigate, syncIntegrations, syncing } = useApp();
  const { run } = useUi();
  const [status, setStatus] = useState(null);
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(id || null);
  useEffect(() => { if (id) setSelected(id); }, [id]);
  useEffect(() => { messagesStatus(ctx).then(setStatus).catch(() => setStatus({ connected: false })); }, [ctx, syncing.igmessages, syncing.instagram]);

  const cfg = getIntegration(store, 'igmessages');
  const threads = store.list('ig_threads').filter((t) => !t.hidden_at && t.last_at).sort((a, b) => (b.last_at || '').localeCompare(a.last_at || ''));
  const shown = threads.filter((t) => {
    if (filter === 'unread' && !isUnread(t)) return false;
    if (filter === 'reply' && (t.last_from_me || !t.last_inbound_at)) return false;
    if (!q.trim()) return true;
    const s = q.trim().toLowerCase();
    return threadName(store, t).toLowerCase().includes(s) || (t.username || '').toLowerCase().includes(s) || (t.last_text || '').toLowerCase().includes(s);
  });
  const current = selected ? store.get('ig_threads', selected) : null;
  const unread = threads.filter(isUnread).length;

  const refresh = () => run(() => syncIntegrations({ force: true, only: 'igmessages' }), 'Messages updated');

  if (status && !status.connected) {
    return (
      <div className="page">
        <header className="page-head"><h1>Messages</h1></header>
        <Empty>
          Connect Instagram to read and answer your DMs here.{' '}
          <Button onClick={() => navigate('settings', null, { tab: 'connections' })}>Connect Instagram</Button>
        </Empty>
      </div>
    );
  }

  return (
    <div className="page page-messages">
      <header className="page-head">
        <div><div className="eyebrow">Instagram</div><h1>Messages{unread ? <span className="muted"> · {unread} unread</span> : null}</h1></div>
        <div className="toolbar">
          {cfg.lastSync && <span className="muted small">Checked {fmtAgo(cfg.lastSync)}</span>}
          <Button onClick={refresh} disabled={syncing.igmessages}><RefreshCw size={15} aria-hidden /> {syncing.igmessages ? 'Checking…' : 'Check now'}</Button>
        </div>
      </header>
      {cfg.lastError && <div className="banner banner-danger">{cfg.lastError} <GuideLink anchor="instagram-messages">Help</GuideLink></div>}
      <div className="inbox">
        <aside className="inbox-list">
          <div className="inbox-tools">
            <input type="search" placeholder="Search messages" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search messages" />
            <Tabs tabs={FILTERS} value={filter} onChange={setFilter} />
          </div>
          {shown.length === 0 && <Empty>{threads.length ? 'Nothing here.' : cfg.lastSync ? 'No conversations yet.' : 'Loading your conversations…'}</Empty>}
          <ul>
            {shown.map((t) => {
              const w = replyWindow(t);
              return (
                <li key={t.id}>
                  <button className={cx('thread-row', current && current.id === t.id && 'active', isUnread(t) && 'unread')} onClick={() => setSelected(t.id)}>
                    <span className="avatar" aria-hidden>{threadName(store, t).replace(/^@/, '').slice(0, 1).toUpperCase()}</span>
                    <span className="grow">
                      <span className="thread-top"><b>{threadName(store, t)}</b><span className="muted small">{fmtAgo(t.last_at)}</span></span>
                      <span className="thread-preview">{t.last_from_me ? 'You: ' : ''}{t.last_text}</span>
                      {!t.last_from_me && w.open && <span className="thread-window">Reply within {hoursLeft(w.msLeft)}</span>}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </aside>
        <section className="inbox-thread">
          {current ? <Conversation key={current.id} thread={current} /> : <Empty>Pick a conversation.</Empty>}
        </section>
      </div>
    </div>
  );
}

function Conversation({ thread }) {
  const store = useStore(['ig_threads', 'ig_messages', 'clients', 'jobs', 'snippets']);
  const { ctx, host, navigate } = useApp();
  const { run, toast } = useUi();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [inquiry, setInquiry] = useState(false);
  const [, tick] = useState(0);
  const end = useRef(null);
  const msgs = store.list('ig_messages', { where: { thread_id: thread.id }, order: 'sent_at' });
  const client = thread.client_id ? store.get('clients', thread.client_id) : null;
  const job = client ? store.list('jobs', { where: { client_id: client.id }, order: 'created_at desc' })[0] : null;
  const w = replyWindow(thread);
  const bytes = utf8Bytes(text);
  const snippets = store.list('snippets', { order: 'sort' });
  const sctx = useMemo(() => snippetContext(store, job, client), [store, job, client]);

  useEffect(() => { markRead(store, thread.id); }, [store, thread.id, thread.last_inbound_at]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [msgs.length]);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 60000); return () => clearInterval(t); }, []);

  const send = async () => {
    if (!text.trim() || sending) return;
    setSending(true);
    try {
      await sendInstagramMessage(ctx, thread.id, text);
      setText('');
    } catch (e) {
      toast(e.message, { error: true });
    } finally { setSending(false); }
  };

  const clients = store.list('clients', { order: 'name' }).filter((c) => !c.archived_at || c.id === thread.client_id);

  return (
    <div className="convo">
      <header className="convo-head">
        <div>
          <h2>{threadName(store, thread)}</h2>
          <div className="muted small">
            {thread.username && client ? `@${thread.username} · ` : ''}
            {w.open ? <Pill tone={w.msLeft < 4 * 3600000 ? 'warn' : 'good'}>Reply window: {hoursLeft(w.msLeft)} left</Pill> : thread.last_inbound_at ? <Pill tone="muted">Reply window closed</Pill> : null}
          </div>
        </div>
        <div className="toolbar">
          {client
            ? <Button small onClick={() => navigate('client', client.id)}>Open client</Button>
            : <Button small kind="primary" onClick={() => setInquiry(true)}>New inquiry</Button>}
          <Select value={thread.client_id || ''} aria-label="Linked client" placeholder={client ? 'Unlink client' : 'Link to a client…'}
            options={clients.map((c) => [c.id, c.name])}
            onChange={(v) => run(() => linkClient(store, thread.id, v || null), v ? 'Linked' : 'Unlinked')} />
          <Button small kind="ghost" onClick={() => host.openUrl(igLink(thread))} title="Open this chat in Instagram"><ExternalLink size={14} aria-hidden /> Instagram</Button>
        </div>
      </header>

      <ol className="bubbles">
        {msgs.length === 0 && <li className="muted">No messages saved yet.</li>}
        {msgs.map((m) => (
          <li key={m.id} className={cx('bubble', m.from_me ? 'mine' : 'theirs')}>
            {(m.attachments || []).map((p, i) => (
              <div key={i} className="bubble-part">
                {(p.type === 'image' || p.type === 'gif') && (p.preview || p.url)
                  ? <button className="bubble-img" onClick={() => p.url && host.openUrl(p.url)} title="Open"><img src={p.preview || p.url} alt={partLabel(p)} loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.replaceWith(document.createTextNode(partLabel(p))); }} /></button>
                  : p.url ? <button className="link" onClick={() => host.openUrl(p.url)}>{partLabel(p)} ↗</button> : <i>{partLabel(p)}</i>}
              </div>
            ))}
            {m.text && <div className="bubble-text">{m.text}</div>}
            <time title={new Date(m.sent_at).toLocaleString()}>{timeOf(m.sent_at)}</time>
          </li>
        ))}
        <li ref={end} aria-hidden />
      </ol>

      {w.open ? (
        <div className="composer">
          <textarea rows={3} value={text} placeholder={`Message ${threadName(store, thread)}…`} aria-label="Reply"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(); } }} />
          <div className="composer-row">
            {snippets.length > 0 && (
              <Select value="" aria-label="Saved reply" placeholder="Insert a saved reply…" options={snippets.map((s) => [s.id, s.title])}
                onChange={(v) => { const s = snippets.find((x) => x.id === v); if (s) setText((cur) => (cur.trim() ? cur.trimEnd() + '\n\n' : '') + fillTemplate(s.body, sctx)); }} />
            )}
            <span className={cx('muted small', bytes > MAX_TEXT_BYTES && 'bad')}>{bytes > MAX_TEXT_BYTES * 0.8 ? `${bytes}/${MAX_TEXT_BYTES}` : 'Ctrl/⌘ + Enter to send'}</span>
            <Button kind="primary" onClick={send} disabled={sending || !text.trim() || bytes > MAX_TEXT_BYTES}><Send size={15} aria-hidden /> {sending ? 'Sending…' : 'Send'}</Button>
          </div>
        </div>
      ) : (
        <div className="composer closed">
          <p>
            {thread.last_inbound_at
              ? <>Their last message was {fmtAgo(thread.last_inbound_at)}. Instagram only lets apps reply within 24 hours of the other person's last message, so answer this one in the Instagram app.</>
              : <>Instagram only lets apps reply after the other person writes to you.</>}
          </p>
          <Button onClick={() => host.openUrl(igLink(thread))}><ExternalLink size={15} aria-hidden /> Reply in Instagram</Button>
        </div>
      )}
      {inquiry && (
        <QuickInquiry
          initial={{ name: '', contact: thread.username ? '@' + thread.username : '', source: 'Instagram', notes: msgs.filter((m) => !m.from_me && m.text).slice(-1).map((m) => m.text.slice(0, 300))[0] || '' }}
          onClose={() => setInquiry(false)}
          onCreated={(c) => { linkClient(store, thread.id, c.id); toast(`Added ${c.name} as an inquiry`); }}
        />
      )}
    </div>
  );
}
