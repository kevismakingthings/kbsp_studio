import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Sun, MessageCircle, ListChecks, SquareKanban, Users, CalendarDays, FilePenLine, Wallet, Heart, Settings as SettingsIcon, CircleHelp, Plus, HardDriveDownload } from 'lucide-react';
import logo from './assets/logo-128.png';
import { AppCtx } from './context.js';
import { UiProvider, useUi, Button, cx } from './components/ui.jsx';
import { Setup, Locked } from './views/Setup.jsx';
import { Today } from './views/Today.jsx';
import { Pipeline, ClientsList } from './views/Clients.jsx';
import { ClientPage } from './views/ClientPage.jsx';
import { JobPage } from './views/JobPage.jsx';
import { CalendarView } from './views/Calendar.jsx';
import { ContractsList, ContractEditor } from './views/Contracts.jsx';
import { Payments } from './views/Payments.jsx';
import { Socials } from './views/Socials.jsx';
import { Messages } from './views/Messages.jsx';
import { ImportPhotos, useCardWatcher, CardBanner } from './views/Photos.jsx';
import { autoJobFolders, getPhotoPrefs, library } from './core/photos.js';
import { Settings } from './views/Settings.jsx';
import { TodoPage } from './views/Todo.jsx';
import { Help } from './views/Help.jsx';
import { QuickInquiry } from './views/QuickInquiry.jsx';
import { syncAll } from './core/automation.js';
import { sendDueReminders } from './core/reminders.js';
import { googleStatus, syncGoogle } from './core/integrations/google.js';
import { instagramStatus, syncInstagram } from './core/integrations/instagram.js';
import { messagesStatus, syncInstagramMessages, notifyNewMessages, unreadCount } from './core/integrations/igmessages.js';
import { reviewsStatus, syncReviews } from './core/integrations/places.js';
import { checkAllPending } from './core/integrations/esign.js';
import { haStatus, syncHomeAssistant } from './core/integrations/homeassistant.js';
import { trackerStatus, syncTracker } from './core/integrations/tracker.js';
import { getIntegration } from './core/integrations/context.js';
import { SyncClient } from './core/sync/client.js';
import { fetchSentCopies } from './core/sync/files.js';
import { serverChecksDms } from './core/services.js';
import { useSyncStatus, syncLabel } from './views/SyncSettings.jsx';
import { useStore } from './context.js';
import { fmtAgo } from './core/util.js';
import { Updater } from './core/updates.js';
import { UpdateBadge } from './views/Updates.jsx';

const NAV = [
  ['today', 'Today', Sun],
  ['messages', 'Messages', MessageCircle],
  ['todo', 'To-do', ListChecks],
  ['pipeline', 'Pipeline', SquareKanban],
  ['clients', 'Clients', Users],
  ['calendar', 'Calendar', CalendarDays],
  ['contracts', 'Contracts', FilePenLine],
  ['payments', 'Payments', Wallet],
  ['socials', 'Socials', Heart],
  ['settings', 'Settings', SettingsIcon],
  ['help', 'Help & setup', CircleHelp],
];

export function App({ host, session }) {
  return <UiProvider><Boot host={host} session={session} /></UiProvider>;
}

function Boot({ host, session }) {
  const [state, setState] = useState({ state: 'loading' });
  const start = useCallback(async (fn) => {
    try { setState(await fn()); } catch (e) { console.error(e); setState({ state: 'error', error: e.message || String(e) }); }
  }, []);
  useEffect(() => { start(() => session.start()); }, [session, start]);

  if (state.state === 'loading') return <div className="boot">Opening KBSP Studio…</div>;
  if (state.state === 'error') return (
    <div className="boot boot-error">
      <h2>Couldn't open the data folder</h2><p>{state.error}</p>
      <Button onClick={() => start(() => session.start())}>Try again</Button>{' '}
      <Button onClick={() => setState({ state: 'setup', info: session.info })}>Choose another folder</Button>
    </div>
  );
  if (state.state === 'setup') return <Setup host={host} session={session} onDone={(fn) => start(fn)} />;
  if (state.state === 'locked') return <Locked lock={state.lock} session={session} onOpen={() => start(() => session.open({ force: true }))} onSwitch={() => setState({ state: 'setup', info: session.info })} />;
  return <Shell host={host} session={session} />;
}

