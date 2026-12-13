// The phone app: bottom tabs (Today, Messages, Pipeline, Calendar, To-do) and screens pushed on
// top of them (a job, a client, a message thread, a new inquiry). The studio lives in the app's own
// folder and is kept in step with the computers by KBSP Sync. Until the phone is paired, it shows
// only the pairing screen.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarDays, CheckSquare, Columns3, MessageCircle, Sun, ChevronLeft, Plus } from 'lucide-react';
import { AppCtx } from '../context.js';
import { UiProvider, cx } from '../components/ui.jsx';
import { SyncClient } from '../core/sync/client.js';
import { localState } from '../core/sync/local.js';
import { hasWaitingRequests } from '../core/requests.js';
import { useSyncStatus, syncLabel } from '../views/SyncSettings.jsx';
import { Pair } from './Pair.jsx';
import { Today } from './Today.jsx';
import { Messages, Thread } from './Messages.jsx';
import { Pipeline } from './Pipeline.jsx';
import { Calendar } from './Calendar.jsx';
import { Todo } from './Todo.jsx';
import { Job } from './Job.jsx';
import { ContractCheck } from './Contract.jsx';
import { Client } from './Client.jsx';
import { NewInquiry } from './NewInquiry.jsx';
import { UpdateBanner } from './UpdateBanner.jsx';
import './mobile.css';

const TABS = [
  ['today', 'Today', Sun],
  ['messages', 'Messages', MessageCircle],
  ['pipeline', 'Pipeline', Columns3],
  ['calendar', 'Calendar', CalendarDays],
  ['todo', 'To-do', CheckSquare],
];
const TAB_IDS = new Set(TABS.map(([id]) => id));

export function MobileApp({ host, session }) {
  const [boot, setBoot] = useState({ state: 'starting' });
  useEffect(() => {
    (async () => {
      let r = await session.start();
      // The phone has one studio, in the app's own folder: set it up on first start.
      if (r.state === 'setup') r = await session.setup({ dataDir: r.info.defaultDataDir, deviceName: 'Phone' });
      // Nobody else opens the phone's folder; a lock left by a crash is ours.
      if (r.state === 'locked') r = await session.open({ force: true });
      setBoot(r);
    })().catch((e) => setBoot({ state: 'error', error: e.message || String(e) }));
  }, [session]);
  if (boot.state === 'error') return <pre className="fatal">KBSP Studio could not start:\n{boot.error}</pre>;
  if (boot.state !== 'ready') return <div className="m-loading">KBSP Studio</div>;
  return <UiProvider><Shell host={host} session={session} /></UiProvider>;
}

function Shell({ host, session }) {
  const store = session.store;
  const ctx = useMemo(() => ({ host, store, config: session.config }), [host, store, session.config]);
  const sync = useMemo(() => new SyncClient(ctx), [ctx]);
  const [paired, setPaired] = useState(() => SyncClient.configured(ctx));
  const [route, setRoute] = useState({ page: 'today' });
  const stack = useRef([]);

  useEffect(() => {
    window.__kbsp = { ...(window.__kbsp || {}), sync };
    if (!paired) return undefined;
    sync.start();
    // back in the app (switched to it, screen on): catch up right away
    const onVisible = () => { if (document.visibilityState === 'visible') sync.syncOnce(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { sync.stop(); document.removeEventListener('visibilitychange', onVisible); };
  }, [sync, paired]);

  // a queued reply or contract is waiting on the server's worker: sync every 3 s until it's done
  useEffect(() => {
    if (!paired) return undefined;
    const t = setInterval(() => {
      const deviceId = localState(store).deviceId;
      if (deviceId && hasWaitingRequests(store, deviceId)) sync.syncOnce();
    }, 3000);
    return () => clearInterval(t);
  }, [sync, store, paired]);

  const navigate = useCallback((page, id, extra) => {
    if (TAB_IDS.has(page) && !id) { stack.current = []; setRoute({ page }); }
    else setRoute((cur) => { stack.current.push(cur); return { page, id, ...extra }; });
    window.scrollTo(0, 0);
  }, []);
  const back = useCallback(() => setRoute(stack.current.pop() || { page: 'today' }), []);

  // Android's back button / gesture
  useEffect(() => {
    const onPop = () => { if (stack.current.length) back(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [back]);
  useEffect(() => { if (stack.current.length) window.history.pushState({ depth: stack.current.length }, ''); }, [route]);

  // removed from sync on a computer (or a new server): start over with a new code
  const unpair = useCallback(async () => { await sync.disconnect(); stack.current = []; setRoute({ page: 'today' }); setPaired(false); }, [sync]);
  const value = { host, session, store, ctx, sync, navigate, back, route, unpair, syncing: {}, syncIntegrations: async () => ({}) };
  if (!paired) return <AppCtx.Provider value={value}><Pair onPaired={() => setPaired(true)} /></AppCtx.Provider>;

  const tab = TAB_IDS.has(route.page) ? route.page : stack.current.find((r) => TAB_IDS.has(r.page))?.page || 'today';
  const pages = {
    today: () => <Today />,
    messages: () => <Messages />,
    thread: () => <Thread id={route.id} />,
    pipeline: () => <Pipeline />,
    calendar: () => <Calendar />,
    todo: () => <Todo />,
    job: () => <Job id={route.id} />,
    contract: () => <ContractCheck id={route.id} />,
    client: () => <Client id={route.id} />,
    inquiry: () => <NewInquiry />,
  };
  const Page = pages[route.page] || pages.today;
  return (
    <AppCtx.Provider value={value}>
      <div className="m-app">
        <Header sync={sync} canGoBack={!TAB_IDS.has(route.page)} onBack={back} onNew={() => navigate('inquiry', 'new')} title={TABS.find(([id]) => id === route.page)?.[1]} />
        <UpdateBanner />
        <SyncBanner sync={sync} onPairAgain={unpair} />
        <main className="m-main"><Page /></main>
        <nav className="m-tabs">
          {TABS.map(([id, label, Icon]) => (
            <button key={id} type="button" className={cx(tab === id && 'active')} onClick={() => navigate(id)}>
              <Icon size={20} aria-hidden /><span>{label}</span>
            </button>
          ))}
        </nav>
      </div>
    </AppCtx.Provider>
  );
}

function Header({ sync, canGoBack, onBack, onNew, title }) {
  const status = useSyncStatus(sync);
  const label = syncLabel(status);
  const tone = { ok: 'good', offline: 'bad', disconnected: 'bad' }[status.state] || 'muted';
  return (
    <header className="m-head">
      {canGoBack
        ? <button type="button" className="m-back" onClick={onBack} aria-label="Back"><ChevronLeft size={22} aria-hidden /></button>
        : <span className="m-title">{title || 'KBSP Studio'}</span>}
      <span className="m-head-right">
        {label && <button type="button" className={cx('m-sync', 'tone-' + tone)} onClick={() => sync.syncOnce()} title={status.error || ''}>{label}</button>}
        {!canGoBack && <button type="button" className="m-new" onClick={onNew} aria-label="New inquiry"><Plus size={22} aria-hidden /></button>}
      </span>
    </header>
  );
}

function SyncBanner({ sync, onPairAgain }) {
  const status = useSyncStatus(sync);
  if (status.state !== 'disconnected') return null;
  return (
    <div className="m-banner bad">
      <span>{status.error || 'This phone is no longer connected to sync.'}</span>
      <button type="button" className="btn btn-small" onClick={onPairAgain}>Pair again</button>
    </div>
  );
}
