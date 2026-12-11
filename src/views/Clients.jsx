import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Select, Check, Money, Empty, Pill, useUi } from '../components/ui.jsx';
import { STAGES, STAGE_INDEX, SOURCES, typeLabel, stageLabel, LOST_REASONS } from '../core/schema.js';
import { jobMoney, setStage } from '../core/automation.js';
import { TypeDot, TYPE_OPTIONS, shootWhen } from './common.jsx';
import { fmtAgo, fmtDay, money } from '../core/util.js';
import { BarList } from '../components/charts.jsx';

function matches(q, ...vals) {
  if (!q) return true;
  const s = q.toLowerCase();
  return vals.some((v) => v && String(v).toLowerCase().includes(s));
}

export function Pipeline() {
  const store = useStore();
  const { navigate, openQuickAdd } = useApp();
  const { ask } = useUi();
  const [q, setQ] = useState('');
  const [type, setType] = useState(null);
  const [showDone, setShowDone] = useState(false);
  const [drag, setDrag] = useState(null);
  const clients = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const jobs = store.list('jobs').filter((j) => (!type || j.type === type) && matches(q, (clients[j.client_id] || {}).name, j.title, j.location_name));
  const stages = STAGES.filter((s) => showDone || !['closed', 'lost'].includes(s.id));

  const drop = async (stage) => {
    const job = jobs.find((j) => j.id === drag);
    setDrag(null);
    if (!job || job.stage === stage) return;
    let reason;
    if (stage === 'lost') {
      reason = await ask('Why was it lost?', { title: 'Mark as lost', choices: [...LOST_REASONS.map((r) => [r, r]), [null, 'Cancel']] });
      if (!reason) return;
    }
    setStage(store, job, stage, { reason });
  };

  return (
    <div className="page page-wide">
      <header className="page-head">
        <h1>Pipeline</h1>
        <div className="toolbar">
          <input type="search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={type} onChange={setType} options={TYPE_OPTIONS} placeholder="All types" />
          <Check checked={showDone} onChange={setShowDone}>Closed &amp; lost</Check>
          <Button kind="primary" onClick={openQuickAdd}>+ Inquiry</Button>
        </div>
      </header>
      <div className="kanban">
        {stages.map((s) => {
          const col = jobs.filter((j) => j.stage === s.id).sort((a, b) => (a.shoot_date || '9999').localeCompare(b.shoot_date || '9999'));
          return (
            <section key={s.id} className={`kcol ${drag ? 'droppable' : ''}`} onDragOver={(e) => e.preventDefault()} onDrop={() => drop(s.id)} data-stage={s.id}>
              <header><b>{s.label}</b><span className="count">{col.length}</span></header>
              {col.map((j) => {
                const c = clients[j.client_id] || {};
                const m = jobMoney(store, j);
                return (
                  <article key={j.id} className="kcard" draggable onDragStart={() => setDrag(j.id)} onDragEnd={() => setDrag(null)} onClick={() => navigate('job', j.id)} tabIndex={0}
                    onKeyDown={(e) => e.key === 'Enter' && navigate('job', j.id)}>
                    <div className="kcard-title"><TypeDot type={j.type} /><b>{c.name || 'Client'}</b></div>
                    <div className="muted">{j.title || typeLabel(j.type)}{m.total != null ? ` · ${money(m.total)}` : ''}</div>
                    <div className="kcard-foot"><span>{shootWhen(j)}</span><span className="muted" title="In this stage since">{fmtAgo(j.updated_at)}</span></div>
                    {m.outstanding > 0 && STAGE_INDEX[j.stage] >= STAGE_INDEX.booked && <div className="kcard-due">{money(m.outstanding)} due</div>}
                  </article>
                );
              })}
            </section>
          );
        })}
      </div>
      <p className="hint">Drag a card to change its stage. Most moves happen on their own: sending a contract, recording the retainer, the shoot date passing, adding the gallery link.</p>
    </div>
  );
}

