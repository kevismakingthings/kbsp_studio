// A client: getting in touch, their details, notes and jobs.
import React from 'react';
import { useApp, useStore } from '../context.js';
import { Empty, Field, Input } from '../components/ui.jsx';
import { typeLabel } from '../core/schema.js';
import { StagePill, TypeDot, shootWhen } from '../views/common.jsx';
import { ContactButtons, Section } from './common.jsx';

export function Client({ id }) {
  const store = useStore(['clients', 'jobs']);
  const { navigate } = useApp();
  const c = store.get('clients', id);
  if (!c) return <div className="m-page"><Empty>This client was deleted.</Empty></div>;
  const save = (patch) => store.patch('clients', c.id, patch);
  const jobs = store.list('jobs', { where: { client_id: c.id } }).sort((a, b) => (b.shoot_date || b.created_at).localeCompare(a.shoot_date || a.created_at));
  return (
    <div className="m-page">
      <div className="m-page-head"><h1>{c.name}</h1>{c.partner_name && <div className="muted">& {c.partner_name}</div>}</div>
      <ContactButtons client={c} />
      <Section title="Jobs">
        <ul className="m-list">
          {jobs.map((j) => (
            <li key={j.id}>
              <button type="button" className="m-row" onClick={() => navigate('job', j.id)}>
                <TypeDot type={j.type} /><span className="grow m-two"><b>{j.title || typeLabel(j.type)}</b><span className="muted">{shootWhen(j)}</span></span><StagePill stage={j.stage} />
              </button>
            </li>
          ))}
        </ul>
      </Section>
      <Section title="Details">
        <div className="stack">
          <Field label="Phone"><Input type="tel" value={c.phone || ''} onCommit={(v) => save({ phone: v || null })} /></Field>
          <Field label="Email"><Input type="email" value={c.email || ''} onCommit={(v) => save({ email: v || null })} /></Field>
          <Field label="Instagram"><Input value={c.instagram || ''} onCommit={(v) => save({ instagram: v ? v.replace(/^@/, '') : null })} /></Field>
          <Field label="Notes"><Input value={c.notes || ''} onCommit={(v) => save({ notes: v || null })} multiline rows={3} /></Field>
        </div>
      </Section>
    </div>
  );
}
