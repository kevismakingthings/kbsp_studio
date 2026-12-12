import React, { useEffect, useMemo, useState } from 'react';
import { useApp } from '../context.js';
import { Modal, Button, Field, Select, useUi } from '../components/ui.jsx';
import { SOURCES } from '../core/schema.js';
import { TYPE_OPTIONS } from './common.jsx';
import { logActivity, syncJob } from '../core/automation.js';
import { googleStatus, freeBusy } from '../core/integrations/google.js';
import { fmtClock, fmtTime12, today } from '../core/util.js';

// Availability on a date: other shoots in the app + busy times on Google Calendar.
export function useAvailability(date, excludeJobId) {
  const { store, ctx } = useApp();
  const [busy, setBusy] = useState(null);
  const shoots = useMemo(() => (date ? store.list('jobs', { where: { shoot_date: date } }).filter((j) => j.id !== excludeJobId && j.stage !== 'lost') : []), [store, date, excludeJobId]);
  useEffect(() => {
    let live = true;
    setBusy(null);
    if (!date) return undefined;
    googleStatus(ctx).then((s) => (s.connected ? freeBusy(ctx, date) : null)).then((b) => live && setBusy(b)).catch(() => {});
    return () => { live = false; };
  }, [ctx, date]);
  return { shoots, busy };
}

export function AvailabilityNote({ date, excludeJobId }) {
  const { store } = useApp();
  const { shoots, busy } = useAvailability(date, excludeJobId);
  if (!date) return null;
  const items = [];
  for (const j of shoots) {
    const c = store.get('clients', j.client_id);
    items.push(`${(c && c.name) || 'Shoot'}${j.start_time ? ' at ' + fmtTime12(j.start_time) : ''} (${j.stage.replace('_', ' ')})`);
  }
  if (busy && busy.length) items.push(`Google Calendar busy ${busy.map((b) => `${fmtClock(b.start)}–${fmtClock(b.end)}`).join(', ')}`);
  if (!items.length) return <p className="avail ok">✓ Nothing else on this day{busy ? ' (Google Calendar checked)' : ''}.</p>;
  return <p className="avail warn">Same day: {items.join(' · ')}</p>;
}

// initial: starting values (e.g. from an Instagram conversation). onCreated(client, job): called instead of opening the job.
export function QuickInquiry({ onClose, initial, onCreated }) {
  const { store, navigate } = useApp();
  const { toast } = useUi();
  const [f, setF] = useState({ name: '', source: 'Instagram', type: 'proposal', date: '', time: '', contact: '', notes: '', ...(initial || {}) });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const clients = store.list('clients');
  const match = f.name.trim() && clients.find((c) => c.name.trim().toLowerCase() === f.name.trim().toLowerCase());

  const save = () => {
    if (!f.name.trim()) return toast('Add a name.', { error: true });
    let client;
    const job = store.batch(() => {
      const contact = f.contact.trim();
      const extra = {};
      if (contact) {
        if (/@.+\./.test(contact)) extra.email = contact;
        else if (/^@|^[a-z0-9._]+$/i.test(contact) && !/^\+?[\d\s()-]{7,}$/.test(contact)) extra.instagram = contact.replace(/^@/, '');
        else extra.phone = contact;
      }
      client = match ? store.patch('clients', match.id, Object.fromEntries(Object.entries(extra).filter(([k]) => !match[k])))
        : store.save('clients', { name: f.name.trim(), source: f.source, ...extra });
      const j = store.save('jobs', { client_id: client.id, type: f.type, stage: 'inquiry', inquiry_date: today(), shoot_date: f.date || null, start_time: f.time || null, tentative: 1 });
      logActivity(store, { client_id: client.id, job_id: j.id, kind: 'note', body: `Inquiry${f.source ? ' via ' + f.source : ''}${f.notes.trim() ? ': ' + f.notes.trim() : ''}` });
      syncJob(store, j.id);
      return j;
    });
    onClose();
    if (onCreated) onCreated(client, job);
    else navigate('job', job.id);
  };

  return (
    <Modal title="New inquiry" onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Add inquiry</Button></>}>
      <div className="grid2">
        <Field label="Name" hint={match ? `Existing client: a new job is added for ${match.name}.` : null}>
          <input autoFocus list="client-names" value={f.name} onChange={(e) => set('name')(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
          <datalist id="client-names">{clients.map((c) => <option key={c.id} value={c.name} />)}</datalist>
        </Field>
        <Field label="How they reached you"><Select value={f.source} onChange={set('source')} options={SOURCES} /></Field>
        <Field label="Shoot type"><Select value={f.type} onChange={set('type')} options={TYPE_OPTIONS} /></Field>
        <Field label="Phone, email or @instagram"><input value={f.contact} onChange={(e) => set('contact')(e.target.value)} /></Field>
        <Field label="Rough date"><input type="date" value={f.date} onChange={(e) => set('date')(e.target.value)} /></Field>
        <Field label="Time (optional)"><input type="time" value={f.time} onChange={(e) => set('time')(e.target.value)} /></Field>
      </div>
      <AvailabilityNote date={f.date} />
      <Field label="Notes" wide><textarea rows={2} value={f.notes} onChange={(e) => set('notes')(e.target.value)} placeholder="What they asked for, budget, where they found you…" /></Field>
    </Modal>
  );
}