function Shell({ host, session }) {
  const { toast, run } = useUi();
  const [route, setRoute] = useState({ page: 'today' });
  const history = useRef([]);
  const [quickAdd, setQuickAdd] = useState(false);
  const [importing, setImporting] = useState(null); // { source?, jobId? } while the import dialog is open
  const [card, setCard] = useState(null); // a memory card that was just connected
  const [banners, setBanners] = useState({ conflicts: session.conflicts, takenOver: null, saveError: null, keptLocal: null });
  const [syncing, setSyncing] = useState({});
  const store = session.store;
  const ctx = useMemo(() => ({ host, store, config: session.config }), [host, store, session.config]);
  const updater = useMemo(() => new Updater({ host, store, info: session.info || {} }), [host, store, session]);
  useEffect(() => { updater.start(); return () => updater.stop(); }, [updater]);
  // KBSP Sync (Settings → Sync): only when connected and this window is the one saving
  const sync = useMemo(() => new SyncClient(ctx), [ctx]);
  // Saves the exact copies of contracts the sync server sent; never two runs at once.
  const fetching = useRef(null);
  const fetchAgain = useRef(false);
  const fetchCopies = useCallback(() => {
    if (store.readOnly || !SyncClient.configured(ctx) || sync.status.state === 'disconnected') return Promise.resolve();
    // a call during a run (a flag may have just arrived) asks for one more run, and waits for it
    if (fetching.current) { fetchAgain.current = true; return fetching.current; }
    fetching.current = (async () => {
      do {
        fetchAgain.current = false;
        await fetchSentCopies(ctx, sync).catch((e) => console.warn('sent copies', e));
      } while (fetchAgain.current);
    })().finally(() => { fetching.current = null; });
    return fetching.current;
  }, [ctx, store, sync]);
  useEffect(() => {
    if (!store.readOnly) sync.start();
    const onFocus = () => { if (!store.readOnly) sync.syncOnce(); };
    window.addEventListener('focus', onFocus);
    window.__kbsp = { ...(window.__kbsp || {}), sync };
    // a sync that brought changes in may have flagged a contract the server sent: fetch its copy now;
    // and new messages the server found are notified here (only while it checks DMs for us)
    const offSynced = sync.on('synced', ({ pulled }) => {
      if (!pulled) return;
      fetchCopies();
      if (!store.readOnly) notifyNewMessages(ctx, { notify: serverChecksDms(store, Date.parse(store.stamp())) }).catch((e) => console.warn('igmessages', e));
    });
    return () => { if (typeof offSynced === 'function') offSynced(); sync.stop(); window.removeEventListener('focus', onFocus); };
  }, [ctx, sync, store, fetchCopies]);
  useEffect(() => { window.__kbsp = { ...(window.__kbsp || {}), updater }; }, [updater]);

  const navigate = useCallback((page, id, extra) => {
    setRoute((cur) => { history.current.push(cur); return { page, id, ...extra }; });
    document.querySelector('.main')?.scrollTo(0, 0);
  }, []);
  const back = useCallback(() => setRoute(history.current.pop() || { page: 'today' }), []);

  // ---- background work ----
  const syncIntegrations = useCallback(async ({ force = false, only, quiet = false } = {}) => {
    const due = (key, ms) => force || !getIntegration(store, key).lastSync || Date.now() - new Date(getIntegration(store, key).lastSync).getTime() > ms;
    const results = {};
    const step = async (name, statusFn, syncFn, ms) => {
      if (only && only !== name) return;
      try {
        const st = await statusFn(ctx);
        if (!st.connected || !due(name, ms)) return;
        setSyncing((s) => ({ ...s, [name]: true }));
        results[name] = await syncFn(ctx);
      } catch (e) {
        console.warn(name, e);
        store.setSetting(`integration.${name}`, { ...getIntegration(store, name), lastError: e.message }, { silent: true });
        if (force && !quiet) toast(e.message, { error: true });
      } finally { setSyncing((s) => ({ ...s, [name]: false })); }
    };
    await step('google', googleStatus, syncGoogle, 10 * 60 * 1000);
    await step('instagram', instagramStatus, syncInstagram, 6 * 3600 * 1000);
    // the sync server checks DMs while its Instagram switch is on: stand down (by the server's clock)
    // (its own check notified already: the mark for messages the server finds moves past them)
    const checkDms = async (c) => { const r = await syncInstagramMessages(c); await notifyNewMessages(c, { notify: false }); return r; };
    if (!serverChecksDms(store, Date.parse(store.stamp()))) await step('igmessages', messagesStatus, checkDms, 90 * 1000);
    else if (force && only === 'igmessages') await sync.syncOnce(); // "Check now": bring in what the server found
    await step('places', reviewsStatus, syncReviews, 24 * 3600 * 1000);
    await step('homeassistant', haStatus, syncHomeAssistant, 2 * 60 * 1000);
    // only changes are sent, so checking often is cheap (and the shoot-day step depends on the date)
    await step('tracker', trackerStatus, syncTracker, 10 * 60 * 1000);
    if (!only || only === 'esign') {
      // contracts sent from the phone: save the exact sent copy first, so the signed copy is named after it
      await fetchCopies();
      await checkAllPending(ctx).catch((e) => console.warn('esign', e));
    }
    return results;
  }, [ctx, store, sync, toast, fetchCopies]);

  useEffect(() => {
    syncAll(store);
    sendDueReminders(host, store).catch(() => {});
    const t1 = setInterval(() => { syncAll(store); sendDueReminders(host, store).catch(() => {}); }, 60 * 1000);
    const t2 = setTimeout(() => syncIntegrations(), 3000);
    const t3 = setInterval(() => syncIntegrations(), 10 * 60 * 1000);
    const t4 = setInterval(() => syncIntegrations({ only: 'homeassistant' }), 2 * 60 * 1000);
    const t5 = setInterval(() => syncIntegrations({ only: 'igmessages' }), 2 * 60 * 1000);
    const onFocus = () => session.checkExternalChanges().then((reloaded) => { if (reloaded) toast('Loaded changes from your other computer.'); }).catch(() => {});
    window.addEventListener('focus', onFocus);
    const offs = [
      session.on('taken-over', (l) => setBanners((b) => ({ ...b, takenOver: l }))),
      session.on('kept-local', (name) => setBanners((b) => ({ ...b, keptLocal: name }))),
      store.on('save-error', (m) => setBanners((b) => ({ ...b, saveError: m }))),
      store.on('saved', () => setBanners((b) => (b.saveError ? { ...b, saveError: null } : b))),
    ];
    const unClose = host.onCloseRequested(async () => { await session.close(); });
    const key = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); setQuickAdd(true); }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') { e.preventDefault(); setImporting({}); }
    };
    window.addEventListener('keydown', key);
    return () => {
      clearInterval(t1); clearTimeout(t2); clearInterval(t3); clearInterval(t4); clearInterval(t5);
      window.removeEventListener('focus', onFocus); window.removeEventListener('keydown', key);
      offs.forEach((o) => o()); if (typeof unClose === 'function') unClose(); else Promise.resolve(unClose).then((f) => f && f());
    };
  }, [host, session, store, syncIntegrations, toast]);

  // When calendar items change, push to Google a little later.
  useEffect(() => {
    let t;
    const off = store.on('change', (e) => {
      if (!e.tables || !e.tables.some((x) => x === 'calendar_items' || x === 'jobs')) return;
      clearTimeout(t);
      t = setTimeout(() => { googleStatus(ctx).then((s) => { if (s.connected) syncIntegrations({ force: true, only: 'google' }); }); }, 8000);
    });
    return () => { off(); clearTimeout(t); };
  }, [ctx, store, syncIntegrations]);

  // When a job (or its client, contract or payments) changes, update its tracker page a little later.
  useEffect(() => {
    let t;
    const off = store.on('change', (e) => {
      if (!e.tables || !e.tables.some((x) => ['jobs', 'clients', 'contracts', 'payments', 'packages'].includes(x))) return;
      clearTimeout(t);
      t = setTimeout(() => syncIntegrations({ force: true, only: 'tracker', quiet: true }), 5000);
    });
    return () => { off(); clearTimeout(t); };
  }, [store, syncIntegrations]);

  // When to-dos change, send them to Home Assistant a few seconds later.
  useEffect(() => {
    let t;
    const off = store.on('change', (e) => {
      if (!e.tables || !e.tables.some((x) => x === 'tasks' || x === 'clients')) return;
      clearTimeout(t);
      t = setTimeout(() => syncIntegrations({ force: true, only: 'homeassistant', quiet: true }), 4000);
    });
    return () => { off(); clearTimeout(t); };
  }, [store, syncIntegrations]);

  // Booked shoots get their folders in the photo library (when it's set up on this computer).
  useEffect(() => {
    if (!host.photos) return undefined;
    let t;
    const run = () => autoJobFolders(ctx).catch((e) => console.warn('photo folders', e));
    run();
    const off = store.on('change', (e) => {
      if (!e.tables || !(e.tables.includes('jobs') || e.tables.includes('settings'))) return;
      clearTimeout(t);
      t = setTimeout(run, 1500);
    });
    return () => { off(); clearTimeout(t); };
  }, [ctx, host, store]);

  // A memory card was connected: offer to import (and tell the person if the app is in the background).
  useCardWatcher({
    ctx,
    enabled: !!host.photos,
    onCard: (v, { atStart }) => {
      if (!library(ctx) || !getPhotoPrefs(store).cardPrompt) return;
      setCard(v);
      if (!atStart && !document.hasFocus()) Promise.resolve(host.notify('Memory card connected', `${v.name}: open KBSP Studio to import the photos.`)).catch(() => {});
    },
  });

  const value = { host, session, store, ctx, navigate, back, route, syncIntegrations, syncing, updater, sync, openQuickAdd: () => setQuickAdd(true), openImport: (o = {}) => setImporting(o) };
  const page = route.page;
  let body;
  if (page === 'today') body = <Today />;
  else if (page === 'todo') body = <TodoPage />;
  else if (page === 'pipeline') body = <Pipeline />;
  else if (page === 'clients') body = <ClientsList />;
  else if (page === 'client') body = <ClientPage id={route.id} />;
  else if (page === 'job') body = <JobPage id={route.id} />;
  else if (page === 'calendar') body = <CalendarView />;
  else if (page === 'contracts') body = <ContractsList tab={route.tab} />;
  else if (page === 'contract') body = <ContractEditor id={route.id} />;
  else if (page === 'payments') body = <Payments />;
  else if (page === 'socials') body = <Socials />;
  else if (page === 'messages') body = <Messages id={route.id} />;
  else if (page === 'settings') body = <Settings tab={route.tab} />;
  else if (page === 'help') body = <Help anchor={route.anchor} />;

  const activeNav = { client: 'clients', job: 'pipeline', contract: 'contracts' }[page] || page;
  return (
    <AppCtx.Provider value={value}>
      <div className="app">
        <nav className="sidebar">
          <div className="brand"><img className="brand-mark" src={logo} alt="" /><div><b>KBSP Studio</b><small>{session.config.deviceName}</small></div></div>
          <button className="btn btn-primary btn-block" onClick={() => setQuickAdd(true)} title="Ctrl/⌘ + N"><Plus size={16} strokeWidth={2.25} aria-hidden /> New inquiry</button>
          <button className="btn btn-block btn-import" onClick={() => setImporting({})} title="Ctrl/⌘ + I"><HardDriveDownload size={16} strokeWidth={2} aria-hidden /> Import photos</button>
          {NAV.map(([id, label, icon]) => (
            <button key={id} className={cx('nav', activeNav === id && 'active')} onClick={() => { history.current = []; setRoute({ page: id }); }}>
              <span className="nav-icon" aria-hidden>{React.createElement(icon, { size: 18, strokeWidth: 1.75 })}</span>{label}{id === 'messages' && <UnreadBadge />}
            </button>
          ))}
          <div className="sidebar-foot">
            <SaveState store={store} />
            <SyncState sync={sync} onOpen={() => setRoute({ page: 'settings', tab: 'sync' })} />
            <UpdateBadge onOpen={() => setRoute({ page: 'settings', tab: 'updates' })} />
            {session.info?.version && <div className="app-version" title="KBSP Studio version">Version {session.info.version}</div>}
          </div>
        </nav>
        <main className="main">
          {banners.takenOver && (
            <div className="banner banner-danger">
              KBSP Studio was opened on <b>{banners.takenOver.device || banners.takenOver.hostname}</b>. To avoid overwriting its work, this window stopped saving.
              Close the app here and keep working there, or <Button small onClick={() => window.location.reload()}>reload here</Button> to take the data back (closes it there).
            </div>
          )}
          {banners.saveError && <div className="banner banner-danger">Couldn't save to the data folder: {banners.saveError}. Your changes are kept in memory and will be saved when it's reachable again.</div>}
          {banners.keptLocal && <div className="banner">A newer copy arrived from your other computer while you had unsaved changes here. Yours was kept; theirs is in Backups ({banners.keptLocal}). <Button small onClick={() => setBanners((b) => ({ ...b, keptLocal: null }))}>OK</Button></div>}
          {banners.conflicts && banners.conflicts.length > 0 && (
            <div className="banner">Your sync app made {banners.conflicts.length === 1 ? 'a conflict copy' : `${banners.conflicts.length} conflict copies`} of the database (the app was probably open on both computers).{' '}
              <Button small onClick={() => setRoute({ page: 'settings', tab: 'data' })}>Review</Button></div>
          )}
          {card && !importing && <CardBanner card={card} onImport={() => { setImporting({ source: card }); setCard(null); }} onDismiss={() => setCard(null)} />}
          {body}
        </main>
        {quickAdd && <QuickInquiry onClose={() => setQuickAdd(false)} />}
        {importing && <ImportPhotos source={importing.source} jobId={importing.jobId} onClose={() => setImporting(null)} />}
      </div>
    </AppCtx.Provider>
  );
}

