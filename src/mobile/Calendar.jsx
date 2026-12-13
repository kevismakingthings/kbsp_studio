// The calendar as an agenda: everything from today on, by day (shoots, consults, gallery due dates,
// editing blocks, Google Calendar events). Earlier days on request.
import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Empty, cx } from '../components/ui.jsx';
import { CAL_KINDS, typeColor } from '../core/schema.js';
import { addDays, fmtClock, fmtDay, localDate, today } from '../core/util.js';

const KIND = Object.fromEntries(CAL_KINDS.map((k) => [k.id, k.label]));

export function Calendar() {
  const store = useStore(['calendar_items', 'jobs', 'clients']);
  const { navigate } = useApp();
  const [from, setFrom] = useState(today());
  const to = addDays(today(), 90);
  const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
  const clients = new Map(store.list('clients').map((c) => [c.id, c]));
  const items = store.list('calendar_items')
    .map((it) => ({ ...it, day: localDate(it.starts_at), job: it.job_id ? jobs.get(it.job_id) : null }))
    .filter((it) => it.day && it.day >= from && it.day < to && !(it.job && it.job.stage === 'lost'))
    .sort((a, b) => a.starts_at.localeCompare(b.starts_at));
  const days = [];
  for (const it of items) {
    if (!days.length || days[days.length - 1].day !== it.day) days.push({ day: it.day, items: [] });
    days[days.length - 1].items.push(it);
  }
  const t = today();
  return (
    <div className="m-page">
      {from === t && <button type="button" className="link m-earlier" onClick={() => setFrom(addDays(t, -30))}>Show the last 30 days</button>}
      {days.length === 0 && <Empty>Nothing on the calendar in the next 90 days.</Empty>}
      {days.map(({ day, items: list }) => (
        <section key={day} className={cx('m-day', day === t && 'today', day < t && 'past')}>
          <h2>{day === t ? 'Today' : fmtDay(day)}</h2>
          <ul className="m-list">
            {list.map((it) => {
              const c = it.job ? clients.get(it.job.client_id) : null;
              const allDay = !!it.all_day || it.starts_at.length <= 10;
              const title = c && !it.title.includes(c.name) ? `${c.name} · ${it.title}` : it.title;
              const color = it.kind === 'shoot' ? typeColor(it.job ? it.job.type : 'other') : null;
              return (
                <li key={it.id}>
                  <button type="button" className="m-row" disabled={!it.job} onClick={() => it.job && navigate('job', it.job.id)}>
                    <span className="m-time">{allDay ? 'All day' : fmtClock(new Date(it.starts_at))}</span>
                    <span className="m-bar" style={color ? { background: color } : undefined} aria-hidden />
                    <span className="grow m-two"><b>{title}</b><span className="muted">{KIND[it.kind] || ''}{it.location ? ' · ' + it.location : ''}</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
