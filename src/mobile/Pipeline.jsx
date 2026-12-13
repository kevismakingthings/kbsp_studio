// Every job by stage, with search.
import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Empty, cx } from '../components/ui.jsx';
import { STAGES, typeLabel } from '../core/schema.js';
import { TypeDot, shootWhen } from '../views/common.jsx';

const DONE = new Set(['closed', 'lost']);

export function Pipeline() {
  const store = useStore(['jobs', 'clients']);
  const { navigate } = useApp();
  const [q, setQ] = useState('');
  const [stage, setStage] = useState('active');
  const clients = new Map(store.list('clients').map((c) => [c.id, c]));
  const needle = q.trim().toLowerCase();
  const jobs = store.list('jobs')
    .map((j) => ({ ...j, client: clients.get(j.client_id) }))
    .filter((j) => (stage === 'active' ? !DONE.has(j.stage) : stage === 'all' ? true : j.stage === stage))
    .filter((j) => !needle || [j.client?.name, j.client?.partner_name, j.title, j.location_name, typeLabel(j.type)].some((v) => String(v || '').toLowerCase().includes(needle)));
  const counts = Object.fromEntries(STAGES.map((s) => [s.id, 0]));
  for (const j of store.list('jobs')) counts[j.stage] = (counts[j.stage] || 0) + 1;
  const groups = STAGES.map((s) => [s, jobs.filter((j) => j.stage === s.id).sort((a, b) => (a.shoot_date || '9999').localeCompare(b.shoot_date || '9999'))]).filter(([, list]) => list.length);

  return (
    <div className="m-page">
      <div className="m-toolbar">
        <input type="search" placeholder="Search clients, places…" aria-label="Search" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      <div className="m-chips">
        {[['active', 'Active'], ...STAGES.filter((s) => counts[s.id]).map((s) => [s.id, `${s.label} ${counts[s.id]}`]), ['all', 'All']].map(([id, label]) => (
          <button key={id} type="button" className={cx('m-chip', stage === id && 'active')} onClick={() => setStage(id)}>{label}</button>
        ))}
      </div>
      {groups.length === 0 && <Empty>{needle ? 'Nothing matches.' : 'No jobs here.'}</Empty>}
      {groups.map(([s, list]) => (
        <section key={s.id} className="m-section">
          <div className="m-section-head"><h2>{s.label}</h2><span className="muted">{list.length}</span></div>
          <ul className="m-list">
            {list.map((j) => (
              <li key={j.id}>
                <button type="button" className="m-row" onClick={() => navigate('job', j.id)}>
                  <TypeDot type={j.type} />
                  <span className="grow m-two"><b>{j.client?.name || 'Client'}</b><span className="muted">{j.title || typeLabel(j.type)} · {shootWhen(j)}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