function UnreadBadge() {
  const store = useStore(['ig_threads']);
  const n = unreadCount(store);
  return n ? <span className="nav-badge" aria-label={`${n} unread`}>{n > 99 ? '99+' : n}</span> : null;
}

function SyncState({ sync, onOpen }) {
  const s = useSyncStatus(sync);
  const label = syncLabel(s);
  if (!label) return null;
  return <button type="button" className={cx('link sync-state', (s.state === 'offline' || s.state === 'disconnected') && 'bad')} onClick={onOpen} title={s.error || ''}>{label}</button>;
}

function SaveState({ store }) {
  const [s, setS] = useState({ at: null, dirty: false });
  useEffect(() => {
    const offs = [store.on('change', () => setS((x) => ({ ...x, dirty: true }))), store.on('saved', () => setS({ at: new Date().toISOString(), dirty: false }))];
    const t = setInterval(() => setS((x) => ({ ...x })), 30000);
    return () => { offs.forEach((o) => o()); clearInterval(t); };
  }, [store]);
  if (store.readOnly) return <span className="save-state bad">Not saving (open elsewhere)</span>;
  return <span className="save-state">{s.dirty ? 'Saving…' : s.at ? `Saved ${fmtAgo(s.at)}` : 'All changes saved'}</span>;
}
