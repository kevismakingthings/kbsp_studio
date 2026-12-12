import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Field, Input, Select, Empty, useUi } from '../components/ui.jsx';
import { SOURCES } from '../core/schema.js';
import { logActivity, syncJob } from '../core/automation.js';
import { JobLine, ContactLinks, SnippetPicker, TYPE_OPTIONS } from './common.jsx';
import { fmtAgo, nowIso, today } from '../core/util.js';
import { ClientPhotoButtons } from './Photos.jsx';

export function ClientPage({ id }) {
  const store = useStore();
  const { navigate, back } = useApp();
  const { ask, toast } = useUi();
  const c = store.get('clients', id);
  if (!c) return <div className="page"><Empty>This client was deleted.</Empty></div>;
  const jobs = store.list('jobs', { where: { client_id: id }, order: 'created_at desc' });
  const set = (k) => (v) => store.patch('clients', id, { [k]: v });
  const others = store.list('clients', { order: 'name' }).filter((x) => x.id !== id);
  const referrals = others.filter((x) => x.referred_by === id);

  const newJob = async () => {
    const type = await ask('What kind of shoot?', { title: `New job for ${c.name}`, choices: [...TYPE_OPTIONS.map(([v, l]) => [v, l]), [null, 'Cancel']] });
    if (!type) return;
    const j = store.save('jobs', { client_id: id, type, stage: 'inquiry', inquiry_date: today() });
    syncJob(store, j.id);
    navigate('job', j.id);
  };
  const remove = async () => {
    if (jobs.length) return toast('This client has jobs. Archive them instead, or delete the jobs first.', { error: true });
    if (await ask(`Delete ${c.name}? This can't be undone.`, { danger: true, ok: 'Delete' })) {
      store.batch(() => { for (const a of store.list('activities', { where: { client_id: id } })) store.remove('activities', a.id); store.remove('clients', id); });
      back();
    }
  };

  return (
    <div className="page">
      <header className="page-head">
        <div><div className="eyebrow">Client{c.archived_at ? ' · archived' : ''}</div><h1>{c.name}{c.partner_name ? <span className="muted"> &amp; {c.partner_name}</span> : null}</h1></div>
        <div className="toolbar"><ClientPhotoButtons client={c} /><ContactLinks client={c} /><Button kind="primary" onClick={newJob}>+ New job</Button></div>
      </header>
      <div className="cols cols-2-1">
        <div>
          <Card title="Jobs">
            {jobs.length === 0 && <Empty>No jobs yet.</Empty>}
            {jobs.map((j) => <JobLine key={j.id} job={j} client={c} onClick={() => navigate('job', j.id)} />)}
          </Card>
          <Timeline clientId={id} />
        </div>
        <div>
          <Card title="Details">
            <div className="form">
              <Field label="Name"><Input value={c.name} onCommit={(v) => v.trim() && set('name')(v.trim())} /></Field>
              <Field label="Partner / second person"><Input value={c.partner_name} onCommit={set('partner_name')} /></Field>
              <Field label="Phone"><Input value={c.phone} onCommit={set('phone')} type="tel" /></Field>
              <Field label="Email"><Input value={c.email} onCommit={set('email')} type="email" /></Field>
              <Field label="Instagram"><Input value={c.instagram} onCommit={(v) => set('instagram')(v.replace(/^@/, '').trim())} placeholder="handle" /></Field>
              <Field label="Address"><Input value={c.address} onCommit={set('address')} multiline rows={1} /></Field>
              <Field label="How they found you"><Select value={c.source} onChange={set('source')} options={SOURCES} placeholder="-" /></Field>
              <Field label="Details" hint="Which post, which friend, which search…"><Input value={c.source_detail} onCommit={set('source_detail')} /></Field>
              <Field label="Referred by"><Select value={c.referred_by} onChange={set('referred_by')} options={others.map((o) => [o.id, o.name])} placeholder="-" /></Field>
              <Field label="Tags" hint="Comma separated"><Input value={(c.tags || []).join(', ')} onCommit={(v) => set('tags')(v.split(',').map((s) => s.trim()).filter(Boolean))} /></Field>
              <Field label="Notes" wide><Input value={c.notes} onCommit={set('notes')} multiline /></Field>
            </div>
            {referrals.length > 0 && <p className="hint">Referred: {referrals.map((r) => r.name).join(', ')}</p>}
            <div className="row">
              <Button small kind="ghost" onClick={() => set('archived_at')(c.archived_at ? null : nowIso())}>{c.archived_at ? 'Unarchive' : 'Archive'}</Button>
              <Button small kind="ghost-danger" onClick={remove}>Delete client</Button>
            </div>
          </Card>
          <Card title="Saved replies" className="card-snippets">
            <SnippetPicker client={c} job={jobs[0]} onUsed={(s) => logActivity(store, { client_id: id, job_id: jobs[0] && jobs[0].id, kind: 'text', body: `Sent “${s.title}”` })} />
          </Card>
        </div>
      </div>
    </div>
  );
}

const KINDS = [['note', 'Note'], ['call', 'Call'], ['text', 'Text'], ['dm', 'Instagram DM'], ['email', 'Email'], ['meeting', 'Meeting']];

export function Timeline({ clientId, jobId }) {
  const store = useStore(['activities']);
  const [kind, setKind] = useState('note');
  const [body, setBody] = useState('');
  const where = jobId ? { job_id: jobId } : { client_id: clientId };
  const items = store.list('activities', { where, order: 'at desc' });
  const job = jobId ? store.get('jobs', jobId) : null;
  const add = () => {
    if (!body.trim()) return;
    logActivity(store, { client_id: clientId || (job && job.client_id), job_id: jobId || null, kind, body: body.trim() });
    setBody('');
  };
  return (
    <Card title="Timeline">
      <div className="log-row">
        <Select value={kind} onChange={(v) => setKind(v || 'note')} options={KINDS} aria-label="Kind" />
        <input placeholder="Log a call, text, note…" value={body} onChange={(e) => setBody(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <Button onClick={add}>Add</Button>
      </div>
      <ol className="timeline">
        {items.map((a) => (
          <li key={a.id} className={`tl-${a.kind}`}>
            <span className="tl-kind">{(KINDS.find((k) => k[0] === a.kind) || [0, a.kind === 'system' ? '•' : a.kind])[1]}</span>
            <span className="tl-body">{a.body}</span>
            <span className="tl-at" title={new Date(a.at).toLocaleString()}>{fmtAgo(a.at)}</span>
          </li>
        ))}
        {items.length === 0 && <li className="muted">Nothing yet.</li>}
      </ol>
    </Card>
  );
}
