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
import { useSyncStatus, syncLabel } from '../core/sync/status.js';
import { hasWaitingRequests } from '../core/requests.js';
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
const NOOP_SYNC_INTEGRATIONS = async () => ({});
const EMPTY_SYNCING = {};

function renderPage(route) {
  switch (route.page) {
    case 'messages': return <Messages />;
    case 'thread': return <Thread id={route.id} />;
    case 'pipeline': return <Pipeline />;
    case 'calendar': return <Calendar />;
    case 'todo': return <Todo />;
    case 'job': return <Job id={route.id} />;
    case 'contract': return <ContractCheck id={route.id} />;
    case 'client': return <Client id={route.id} />;
    case 'inquiry': return <NewInquiry />;
    default: return <Today />;
  }
}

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
  const [stack, setStack] = useState(() => [{ page: 'today', scrollY: 0 }]);
  const historyDepth = useRef(0);
  const ignoringPop = useRef(0);
  const route = stack[stack.length - 1];

  // Flush any pending SQLite writes before Android suspends or kills the backgrounded WebView.
  useEffect(() => {
    const flushIfDirty = () => { if (store.dirty) store.flush().catch(() => {}); };
    const onVis = () => { if (document.visibilityState === 'hidden') flushIfDirty(); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', flushIfDirty);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', flushIfDirty);
    };
  }, [store]);

  useEffect(() => {
    window.__kbsp = { ...(window.__kbsp || {}), sync };
    if (!paired) return undefined;
    sync.start();
    const onVisible = () => {
      if (document.visibilityState === 'hidden') sync.pause();
      else sync.resume();
    };
    const onOnline = () => { if (document.visibilityState !== 'hidden') sync.syncOnce(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onOnline);
    return () => {
      sync.stop();
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onOnline);
    };
  }, [sync, paired]);

  // a queued reply or contract is waiting on the server's worker: sync every 3 s until it's done
  useEffect(() => {
    if (!paired) return undefined;
    const t = setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      const deviceId = localState(store).deviceId;
      if (deviceId && hasWaitingRequests(store, deviceId)) sync.syncOnce();
    }, 3000);
    return () => clearInterval(t);
  }, [sync, store, paired]);

  const popRoute = useCallback(() => {
    document.activeElement?.blur?.();
    setStack((cur) => {
      if (cur.length <= 1) return cur;
      const prev = cur[cur.length - 2];
      requestAnimationFrame(() => window.scrollTo(0, prev.scrollY || 0));
      return cur.slice(0, -1);
    });
  }, []);

  const navigate = useCallback((page, id, extra) => {
    document.activeElement?.blur?.();
    if (TAB_IDS.has(page) && !id) {
      setStack([{ page, scrollY: 0 }]);
      window.scrollTo(0, 0);
      return;
    }
    const y = window.scrollY || 0;
    setStack((cur) => [...cur.slice(0, -1), { ...cur[cur.length - 1], scrollY: y }, { page, id, ...extra }]);
    historyDepth.current += 1;
    window.history.pushState({ kbspDepth: historyDepth.current }, '');
    window.scrollTo(0, 0);
  }, []);

  const replace = useCallback((page, id, extra) => {
    document.activeElement?.blur?.();
    setStack((cur) => [...cur.slice(0, -1), { page, id, ...extra }]);
    window.scrollTo(0, 0);
  }, []);

  const back = useCallback(() => {
    popRoute();
    if (historyDepth.current > 0) {
      historyDepth.current -= 1;
      ignoringPop.current += 1;
      window.history.back();
    }
  }, [popRoute]);

  // Android's back button / gesture
  useEffect(() => {
    const onPop = () => {
      if (ignoringPop.current > 0) {
        ignoringPop.current -= 1;
        return;
      }
      if (historyDepth.current > 0) historyDepth.current -= 1;
      popRoute();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [popRoute]);

  // removed from sync on a computer (or a new server): start over with a new code
  const unpair = useCallback(async () => {
    await sync.disconnect();
    setStack([{ page: 'today', scrollY: 0 }]);
    setPaired(false);
  }, [sync]);

  const value = useMemo(
    () => ({ host, session, store, ctx, sync, navigate, replace, back, route, unpair, syncing: EMPTY_SYNCING, syncIntegrations: NOOP_SYNC_INTEGRATIONS }),
    [host, session, store, ctx, sync, navigate, replace, back, route, unpair],
  );
  if (!paired) return <AppCtx.Provider value={value}><Pair onPaired={() => setPaired(true)} /></AppCtx.Provider>;

  const tab = TAB_IDS.has(route.page) ? route.page : stack.find((r) => TAB_IDS.has(r.page))?.page || 'today';
  return (
    <AppCtx.Provider value={value}>
      <div className="m-app">
        <SyncChrome sync={sync} canGoBack={!TAB_IDS.has(route.page)} onBack={back} onNew={() => navigate('inquiry', 'new')} title={TABS.find(([id]) => id === route.page)?.[1]} onPairAgain={unpair} />
        <main className="m-main">{renderPage(route)}</main>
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

function SyncChrome({ sync, canGoBack, onBack, onNew, title, onPairAgain }) {
  const status = useSyncStatus(sync);
  const label = syncLabel(status);
  const tone = { ok: 'good', offline: 'bad', disconnected: 'bad' }[status.state] || 'muted';
  return (
    <>
      <header className="m-head">
        {canGoBack
          ? <button type="button" className="m-back" onClick={onBack} aria-label="Back"><ChevronLeft size={22} aria-hidden /></button>
          : <span className="m-title">{title || 'KBSP Studio'}</span>}
        <span className="m-head-right">
          {label && <button type="button" className={cx('m-sync', 'tone-' + tone)} onClick={() => sync.syncOnce()} title={status.error || ''}>{label}</button>}
          {!canGoBack && <button type="button" className="m-new" onClick={onNew} aria-label="New inquiry"><Plus size={22} aria-hidden /></button>}
        </span>
      </header>
      <UpdateBanner />
      {status.state === 'disconnected' && (
        <div className="m-banner bad">
          <span>{status.error || 'This phone is no longer connected to sync.'}</span>
          <button type="button" className="btn btn-small" onClick={onPairAgain}>Pair again</button>
        </div>
      )}
    </>
  );
}
