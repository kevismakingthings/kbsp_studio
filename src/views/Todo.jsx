// All to-dos in one list: your own, the automatic ones the app makes for jobs, and (when connected)
// everything on your Home Assistant to-do list, kept in sync both ways.
import React, { useEffect, useMemo, useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Empty, Field, Input, Modal, Pill, Select, Tabs, useUi, cx } from '../components/ui.jsx';
import { getIntegration } from '../core/integrations/context.js';
import { haLinkedTaskIds } from '../core/integrations/homeassistant.js';
import { addDays, fmtAgo, fmtDay, nowIso, today } from '../core/util.js';

function groupOf(t, d) {
  if (!t.due_on) return 'none';
  if (t.due_on < d) return 'late';
  if (t.due_on === d) return 'today';
  if (t.due_on <= addDays(d, 7)) return 'week';
  return 'later';
}
const GROUPS = [['late', 'Overdue'], ['today', 'Today'], ['week', 'Next 7 days'], ['later', 'Later'], ['none', 'No date']];

export function TodoPage() {
  const store = useStore(['tasks', 'jobs', 'clients', 'settings']);
  const { navigate, syncIntegrations, syncing } = useApp();
  const [tab, setTab] = useState('open');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [jobId, setJobId] = useState('');
  const [editing, setEditing] = useState(null);
  const ha = getIntegration(store, 'homeassistant');
  const haOn = !!ha.entity;

  // Freshen from Home Assistant when the page opens.
  useEffect(() => { if (haOn) syncIntegrations({ force: true, only: 'homeassistant', quiet: true }); }, [haOn]); // eslint-disable-line

  const d = today();
  const tasks = store.list('tasks');
  const jobs = useMemo(() => {
    const clients = new Map(store.list('clients').map((c) => [c.id, c]));
    return new Map(store.list('jobs').map((j) => [j.id, { ...j, client: clients.get(j.client_id) }]));
  }, [store, tasks.length]); // eslint-disable-line
  const linked = haOn ? haLinkedTaskIds(store) : new Set();
  const open = tasks.filter((t) => !t.done_at).sort((a, b) => (a.due_on || '9999').localeCompare(b.due_on || '9999') || a.created_at.localeCompare(b.created_at));
  const done = tasks.filter((t) => t.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at)).slice(0, 200);
  const jobOptions = [...jobs.values()].filter((j) => !['lost', 'closed'].includes(j.stage))
    .sort((a, b) => (a.shoot_date || '9').localeCompare(b.shoot_date || '9'))
    .map((j) => [j.id, `${j.client?.name || 'Client'}${j.shoot_date ? ' · ' + fmtDay(j.shoot_date) : ''}`]);

  const add = () => {
    if (!title.trim()) return;
    store.save('tasks', { title: title.trim(), due_on: due || null, job_id: jobId || null });
    setTitle(''); setDue('');
  };

  const row = (t) => {
    const job = t.job_id ? jobs.get(t.job_id) : null;
    return (
      <li key={t.id} className={cx('todo', t.done_at && 'done', !t.done_at && t.due_on && t.due_on < d && 'late')}>
        <input type="checkbox" checked={!!t.done_at} aria-label={`Done: ${t.title}`}
          onChange={(e) => store.patch('tasks', t.id, { done_at: e.target.checked ? nowIso() : null })} />
        <button className="todo-main" onClick={() => setEditing(t.id)}>
          <span className="todo-title">{t.title}</span>
          {t.notes && <span className="todo-notes">{t.notes.split('\n')[0]}</span>}
        </button>
        {job && <button className="todo-job link" onClick={() => navigate('job', job.id)}>{job.client?.name || 'Job'}</button>}
        {t.auto_key && <span className="todo-tag" title="Made by the app for this job. It updates itself as the job moves along.">auto</span>}
        {haOn && linked.has(t.id) && <span className="todo-tag" title={`On ${ha.listName || 'your Home Assistant list'}`}>HA</span>}
        <span className="todo-due muted">{t.done_at ? `done ${fmtAgo(t.done_at)}` : t.due_on ? fmtDay(t.due_on) : ''}</span>
      </li>
    );
  };

  return (
    <div className="page todo-page">
      <header className="page-head">
        <h1>To-do</h1>
        <div className="row">
          <HaState ha={ha} busy={syncing.homeassistant} onSync={() => syncIntegrations({ force: true, only: 'homeassistant' })} onSetup={() => navigate('settings', null, { tab: 'connections' })} />
          <Tabs tabs={[['open', `Open (${open.length})`], ['done', 'Done']]} value={tab} onChange={setTab} />
        </div>
      </header>

      <Card>
        <div className="log-row todo-add">
          <input placeholder="Add a to-do…" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} aria-label="New to-do" />
          <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
          <Select value={jobId} onChange={(v) => setJobId(v || '')} options={jobOptions} placeholder="No job" aria-label="Job" />
          <Button kind="primary" onClick={add}>Add</Button>
        </div>
        {tab === 'open' && (open.length === 0 ? <Empty>Nothing to do. ✓</Empty> : GROUPS.map(([g, label]) => {
          const list = open.filter((t) => groupOf(t, d) === g);
          if (!list.length) return null;
          return (
            <section key={g} className={cx('todo-group', g === 'late' && 'late')}>
              <h4>{label} <span className="muted">{list.length}</span></h4>
              <ul className="todos">{list.map(row)}</ul>
            </section>
          );
        }))}
        {tab === 'done' && (done.length ? <ul className="todos">{done.map(row)}</ul> : <Empty>Nothing checked off yet.</Empty>)}
      </Card>
      {editing && <EditTodo id={editing} jobOptions={jobOptions} onClose={() => setEditing(null)} />}
    </div>
  );
}