export function ClientsList() {
  const store = useStore();
  const { navigate, openQuickAdd } = useApp();
  const [q, setQ] = useState('');
  const [source, setSource] = useState(null);
  const [archived, setArchived] = useState(false);
  const jobs = store.list('jobs');
  const clients = store.list('clients', { order: 'name' }).filter((c) => (archived || !c.archived_at) && (!source || c.source === source) &&
    matches(q, c.name, c.partner_name, c.email, c.phone, c.instagram, (c.tags || []).join(' ')));
  const rows = clients.map((c) => {
    const mine = jobs.filter((j) => j.client_id === c.id);
    const paid = mine.reduce((s, j) => s + (jobMoney(store, j).paid || 0), 0);
    const last = mine.map((j) => j.shoot_date).filter(Boolean).sort().pop();
    return { c, jobs: mine, paid, last };
  });

  return (
    <div className="page">
      <header className="page-head">
        <h1>Clients</h1>
        <div className="toolbar">
          <input type="search" placeholder="Search name, phone, @instagram, tag…" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select value={source} onChange={setSource} options={SOURCES} placeholder="All sources" />
          <Check checked={archived} onChange={setArchived}>Archived</Check>
          <Button kind="primary" onClick={openQuickAdd}>+ Inquiry</Button>
        </div>
      </header>
      <Card>
        {rows.length === 0 ? <Empty>No clients yet. Add an inquiry to start.</Empty> : (
          <table className="table clickable">
            <thead><tr><th>Name</th><th>Contact</th><th>Source</th><th>Jobs</th><th>Last shoot</th><th className="num">Paid</th></tr></thead>
            <tbody>
              {rows.map(({ c, jobs: js, paid, last }) => (
                <tr key={c.id} onClick={() => navigate('client', c.id)}>
                  <td><b>{c.name}</b>{c.partner_name ? <span className="muted"> &amp; {c.partner_name}</span> : null} {(c.tags || []).map((t) => <Pill key={t}>{t}</Pill>)}</td>
                  <td className="muted">{c.instagram ? '@' + c.instagram : c.phone || c.email || ''}</td>
                  <td>{c.source || ''}</td>
                  <td>{js.map((j) => <TypeDot key={j.id} type={j.type} />)} {js.length}</td>
                  <td>{last ? fmtDay(last, { year: true }) : ''}</td>
                  <td className="num"><Money value={paid} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <Insights />
    </div>
  );
}

function Insights() {
  const { store } = useApp();
  const clients = store.list('clients');
  const jobs = store.list('jobs');
  const bySource = {};
  for (const j of jobs) {
    const src = (clients.find((c) => c.id === j.client_id) || {}).source || 'Unknown';
    bySource[src] ||= { inquiries: 0, booked: 0 };
    bySource[src].inquiries++;
    if (j.stage !== 'lost' && STAGE_INDEX[j.stage] >= STAGE_INDEX.booked) bySource[src].booked++;
  }
  const byType = {};
  for (const j of jobs) {
    if (j.stage === 'lost' || STAGE_INDEX[j.stage] < STAGE_INDEX.booked) continue;
    const t = jobMoney(store, j).total;
    if (t == null) continue;
    byType[j.type] ||= { sum: 0, n: 0 };
    byType[j.type].sum += t; byType[j.type].n++;
  }
  const repeat = clients.filter((c) => jobs.filter((j) => j.client_id === c.id && j.stage !== 'lost').length > 1).length;
  const referrals = clients.filter((c) => c.referred_by).length;
  if (!jobs.length) return null;
  return (
    <div className="cols">
      <Card title="Where bookings come from">
        <BarList title="Booked jobs by source" rows={Object.entries(bySource).sort((a, b) => b[1].booked - a[1].booked).map(([s, v]) => ({ label: s, value: v.booked, note: `${v.booked} of ${v.inquiries} inquiries booked (${Math.round((v.booked / v.inquiries) * 100)}%)` }))} />
        <p className="hint">Hover a bar for the conversion rate. {repeat} repeat client{repeat === 1 ? '' : 's'}, {referrals} referred by another client.</p>
      </Card>
      <Card title="Average booking by type">
        <BarList title="Average contract total" format={(n) => money(n)} rows={Object.entries(byType).map(([t, v]) => ({ label: typeLabel(t), value: v.sum / v.n, note: `${v.n} booked` }))} />
      </Card>
    </div>
  );
}

export { stageLabel };
