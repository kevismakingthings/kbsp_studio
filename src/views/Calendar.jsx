import React, { useEffect, useMemo, useRef, useState } from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/daygrid';
import timeGridPlugin from '@fullcalendar/timegrid';
import listPlugin from '@fullcalendar/list';
import interactionPlugin from '@fullcalendar/interaction';
import { useApp, useStore } from '../context.js';
import { Button, Field, Select, Check, Modal, useUi, AutoGrow } from '../components/ui.jsx';
import { CAL_KINDS, typeColor } from '../core/schema.js';
import { getPrefs } from '../core/seed.js';
import { sunTimes } from '../core/sun.js';
import { getIntegration } from '../core/integrations/context.js';
import { googleStatus } from '../core/integrations/google.js';
import { syncJob } from '../core/automation.js';
import { useReschedule } from './common.jsx';
import { addDays, fmtAgo, fmtClock, ymd } from '../core/util.js';

const KIND_COLORS = { consult: '#7a6ff0', editing: '#8a8f98', gallery_due: '#d9822b', post: '#c2569b', blocked: '#5c6470' };
const pad = (n) => String(n).padStart(2, '0');
const toLocal = (d) => `${ymd(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
const timeOf = (s) => (s && s.length > 10 ? s.slice(11, 16) : '');
const dateOf = (s) => (s || '').slice(0, 10);

export function CalendarView() {
  const store = useStore(['calendar_items', 'jobs', 'clients', 'settings']);
  const { navigate, syncIntegrations, syncing, ctx } = useApp();
  const [gConnected, setGConnected] = useState(false);
  useEffect(() => { googleStatus(ctx).then((s) => setGConnected(s.connected)).catch(() => {}); }, [ctx]);
  const { run } = useUi();
  const reschedule = useReschedule();
  const [editing, setEditing] = useState(null);
  const [range, setRange] = useState(null);
  const [showGolden, setShowGolden] = useState(true);
  const calRef = useRef(null);
  const prefs = getPrefs(store);
  const google = getIntegration(store, 'google');

  const items = store.list('calendar_items');
  const jobs = Object.fromEntries(store.list('jobs').map((j) => [j.id, j]));
  const events = useMemo(() => {
    const out = items.map((it) => {
      const job = it.job_id ? jobs[it.job_id] : null;
      const tentative = job && it.kind === 'shoot' && ['inquiry', 'quoted', 'contract_sent'].includes(job.stage);
      const color = it.kind === 'shoot' ? typeColor(job ? job.type : 'other') : KIND_COLORS[it.kind] || '#5c6470';
      const allDay = !!it.all_day || it.starts_at.length <= 10;
      return {
        id: it.id, title: (tentative ? '? ' : '') + it.title, start: it.starts_at,
        end: allDay ? (it.ends_at && it.ends_at > it.starts_at ? addDays(dateOf(it.ends_at), 1) : undefined) : it.ends_at || undefined,
        allDay, backgroundColor: tentative ? 'transparent' : color, borderColor: color, textColor: tentative ? color : '#fff',
        classNames: [tentative ? 'ev-tentative' : '', `ev-${it.kind}`, it.source === 'google' ? 'ev-google' : ''],
        extendedProps: { item: it, job },
      };
    });
    // golden hour bands (home location unless a shoot that day is pinned somewhere)
    if (showGolden && range && prefs.homeLocation && prefs.homeLocation.lat != null) {
      for (let d = new Date(range.start); d < range.end; d.setDate(d.getDate() + 1)) {
        const day = ymd(d);
        const pinned = Object.values(jobs).find((j) => j.shoot_date === day && j.lat != null && j.stage !== 'lost');
        const s = sunTimes(day, pinned ? pinned.lat : prefs.homeLocation.lat, pinned ? pinned.lng : prefs.homeLocation.lng);
        if (s && s.eveningGoldenStart && s.sunset) {
          out.push({ id: 'gold-' + day, start: toLocal(s.eveningGoldenStart), end: toLocal(s.sunset), display: 'background', classNames: ['ev-golden'],
            extendedProps: { golden: `Golden hour ${fmtClock(s.eveningGoldenStart)}, sunset ${fmtClock(s.sunset)}${pinned ? ' at ' + (pinned.location_name || 'the shoot') : ''}` } });
        }
      }
    }
    return out;
  }, [items, jobs, showGolden, range, prefs.homeLocation]); // eslint-disable-line

  const onMove = async (info) => {
    const { item, job } = info.event.extendedProps;
    const start = info.event.start, end = info.event.end;
    const allDay = info.event.allDay;
    const newStart = allDay ? ymd(start) : toLocal(start);
    try {
      if (item.auto_key && item.auto_key.startsWith('shoot:') && job) {
        const minutes = !allDay && end ? Math.round((end - start) / 60000) : null;
        const ok = await reschedule(job, ymd(start), allDay ? null : timeOf(newStart));
        if (!ok) return info.revert();
        if (minutes && minutes !== job.coverage_minutes) { store.patch('jobs', job.id, { coverage_minutes: minutes }); syncJob(store, job.id); }
      } else if (item.auto_key && item.auto_key.startsWith('gallery:') && job) {
        store.patch('jobs', job.id, { delivery_due: ymd(start), delivery_due_manual: 1 });
        syncJob(store, job.id);
      } else if (item.auto_key) {
        info.revert();
      } else {
        const newEnd = allDay ? (end ? addDays(ymd(end), -1) : newStart) : end ? toLocal(end) : null;
        store.patch('calendar_items', item.id, { starts_at: newStart, ends_at: newEnd, all_day: allDay ? 1 : 0 });
      }
    } catch (e) { info.revert(); throw e; }
  };

  return (
    <div className="page page-wide">
      <header className="page-head">
        <h1>Calendar</h1>
        <div className="row">
          <Check checked={showGolden} onChange={setShowGolden}>Golden hour</Check>
          {gConnected ? (
            <Button onClick={() => run(() => syncIntegrations({ force: true, only: 'google' }), 'Google Calendar synced')} disabled={syncing.google}>
              {syncing.google ? 'Syncing…' : 'Sync Google'}{google.lastSync ? <span className="muted small"> · {fmtAgo(google.lastSync)}</span> : null}
            </Button>
          ) : <Button kind="ghost" onClick={() => navigate('settings', null, { tab: 'connections' })}>Connect Google Calendar</Button>}
          <Button kind="primary" onClick={() => setEditing({ kind: 'consult', title: '', starts_at: ymd(new Date()) + 'T10:00:00', ends_at: ymd(new Date()) + 'T10:30:00', all_day: 0 })}>+ Add</Button>
        </div>
      </header>
      {google.lastError && <div className="banner banner-danger">Google Calendar: {google.lastError}</div>}
      <div className="calendar-wrap">
        <FullCalendar
          ref={calRef}
          plugins={[dayGridPlugin, timeGridPlugin, listPlugin, interactionPlugin]}
          initialView="dayGridMonth"
          headerToolbar={{ left: 'prev,next today', center: 'title', right: 'dayGridMonth,timeGridWeek,listMonth' }}
          buttonText={{ today: 'Today', month: 'Month', week: 'Week', list: 'List' }}
          height="auto"
          firstDay={0}
          nowIndicator
          dayMaxEvents={4}
          slotMinTime="06:00:00"
          slotMaxTime="22:00:00"
          scrollTime="08:00:00"
          editable
          selectable
          eventStartEditable
          eventDurationEditable
          events={events}
          datesSet={(r) => setRange((cur) => (cur && +cur.start === +r.start && +cur.end === +r.end ? cur : { start: r.start, end: r.end }))}
          eventDrop={(info) => run(() => onMove(info))}
          eventResize={(info) => run(() => onMove(info))}
          eventAllow={(span, ev) => !ev.extendedProps.item?.auto_key || /^(shoot|gallery):/.test(ev.extendedProps.item.auto_key)}
          select={(sel) => {
            const allDay = sel.allDay;
            setEditing({ kind: allDay ? 'blocked' : 'consult', title: '', all_day: allDay ? 1 : 0,
              starts_at: allDay ? sel.startStr : toLocal(sel.start), ends_at: allDay ? addDays(sel.endStr, -1) : toLocal(sel.end) });
            calRef.current?.getApi().unselect();
          }}
          eventClick={(info) => {
            const { item, job } = info.event.extendedProps;
            if (!item) return;
            if (item.job_id && item.auto_key && job) navigate('job', job.id);
            else setEditing(item);
          }}
          eventDidMount={(info) => {
            const p = info.event.extendedProps;
            info.el.title = p.golden || [info.event.title, p.item && p.item.location, p.item && p.item.source === 'google' ? '(added in Google Calendar)' : ''].filter(Boolean).join('\n');
          }}
        />
      </div>
      <Legend />
      {editing && <ItemModal item={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function Legend() {
  return (
    <div className="legend muted small">
      <span><i className="sw ev-solid" /> Booked shoot (colored by type)</span>
      <span><i className="sw ev-dashed" /> Tentative (not booked yet)</span>
      <span><i className="sw" style={{ background: KIND_COLORS.gallery_due }} /> Gallery due</span>
      <span><i className="sw" style={{ background: KIND_COLORS.consult }} /> Consult</span>
      <span><i className="sw" style={{ background: KIND_COLORS.blocked }} /> Blocked</span>
      <span><i className="sw golden" /> Golden hour</span>
      <span>Drag a shoot to reschedule it. Shoots and gallery dates come from jobs.</span>
    </div>
  );
}

function ItemModal({ item, onClose }) {
  const { store, navigate } = useApp();
  const { ask } = useUi();
  const [it, setIt] = useState({ ...item });
  const set = (k, v) => setIt((x) => ({ ...x, [k]: v }));
  const allDay = !!it.all_day;
  const jobs = store.list('jobs', { order: 'shoot_date desc' }).filter((j) => j.stage !== 'lost');
  const clients = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const save = () => {
    if (!it.title.trim()) return;
    let { starts_at, ends_at } = it;
    if (allDay) { starts_at = dateOf(starts_at); ends_at = ends_at ? dateOf(ends_at) : starts_at; }
    else if (starts_at.length <= 10) { starts_at += 'T10:00:00'; ends_at = starts_at.slice(0, 11) + '11:00:00'; }
    if (ends_at && ends_at < starts_at) ends_at = starts_at;
    store.save('calendar_items', { ...it, starts_at, ends_at, all_day: allDay ? 1 : 0, source: it.source || 'manual' });
    onClose();
  };
  const remove = async () => {
    if (await ask(`Delete “${it.title}”?${it.source === 'google' ? ' It is also removed from Google Calendar.' : ''}`, { danger: true, ok: 'Delete' })) { store.remove('calendar_items', it.id); onClose(); }
  };
  const setTime = (which, t) => set(which, `${dateOf(it[which] || it.starts_at)}T${t}:00`);
  return (
    <Modal title={it.id ? 'Edit calendar item' : 'Add to calendar'} onClose={onClose}
      footer={<>{it.id && <Button kind="ghost-danger" onClick={remove}>Delete</Button>}<span className="grow" /><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save} disabled={!it.title.trim()}>Save</Button></>}>
      <div className="form">
        <Field label="What" wide><input autoFocus value={it.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Consult call with Maya" onKeyDown={(e) => e.key === 'Enter' && save()} /></Field>
        <Field label="Kind"><Select value={it.kind} onChange={(v) => set('kind', v)} options={CAL_KINDS.filter((k) => k.id !== 'shoot' && k.id !== 'gallery_due').map((k) => [k.id, k.label])} /></Field>
        <Field label="Job (optional)"><Select value={it.job_id} placeholder="-" onChange={(v) => set('job_id', v)} options={jobs.slice(0, 80).map((j) => [j.id, `${(clients[j.client_id] || {}).name || 'Client'}${j.shoot_date ? ' · ' + j.shoot_date : ''}`])} /></Field>
        <Field label="Date"><input type="date" value={dateOf(it.starts_at)} onChange={(e) => {
          const d = e.target.value; if (!d) return;
          setIt((x) => ({ ...x, starts_at: d + (x.starts_at || '').slice(10), ends_at: x.ends_at ? (dateOf(x.ends_at) === dateOf(x.starts_at) ? d + x.ends_at.slice(10) : x.ends_at) : d }));
        }} /></Field>
        <Check checked={allDay} onChange={(v) => setIt((x) => ({ ...x, all_day: v ? 1 : 0, starts_at: v ? dateOf(x.starts_at) : dateOf(x.starts_at) + 'T10:00:00', ends_at: v ? dateOf(x.ends_at || x.starts_at) : dateOf(x.starts_at) + 'T11:00:00' }))}>All day</Check>
        {allDay ? (
          <Field label="Until"><input type="date" value={dateOf(it.ends_at || it.starts_at)} min={dateOf(it.starts_at)} onChange={(e) => set('ends_at', e.target.value)} /></Field>
        ) : (<>
          <Field label="Start"><input type="time" value={timeOf(it.starts_at)} onChange={(e) => setTime('starts_at', e.target.value)} /></Field>
          <Field label="End"><input type="time" value={timeOf(it.ends_at)} onChange={(e) => setTime('ends_at', e.target.value)} /></Field>
        </>)}
        <Field label="Where" wide><input value={it.location || ''} onChange={(e) => set('location', e.target.value)} /></Field>
        <Field label="Notes" wide><AutoGrow rows={2} value={it.notes || ''} onChange={(e) => set('notes', e.target.value)} /></Field>
      </div>
      {it.job_id && <p><button className="link" onClick={() => { onClose(); navigate('job', it.job_id); }}>Open the job →</button></p>}
      {it.source === 'google' && <p className="hint">Added in Google Calendar. Changes here sync back.</p>}
    </Modal>
  );
}
