import React, { useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Empty, Money, Pill, Select, useUi } from '../components/ui.jsx';
import { ColumnChart, BarList } from '../components/charts.jsx';
import { PAYMENT_KINDS, typeLabel } from '../core/schema.js';
import { paymentsCsv, jobsCsv, clientsCsv, incomeCsv, incomeByMonth } from '../core/csv.js';
import { PaymentModal } from './JobPage.jsx';
import { TypeDot } from './common.jsx';
import { daysBetween, fmtDay, localDate, money, textToBytes, today } from '../core/util.js';

const kindLabel = (k) => (PAYMENT_KINDS.find((x) => x.id === k) || { label: k }).label;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const signed = (p) => (p.kind === 'refund' ? -Math.abs(p.amount || 0) : p.amount || 0);

export function useCsvExport() {
  const { host, store } = useApp();
  const { run } = useUi();
  return (kind, year) => run(async () => {
    const make = { payments: paymentsCsv, income: incomeCsv, jobs: jobsCsv, clients: clientsCsv }[kind];
    const name = `KBSP_${kind}${year && kind !== 'clients' ? '_' + year : ''}.csv`;
    const path = await host.pickSave({ title: 'Save CSV', defaultPath: name, filters: [{ name: 'CSV', extensions: ['csv'] }] });
    if (!path) return null;
    await host.writePicked(path, textToBytes(make(store, { year })));
    return path;
  }, (p) => (p ? `Saved ${p.split(/[\\/]/).pop()}` : null));
}

export function Payments() {
  const store = useStore(['payments', 'jobs', 'clients', 'contracts']);
  const { navigate } = useApp();
  const exportCsv = useCsvExport();
  const [editing, setEditing] = useState(null);
  const thisYear = today().slice(0, 4);
  const [year, setYear] = useState(thisYear);

  const jobs = Object.fromEntries(store.list('jobs').map((j) => [j.id, j]));
  const clients = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const all = store.list('payments');
  const years = [...new Set([thisYear, ...all.filter((p) => p.received_at).map((p) => localDate(p.received_at).slice(0, 4))])].sort().reverse();
  const live = (p) => jobs[p.job_id] && jobs[p.job_id].stage !== 'lost';
  const outstanding = all.filter((p) => !p.received_at && live(p) && p.amount > 0).sort((a, b) => (a.due_on || '9999').localeCompare(b.due_on || '9999'));
  const received = all.filter((p) => p.received_at && localDate(p.received_at).startsWith(year)).sort((a, b) => b.received_at.localeCompare(a.received_at));
  const total = received.reduce((s, p) => s + signed(p), 0);
  const outTotal = outstanding.reduce((s, p) => s + (p.amount || 0), 0);
  const overdue = outstanding.filter((p) => p.due_on && p.due_on < today());

  const months = incomeByMonth(store, { year });
  const lastMonth = year === thisYear ? Number(today().slice(5, 7)) : 12;
  const bars = MONTHS.slice(0, lastMonth).map((m, i) => ({ label: m, value: (months[`${year}-${String(i + 1).padStart(2, '0')}`] || {}).total || 0 }));
  const byType = {};
  for (const p of received) { const t = (jobs[p.job_id] || {}).type || 'other'; byType[t] = (byType[t] || 0) + signed(p); }
  const typeRows = Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([t, v]) => ({ label: typeLabel(t), value: v }));

  const who = (p) => {
    const j = jobs[p.job_id] || {};
    return <button className="link" onClick={() => navigate('job', j.id)}><TypeDot type={j.type} /> {(clients[j.client_id] || {}).name || 'Client'}<span className="muted"> · {j.title || typeLabel(j.type)}</span></button>;
  };

  return (
    <div className="page">
      <header className="page-head">
        <h1>Payments</h1>
        <div className="row">
          <Select value={year} onChange={(v) => v && setYear(v)} options={years.map((y) => [y, y])} aria-label="Year" />
          <ExportMenu year={year} onExport={exportCsv} />
        </div>
      </header>

      <div className="tiles">
        <div className="tile"><span className="tile-label">Collected in {year}</span><b className="tile-value"><Money value={total} /></b></div>
        <div className="tile"><span className="tile-label">Still to collect</span><b className="tile-value"><Money value={outTotal} /></b><span className="muted small">{outstanding.length} payment{outstanding.length === 1 ? '' : 's'}</span></div>
        <div className="tile"><span className="tile-label">Overdue</span><b className={'tile-value' + (overdue.length ? ' bad' : '')}>{overdue.length ? <Money value={overdue.reduce((s, p) => s + p.amount, 0)} /> : 'None'}</b></div>
      </div>

      <Card title="To collect">
        {outstanding.length === 0 ? <Empty>Nothing outstanding.</Empty> : (
          <table className="table">
            <thead><tr><th>Client</th><th>Payment</th><th>Due</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{outstanding.map((p) => {
              const late = p.due_on && p.due_on < today();
              return (
                <tr key={p.id}>
                  <td>{who(p)}</td>
                  <td>{kindLabel(p.kind)}</td>
                  <td>{p.due_on ? <>{fmtDay(p.due_on)} {late ? <Pill tone="bad">{daysBetween(p.due_on, today())}d late</Pill> : p.due_on === today() ? <Pill tone="warn">today</Pill> : null}</> : <span className="muted">-</span>}</td>
                  <td className="num"><Money value={p.amount} /></td>
                  <td className="right"><Button small onClick={() => setEditing({ p: { ...p, received_at: today() }, job: jobs[p.job_id] })}>Record</Button></td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </Card>

      <div className="grid-2col">
        <ColumnChart title={`Collected by month, ${year}`} bars={bars} format={(v) => money(v) || '$0'} />
        <BarList title={`By shoot type, ${year}`} rows={typeRows} format={(v) => money(v) || '$0'} />
      </div>

      <Card title={`Received in ${year}`} actions={<span className="muted">{received.length} payment{received.length === 1 ? "" : "s"}</span>}>
        {received.length === 0 ? <Empty>No payments recorded in {year}.</Empty> : (
          <table className="table">
            <thead><tr><th>Date</th><th>Client</th><th>Payment</th><th>Method</th><th className="num">Amount</th><th /></tr></thead>
            <tbody>{received.map((p) => (
              <tr key={p.id}>
                <td>{fmtDay(localDate(p.received_at))}</td>
                <td>{who(p)}</td>
                <td>{kindLabel(p.kind)}</td>
                <td>{p.method || <span className="muted">-</span>}</td>
                <td className="num"><Money value={signed(p)} /></td>
                <td className="right"><Button small kind="ghost" onClick={() => setEditing({ p, job: jobs[p.job_id] })}>Edit</Button></td>
              </tr>
            ))}</tbody>
          </table>
        )}
      </Card>
      {editing && <PaymentModal payment={editing.p} job={editing.job} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ExportMenu({ year, onExport }) {
  const [open, setOpen] = useState(false);
  const item = (kind, label) => <button key={kind} onClick={() => { setOpen(false); onExport(kind, kind === 'clients' ? undefined : year); }}>{label}</button>;
  return (
    <div className="menu-wrap">
      <Button onClick={() => setOpen((o) => !o)}>Export CSV ▾</Button>
      {open && (
        <div className="menu" onMouseLeave={() => setOpen(false)}>
          {item('payments', `Payments received (${year})`)}
          {item('income', `Income by month (${year})`)}
          {item('jobs', `Jobs (${year})`)}
          {item('clients', 'All clients')}
        </div>
      )}
    </div>
  );
}
