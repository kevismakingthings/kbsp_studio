// One job on the phone: stage, the shoot, getting in touch, the contract's status, payments (record
// one, share a receipt), notes and to-dos. Contracts are made, checked and
// sent from here when the sync server runs e-signing; otherwise their status is shown.
import React, { useEffect, useReducer, useState } from 'react';
import { Plus } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Empty, Field, Input, Modal, Select, useUi, cx } from '../components/ui.jsx';
import { createContract } from '../core/contracts-data.js';
import { latestRequest, queueRequest, requestView } from '../core/requests.js';
import { serverRuns } from '../core/services.js';
import { activeContract, jobMoney, logActivity, syncJob } from '../core/automation.js';
import { getBusiness } from '../core/seed.js';
import { PAYMENT_KINDS, typeLabel } from '../core/schema.js';
import { fmtDay, localDate, money, nowIso, today } from '../core/util.js';
import { ShootConditions, StageSelect, useReschedule } from '../views/common.jsx';
import { ContactButtons, DirectionsButton, Section, digits } from './common.jsx';

export function Job({ id }) {
  const store = useStore(['jobs', 'clients', 'contracts', 'payments', 'tasks']);
  const { navigate } = useApp();
  const reschedule = useReschedule();
  const [paying, setPaying] = useState(null);
  const job = store.get('jobs', id);
  if (!job) return <div className="m-page"><Empty>This job was deleted.</Empty></div>;
  const client = store.get('clients', job.client_id);
  const save = (patch) => { store.patch('jobs', job.id, patch); syncJob(store, job.id); };
  const tasks = store.list('tasks', { where: { job_id: job.id } }).filter((t) => !t.done_at).sort((a, b) => (a.due_on || '9').localeCompare(b.due_on || '9'));

  return (
    <div className="m-page m-job">
      <div className="m-page-head">
        <button type="button" className="m-h1-link" onClick={() => client && navigate('client', client.id)}><h1>{client ? client.name : 'Client'}</h1></button>
        <div className="muted">{job.title || typeLabel(job.type)}</div>
      </div>
      <Field label="Stage"><StageSelect job={job} /></Field>
      <ContactButtons client={client} />

      <Section title="Shoot">
        <div className="m-grid2">
          <Field label="Date"><input type="date" value={job.shoot_date || ''} onChange={(e) => reschedule(job, e.target.value || null)} /></Field>
          <Field label="Time"><input type="time" value={job.start_time || ''} onChange={(e) => save({ start_time: e.target.value || null })} /></Field>
        </div>
        <Field label="Location"><Input value={job.location_name || ''} onCommit={(v) => save({ location_name: v || null, lat: null, lng: null })} /></Field>
        <div className="row"><DirectionsButton job={job} /></div>
        {job.shoot_date && <ShootConditions job={job} compact />}
      </Section>

      <ContractStatus job={job} />
      <Payments job={job} onPay={setPaying} />

      <Section title="Notes">
        <Input value={job.notes || ''} onCommit={(v) => save({ notes: v || null })} multiline rows={3} aria-label="Notes" />
      </Section>

      <Section title="To-do" action={<button type="button" className="link" onClick={() => navigate('todo')}>All</button>}>
        {tasks.length === 0 && <Empty>Nothing open for this job.</Empty>}
        <ul className="m-list">
          {tasks.map((t) => (
            <li key={t.id} className="m-todo">
              <input type="checkbox" aria-label={`Done: ${t.title}`} onChange={() => store.patch('tasks', t.id, { done_at: nowIso() })} />
              <span className="grow">{t.title}</span>
              {t.due_on && <span className={cx('muted', t.due_on < today() && 'late')}>{fmtDay(t.due_on)}</span>}
            </li>
          ))}
        </ul>
      </Section>
      {paying && <PaymentSheet job={job} payment={paying} onClose={() => setPaying(null)} />}
    </div>
  );
}