function HaState({ ha, busy, onSync, onSetup }) {
  if (!ha.entity) return <Button small kind="ghost" onClick={onSetup} title="Keep this list in sync with a Home Assistant to-do list">Connect Home Assistant…</Button>;
  return (
    <span className="ha-state">
      {ha.lastError
        ? <Pill tone="bad" title={ha.lastError}>Home Assistant: not synced</Pill>
        : <span className="muted" title={`Synced with ${ha.listName || ha.entity}`}>⇅ {ha.listName || ha.entity}{ha.lastSync ? ` · ${fmtAgo(ha.lastSync)}` : ''}</span>}
      <Button small kind="ghost" onClick={onSync} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</Button>
    </span>
  );
}

function EditTodo({ id, jobOptions, onClose }) {
  const store = useStore(['tasks']);
  const inHa = haLinkedTaskIds(store).has(id);
  const { ask } = useUi();
  const t = store.get('tasks', id);
  if (!t) return null;
  const save = (f) => store.patch('tasks', id, f);
  const del = async () => {
    const ok = await ask(`Delete “${t.title}”?${inHa ? ' It’s also taken off your Home Assistant list.' : ''}`, { title: 'Delete to-do', ok: 'Delete', danger: true });
    if (!ok) return;
    store.remove('tasks', id);
    onClose();
  };
  return (
    <Modal title="To-do" onClose={onClose} footer={<>
      {!t.auto_key && <Button kind="danger" onClick={del}>Delete</Button>}
      <span className="grow" />
      <Button kind="primary" onClick={onClose}>Done</Button>
    </>}>
      <div className="form one">
        {t.auto_key ? (
          <Field label="To-do" hint="Made by the app for this job. Its wording and date follow the job: to move it, change the job's dates.">
            <div className="readonly">{t.title}{t.due_on ? ` · due ${fmtDay(t.due_on)}` : ''}</div>
          </Field>
        ) : (
          <>
            <Field label="To-do"><Input value={t.title} onCommit={(v) => v.trim() && save({ title: v.trim() })} autoFocus /></Field>
            <Field label="Due"><Input type="date" value={t.due_on || ''} onCommit={(v) => save({ due_on: v || null })} commitOnChange /></Field>
          </>
        )}
        {!t.auto_key && <Field label="Job"><Select value={t.job_id} onChange={(v) => save({ job_id: v })} options={jobOptions} placeholder="No job" /></Field>}
        <Field label="Notes"><Input value={t.notes} onCommit={(v) => save({ notes: v || null })} multiline rows={3} /></Field>
        <label className="check"><input type="checkbox" checked={!!t.done_at} onChange={(e) => save({ done_at: e.target.checked ? nowIso() : null })} /> Done</label>
      </div>
    </Modal>
  );
}
