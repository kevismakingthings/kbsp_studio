// To-dos: open ones by when they're due, tick to finish, add one. The computer keeps the list in
// step with Home Assistant.
import React, { useState } from 'react';
import { Plus } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Empty, cx } from '../components/ui.jsx';
import { addDays, fmtAgo, fmtDay, nowIso, today } from '../core/util.js';
import { Section } from './common.jsx';

const GROUPS = [['late', 'Overdue'], ['today', 'Today'], ['week', 'Next 7 days'], ['later', 'Later'], ['none', 'No date']];
function groupOf(t, d) {
  if (!t.due_on) return 'none';
  if (t.due_on < d) return 'late';
  if (t.due_on === d) return 'today';
  if (t.due_on <= addDays(d, 7)) return 'week';
  return 'later';
}

export function Todo() {
  const store = useStore(['tasks', 'jobs', 'clients']);
  const { navigate } = useApp();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const [showDone, setShowDone] = useState(false);
  const d = today();
  const tasks = store.list('tasks');
  const clients = new Map(store.list('clients').map((c) => [c.id, c]));
  const jobs = new Map(store.list('jobs').map((j) => [j.id, j]));
  const open = tasks.filter((t) => !t.done_at).sort((a, b) => (a.due_on || '9999').localeCompare(b.due_on || '9999') || a.created_at.localeCompare(b.created_at));
  const done = tasks.filter((t) => t.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at)).slice(0, 50);
  const add = () => {
    if (!title.trim()) return;
    store.save('tasks', { title: title.trim(), due_on: due || null, job_id: null });
    setTitle(''); setDue('');
  };
  const row = (t) => {
    const job = t.job_id ? jobs.get(t.job_id) : null;
    const who = job ? clients.get(job.client_id) : null;
    return (
      <li key={t.id} className={cx('m-todo', t.done_at && 'done', !t.done_at && t.due_on && t.due_on < d && 'late')}>
        <input type="checkbox" checked={!!t.done_at} aria-label={`Done: ${t.title}`} onChange={(e) => store.patch('tasks', t.id, { done_at: e.target.checked ? nowIso() : null })} />
        <span className="grow m-two">
          <span>{t.title}</span>
          {(who || t.due_on || t.done_at) && (
            <span className="muted">
              {who && <button type="button" className="link" onClick={() => navigate('job', job.id)}>{who.name}</button>}
              {who && (t.due_on || t.done_at) ? ' · ' : ''}
              {t.done_at ? `done ${fmtAgo(t.done_at)}` : t.due_on ? fmtDay(t.due_on) : ''}
            </span>
          )}
        </span>
      </li>
    );
  };

  return (
    <div className="m-page">
      <div className="m-add">
        <input aria-label="New to-do" placeholder="Add a to-do…" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') add(); }} />
        <input type="date" aria-label="Due" value={due} onChange={(e) => setDue(e.target.value)} />
        <button type="button" className="btn btn-primary" disabled={!title.trim()} onClick={add}><Plus size={16} aria-hidden /> Add</button>
      </div>
      {open.length === 0 && <Empty>Nothing to do.</Empty>}
      {GROUPS.map(([g, label]) => {
        const list = open.filter((t) => groupOf(t, d) === g);
        return list.length ? <Section key={g} title={label}><ul className="m-list">{list.map(row)}</ul></Section> : null;
      })}
      <button type="button" className="link m-earlier" onClick={() => setShowDone((x) => !x)}>{showDone ? 'Hide done' : 'Show done'}</button>
      {showDone && <Section title="Done"><ul className="m-list">{done.map(row)}</ul></Section>}
    </div>
  );
}
