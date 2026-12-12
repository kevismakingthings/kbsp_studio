import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Card, Button, Empty, Money, useUi } from '../components/ui.jsx';
import { needsYou, upcomingShoots, monthStats } from '../core/automation.js';
import { ShootConditions, TypeDot, StagePill, shootWhen } from './common.jsx';
import { typeLabel } from '../core/schema.js';
import { fmtDay, today, addDays, nowIso } from '../core/util.js';
import { Sparkline } from '../components/charts.jsx';
import { getIntegration } from '../core/integrations/context.js';

export function Today() {
  const store = useStore();
  const { navigate, session } = useApp();
  const t = today();
  const shoots = upcomingShoots(store, { from: t, days: 7 });
  const igConnected = !!getIntegration(store, 'instagram').username && !getIntegration(store, 'instagram').lastError;
  const items = needsYou(store, { integrations: { instagram: igConnected } });
  const stats = monthStats(store);
  const snaps = store.list('social_snapshots', { where: { platform: 'instagram' }, order: 'date' }).filter((s) => s.followers != null);
  const last = snaps[snaps.length - 1];
  const weekAgo = [...snaps].reverse().find((s) => s.date <= addDays(t, -7));
  const google = store.list('social_snapshots', { where: { platform: 'google' }, order: 'date desc', limit: 1 })[0];
  const ownerFirst = ((store.getSetting('business') || {}).ownerName || '').split(' ')[0];
  const greeting = new Date().getHours() < 12 ? 'Good morning' : new Date().getHours() < 18 ? 'Good afternoon' : 'Good evening';

  const go = (it) => {
    if (it.jobId) navigate('job', it.jobId);
    else if (it.route) navigate(it.route, it.threadId);
  };

  return (
    <div className="page">
      <header className="page-head">
        <div><div className="eyebrow">{fmtDay(t, { year: true })}</div><h1>{greeting}{ownerFirst ? ', ' + ownerFirst : ''}</h1></div>
      </header>

      <div className="tiles">
        <Tile label="Booked this month" value={<Money value={stats.booked} />} />
        <Tile label="Collected this month" value={<Money value={stats.paid} />} />
        <Tile label="Instagram followers" value={last ? last.followers.toLocaleString() : '-'}
          delta={last && weekAgo ? last.followers - weekAgo.followers : null} deltaLabel="vs last week"
          trend={snaps.slice(-12).map((s) => s.followers)} onClick={() => navigate('socials')} />
        <Tile label="Google rating" value={google && google.rating != null ? `${google.rating.toFixed(1)}★` : '-'} sub={google && google.review_count != null ? `${google.review_count} reviews` : 'Connect in Settings'} onClick={() => navigate('socials')} />
      </div>

      <div className="cols">
        <Card title="This week" actions={<Button small kind="ghost" onClick={() => navigate('calendar')}>Calendar</Button>}>
          {shoots.length === 0 && <Empty>No shoots in the next 7 days.</Empty>}
          {shoots.map((j) => {
            const c = store.get('clients', j.client_id);
            return (
              <button key={j.id} className="week-shoot" onClick={() => navigate('job', j.id)}>
                <div className="ws-date" title={fmtDay(j.shoot_date, { weekday: true })}><DateChip date={j.shoot_date} /><span className="ws-time">{j.start_time ? shootWhen(j).split(' · ')[1] : 'time TBD'}</span></div>
                <div className="ws-main">
                  <div><TypeDot type={j.type} /> <b>{c ? c.name : 'Client'}</b> · {j.title || typeLabel(j.type)} <StagePill stage={j.stage} /></div>
                  <div className="muted">{j.location_name || 'Location TBD'}</div>
                  <ShootConditions job={j} compact />
                </div>
              </button>
            );
          })}
        </Card>

        <Card title="Needs you">
          {items.length === 0 && <Empty>All caught up. ✓</Empty>}
          <ul className="needs">
            {items.map((it, i) => (
              <li key={i}>
                <button className={`need sev-${it.sev}`} onClick={() => go(it)}>
                  <span className="need-dot" aria-hidden />
                  <span className="grow">{it.text}</span>
                  {it.sev === 3 && <span className="need-tag">overdue</span>}
                </button>
                {it.taskId && <TaskDone id={it.taskId} />}
              </li>
            ))}
          </ul>
          {!igConnected && <QuickFollowers />}
        </Card>
      </div>
    </div>
  );
}

function TaskDone({ id }) {
  const { store } = useApp();
  return <button className="icon" title="Mark done" aria-label="Mark done" onClick={() => store.patch('tasks', id, { done_at: nowIso() })}>✓</button>;
}

export function Tile({ label, value, sub, delta, deltaLabel, trend, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag className="tile" onClick={onClick}>
      <span className="tile-label">{label}</span>
      <span className="tile-value">{value}</span>
      {delta != null && <span className={`tile-delta ${delta > 0 ? 'up' : delta < 0 ? 'down' : ''}`}>{delta > 0 ? '▲ +' : delta < 0 ? '▼ ' : ''}{delta.toLocaleString()} {deltaLabel}</span>}
      {sub && <span className="tile-sub">{sub}</span>}
      {trend && trend.length > 1 && <Sparkline values={trend} />}
    </Tag>
  );
}

function QuickFollowers() {
  const { store } = useApp();
  const { toast } = useUi();
  const [v, setV] = useState('');
  const save = () => {
    const n = parseInt(String(v).replace(/[,\s]/g, ''), 10);
    if (!Number.isFinite(n)) return;
    const d = today();
    const cur = store.list('social_snapshots', { where: { platform: 'instagram', date: d } })[0];
    store.save('social_snapshots', { ...(cur || {}), platform: 'instagram', date: d, followers: n, source: 'manual' });
    setV('');
    toast('Logged.');
  };
  return (
    <div className="quick-log">
      <span>Instagram followers today</span>
      <input inputMode="numeric" value={v} placeholder="2,431" onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      <Button small onClick={save}>Log</Button>
    </div>
  );
}

// A calendar-style date: weekday, big day number, month.
function DateChip({ date }) {
  const d = new Date(`${date}T12:00:00`);
  if (Number.isNaN(d.getTime())) return <b>{date}</b>;
  return (
    <>
      <span className="ws-dow">{d.toLocaleDateString(undefined, { weekday: 'short' })}</span>
      <b className="ws-day">{d.getDate()}</b>
      <span className="ws-mon">{d.toLocaleDateString(undefined, { month: 'short' })}</span>
    </>
  );
}