function ContractStatus({ job }) {
  const store = useStore(['contracts', 'service_requests', 'settings', 'clients']);
  const { host, navigate, sync } = useApp();
  const { toast } = useUi();
  // markPushed clears the outbox row without a store change: redraw after each sync round
  const [, bump] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    const off = sync?.on?.('synced', bump);
    return () => { if (typeof off === 'function') off(); };
  }, [sync]);
  const c = activeContract(store, job.id);
  const runs = serverRuns(store, 'esign');
  const fail = (e) => toast(e.message || String(e), { error: true });
  let text;
  if (!c) text = 'No contract yet.';
  else if (c.status === 'signed') text = `Signed${c.signed_at ? ' ' + fmtDay(localDate(c.signed_at)) : ''}.`;
  else if (c.status === 'sent') text = `Sent${c.sent_at ? ' ' + fmtDay(localDate(c.sent_at)) : ''}, not signed yet.`;
  else text = 'Draft, not sent yet.';

  if (!runs) {
    return (
      <Section title="Contract">
        <p className={cx('m-contract', c && c.status)}>{c ? text : 'No contract yet. Make and send it from the computer.'}</p>
        <p className="hint">Turn on E-signing in Settings → Sync on the computer to send from here.</p>
      </Section>
    );
  }
  if (!c) {
    return (
      <Section title="Contract">
        <p className="m-contract">{text}</p>
        <button type="button" className="btn btn-primary m-wide" onClick={() => {
          try { const made = createContract(store, job); navigate('contract', made.id); } catch (e) { fail(e); }
        }}>Create contract</button>
      </Section>
    );
  }
  const draft = c.status === 'draft';
  let req = latestRequest(store, 'esign_send', { contract_id: c.id });
  let view = req ? requestView(store, req) : null;
  // once the contract has left draft (maybe sent from the computer), a request that isn't sent
  // is history: no label, and never a second send
  if (!draft && !(view && view.state === 'sent')) { req = null; view = null; }
  const sentOut = view && view.state === 'sent';
  const client = store.get('clients', job.client_id);
  const link = sentOut && req.result && req.result.link;
  const owner = sentOut && req.result && req.result.ownerLink;
  const retry = () => {
    if (!draft) return;
    try { queueRequest(store, 'esign_send', { ...req.payload, retry_of: req.id }); } catch (e) { fail(e); }
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(link); toast('Link copied.'); } catch { toast('Could not copy the link.', { error: true }); }
  };
  let body = null;
  if (draft && (!req || view.state === 'failed')) {
    body = (
      <>
        {view && <p className="hint">{view.label}</p>}
        <button type="button" className="btn btn-primary m-wide" onClick={() => navigate('contract', c.id)}>Check and send</button>
        {view && <button type="button" className="btn m-wide" onClick={retry}>Try again</button>}
      </>
    );
  } else if (req && !sentOut) {
    body = (
      <>
        <p className="hint">{view.label}</p>
        {draft && (view.state === 'failed' || view.state === 'unknown') && <button type="button" className="btn m-wide" onClick={retry}>Try again</button>}
      </>
    );
  } else if (sentOut) {
    body = (
      <>
        <p className="hint">{req.payload.send_email && req.payload.email ? `Sent to ${req.payload.email}` : 'Link ready'}</p>
        {(link || (owner && c.status === 'sent')) && (
          <div className="m-contract-actions">
            {link && !req.payload.send_email && client && client.phone && <button type="button" className="btn" onClick={() => host.openUrl(`sms:${digits(client.phone)}?body=${encodeURIComponent(link)}`)}>Text the link</button>}
            {link && !req.payload.send_email && <button type="button" className="btn" onClick={copy}>Copy link</button>}
            {owner && c.status === 'sent' && <button type="button" className="btn" onClick={() => host.openUrl(owner)}>Sign it first</button>}
          </div>
        )}
      </>
    );
  }
  return (
    <Section title="Contract">
      <p className={cx('m-contract', c.status)}>{text}</p>
      {body}
    </Section>
  );
}

