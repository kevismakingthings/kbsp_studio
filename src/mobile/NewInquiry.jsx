// New inquiry on the phone: the same as the computer's dialog (src/core/inquiry.js), full screen.
import React, { useState } from 'react';
import { useApp } from '../context.js';
import { Field, Select, useUi } from '../components/ui.jsx';
import { SOURCES } from '../core/schema.js';
import { createInquiry } from '../core/inquiry.js';
import { TYPE_OPTIONS } from '../views/common.jsx';

export function NewInquiry() {
  const { store, navigate, back } = useApp();
  const { run } = useUi();
  const [f, setF] = useState({ name: '', source: 'Instagram', type: 'proposal', date: '', time: '', contact: '', notes: '' });
  const set = (k) => (v) => setF((x) => ({ ...x, [k]: v }));
  const save = () => run(() => {
    const { job } = createInquiry(store, f);
    back();
    navigate('job', job.id);
  });
  return (
    <div className="m-page">
      <div className="m-page-head"><h1>New inquiry</h1></div>
      <div className="stack">
        <Field label="Name"><input autoCapitalize="words" value={f.name} onChange={(e) => set('name')(e.target.value)} /></Field>
        <Field label="Phone, email or @instagram"><input autoCapitalize="off" autoCorrect="off" value={f.contact} onChange={(e) => set('contact')(e.target.value)} /></Field>
        <Field label="How they reached you"><Select value={f.source} onChange={set('source')} options={SOURCES} /></Field>
        <Field label="Shoot type"><Select value={f.type} onChange={set('type')} options={TYPE_OPTIONS} /></Field>
        <div className="m-grid2">
          <Field label="Rough date"><input type="date" value={f.date} onChange={(e) => set('date')(e.target.value)} /></Field>
          <Field label="Time (optional)"><input type="time" value={f.time} onChange={(e) => set('time')(e.target.value)} /></Field>
        </div>
        <Field label="Notes"><textarea rows={3} value={f.notes} onChange={(e) => set('notes')(e.target.value)} placeholder="What they asked for, budget, where they found you…" /></Field>
        <button type="button" className="btn btn-primary m-wide" disabled={!f.name.trim()} onClick={save}>Add inquiry</button>
      </div>
    </div>
  );
}
