// Today: what needs you, and the shoots in the next 7 days.
import React from 'react';
import { useApp, useStore } from '../context.js';
import { Empty } from '../components/ui.jsx';
import { needsYou, upcomingShoots, monthStats } from '../core/automation.js';
import { getIntegration } from '../core/integrations/context.js';
import { typeLabel } from '../core/schema.js';
import { fmtDay, money, today } from '../core/util.js';
import { StagePill, TypeDot, shootWhen } from '../views/common.jsx';
import { DirectionsButton, Section } from './common.jsx';

export function Today() {
  const store = useStore(['jobs', 'clients', 'contracts', 'payments', 'tasks', 'ig_threads', 'settings']);
  const { navigate } = useApp();
  const t = today();
  const shoots = upcomingShoots(store, { from: t, days: 7 });
  // Logging followers is done on the computer, so that reminder isn't shown here.
  const igConnected = !!getIntegration(store, 'instagram').username;
  const items = needsYou(store, { integrations: { instagram: igConnected } }).filter((it) => it.kind !== 'social');
  const stats = monthStats(store);
  const owner = (store.getSetting('business') || {}).ownerName || '';
  const ownerFirst = owner === 'Your Name' ? '' : owner.split(' ')[0]; // not the placeholder
  const h = new Date().getHours();
  const greeting = h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const go = (it) => {
    if (it.jobId) navigate('job', it.jobId);
    else if (it.kind === 'dm' && it.threadId) navigate('thread', it.threadId);
    else if (it.route && ['pipeline', 'messages', 'todo', 'calendar'].includes(it.route)) navigate(it.route);
  };

  return (
    <div className="m-page">
      <div className="m-hello">
        <div className="eyebrow">{fmtDay(t, { year: true })}</div>
        <h1>{greeting}{ownerFirst ? ', ' + ownerFirst : ''}</h1>
        <div className="m-stats"><span>Booked this month <b>{money(stats.booked)}</b></span><span>Collected <b>{money(stats.paid)}</b></span></div>
      </div>

      <Section title="Needs you">
        {items.length === 0 && <Empty>All caught up.</Empty>}
        <ul className="m-list">
          {items.map((it, i) => (
            <li key={i}><button type="button" className={`m-row sev-${it.sev}`} onClick={() => go(it)}><span className="grow">{it.text}</span></button></li>
          ))}
        </ul>
      </Section>

      <Section title="This week">
        {shoots.length === 0 && <Empty>No shoots in the next 7 days.</Empty>}
        {shoots.map((j) => {
          const c = store.get('clients', j.client_id);
          return (
            <div key={j.id} className="m-shoot">
              <button type="button" className="m-shoot-main" onClick={() => navigate('job', j.id)}>
                <div className="m-shoot-when">{shootWhen(j)}</div>
                <div><TypeDot type={j.type} /> <b>{c ? c.name : 'Client'}</b> · {j.title || typeLabel(j.type)}</div>
                <div className="muted">{j.location_name || 'Location TBD'}</div>
              </button>
              <div className="m-shoot-foot"><StagePill stage={j.stage} /><DirectionsButton job={j} /></div>
            </div>
          );
        })}
      </Section>
    </div>
  );
}