function Payments({ job, onPay }) {
  const { store, host } = useApp();
  const { run } = useUi();
  const m = jobMoney(store, job);
  const pays = [...m.payments].sort((a, b) => (a.due_on || localDate(a.received_at) || '').localeCompare(b.due_on || localDate(b.received_at) || ''));
  const kind = (k) => (PAYMENT_KINDS.find((x) => x.id === k) || { label: k }).label;
  // A receipt made on the phone stays on the phone (the computer makes its own copy in the client's folder).
  const share = (p) => run(async () => {
    const { renderReceiptPdf, receiptFileName } = await import('../core/receipt.js');
    const client = store.get('clients', job.client_id);
    const business = getBusiness(store);
    const bytes = renderReceiptPdf({ business, client, job, payment: p, summary: jobMoney(store, job) });
    const rel = `Phone/Receipts/${receiptFileName(business, client, p)}`;
    await host.write(rel, bytes);
    await host.share({ path: rel, title: 'Receipt' });
  });
  return (
    <Section title="Payments" action={<span className="muted">Paid {money(m.paid) || '$0'}{m.outstanding ? ` · Due ${money(m.outstanding)}` : ''}</span>}>
      {pays.length === 0 && <Empty>No payments yet.</Empty>}
      <ul className="m-list">
        {pays.map((p) => (
          <li key={p.id} className="m-payment">
            <span className="grow m-two">
              <span><b>{money(p.amount)}</b> {kind(p.kind)}{p.method ? ' · ' + p.method : ''}</span>
              <span className="muted">{p.received_at ? `Received ${fmtDay(localDate(p.received_at))}` : p.due_on ? `Due ${fmtDay(p.due_on)}` : 'Not received'}</span>
            </span>
            {p.received_at
              ? <button type="button" className="btn btn-small" onClick={() => share(p)}>Share receipt</button>
              : !p.id.startsWith('pay-') && <button type="button" className="btn btn-small" onClick={() => onPay({ ...p, received_at: today() })}>Mark paid</button>}
          </li>
        ))}
      </ul>
      <button type="button" className="btn m-wide" onClick={() => onPay({ job_id: job.id, kind: m.outstanding > 0 ? 'balance' : 'extra', amount: '', received_at: today() })}><Plus size={16} aria-hidden /> Record payment</button>
    </Section>
  );
}

// Same rules as the computer's payment dialog: an activity is logged when it's first received.
function PaymentSheet({ job, payment, onClose }) {
  const { store } = useApp();
  const { toast } = useUi();
  const methods = (getBusiness(store).paymentMethods || []).map((x) => x.replace(/\s*\(.*$/, ''));
  const [p, setP] = useState({ ...payment, received_at: payment.received_at ? localDate(payment.received_at) : '' });
  const set = (k) => (v) => setP((x) => ({ ...x, [k]: v }));
  const save = () => {
    const amount = Number(String(p.amount).replace(/[$,]/g, ''));
    if (!Number.isFinite(amount) || amount === 0) return toast('Enter an amount.', { error: true });
    store.batch(() => {
      const before = payment.id ? store.get('payments', payment.id) : null;
      const wasReceived = !!(before && before.received_at);
      const saved = store.save('payments', { ...p, job_id: job.id, amount, received_at: p.received_at || null, method: p.method || null });
      if (saved.received_at && !wasReceived) logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `${money(amount)} ${saved.kind} received${saved.method ? ' via ' + saved.method : ''}` });
      syncJob(store, job.id);
    });
    onClose();
  };
  return (
    <Modal title={payment.id ? 'Payment' : 'Record payment'} onClose={onClose}
      footer={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn btn-primary" onClick={save}>Save payment</button></>}>
      <div className="stack">
        <Field label="Amount"><input inputMode="decimal" value={p.amount ?? ''} onChange={(e) => set('amount')(e.target.value)} /></Field>
        <Field label="Method"><Select value={p.method} onChange={set('method')} options={methods} placeholder="-" /></Field>
        <Field label="Kind"><Select value={p.kind} onChange={set('kind')} options={PAYMENT_KINDS} /></Field>
        <Field label="Received on" hint="Leave empty if not paid yet"><input type="date" value={p.received_at || ''} onChange={(e) => set('received_at')(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}
