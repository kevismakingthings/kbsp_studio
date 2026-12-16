// Check a contract on the phone before it goes out: fix the shoot details, line items and deposit,
// preview the exact PDF, then queue it for the sync server to send for signature.
import React, { useEffect, useReducer, useRef, useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Empty, Field, Input, useUi } from '../components/ui.jsx';
import { KBContract } from '../contract/contract-layout.js';
import { allFields } from '../core/contracts-data.js';
import { syncJob } from '../core/automation.js';
import { getBusiness } from '../core/seed.js';
import { latestRequest, queueRequest, requestView } from '../core/requests.js';
import { today } from '../core/util.js';
import { Section } from './common.jsx';

const clone = (o) => JSON.parse(JSON.stringify(o));
const EDITABLE = new Set(['text', 'date', 'time']);

export function ContractCheck({ id }) {
  const store = useStore(['contracts', 'clients', 'jobs', 'settings', 'service_requests']);
  const { host, back, sync } = useApp();
  const { run, toast } = useUi();
  const [, bump] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    const off = sync?.on?.('synced', bump);
    return () => { if (typeof off === 'function') off(); };
  }, [sync]);
  const row = store.get('contracts', id);
  const job = row ? store.get('jobs', row.job_id) : null;
  const client = job ? store.get('clients', job.client_id) : null;
  const [mode, setMode] = useState('email');
  const busy = useRef(false);
  const [email, setEmail] = useState(client?.email || '');
  if (!row || !job) return <div className="m-page"><Empty>This contract was deleted.</Empty></div>;
  const data = row.data;
  const locked = row.status !== 'draft';
  const prior = latestRequest(store, 'esign_send', { contract_id: id });
  const inFlight = !!prior && requestView(store, prior).state !== 'failed';
  const canSend = !locked && !inFlight;
  const editable = !locked && !inFlight; // not while a send is on its way: it would go out unchanged
  const edit = (fn) => {
    const next = clone(store.get('contracts', id).data);
    fn(next);
    store.patch('contracts', id, { data: next });
    syncJob(store, row.job_id);
  };
  const total = KBContract.computeTotals(data);
  const fieldVal = (f) => (data.fields || {})[f.key];

  const preview = () => run(async () => {
    document.activeElement?.blur?.();
    const { renderContractPdf } = await import('../core/contracts.js');
    const business = getBusiness(store);
    // the same stamp the server's send uses
    const stamp = business.signatureImage ? { signatureImage: business.signatureImage, date: today() } : null;
    const { bytes, fileName } = renderContractPdf(store.get('contracts', id).data, business, { stamp });
    const rel = `Phone/Contracts/${fileName}`;
    await host.write(rel, bytes);
    await host.share({ path: rel, title: 'Contract' });
  });

  const send = () => {
    if (busy.current || !canSend) return;
    document.activeElement?.blur?.();
    const to = email.trim();
    if (mode === 'email' && !/^\S+@\S+$/.test(to)) return toast('Enter the email address to send it to.', { error: true });
    try {
      busy.current = true;
      queueRequest(store, 'esign_send', { contract_id: id, email: mode === 'email' ? to : '', send_email: mode === 'email', ...(prior ? { retry_of: prior.id } : {}) });
      back();
    } catch (e) { busy.current = false; toast(e.message || String(e), { error: true }); }
  };

  return (
    <div className="m-page m-contract-check">
      <div className="m-page-head">
        <h1>{data.template?.title || 'Contract'}</h1>
        <div className="muted">{client ? client.name : ''}</div>
      </div>
      {locked && <p className="hint">This contract is {row.status}; it can't be changed here.</p>}
      {!locked && inFlight && <p className="hint">A send for this contract is already {requestView(store, prior).state === 'sent' ? 'done' : 'on its way'}.</p>}

      <Section title="Details">
        {allFields(data.template).map((f) => (EDITABLE.has(f.type) && editable
          ? (
            <Field key={f.key} label={String(f.label || f.key).replace(/:$/, '')}>
              <Input type={f.type === 'text' ? 'text' : f.type} value={fieldVal(f) || ''} onCommit={(v) => edit((d) => { (d.fields ||= {})[f.key] = v; })} />
            </Field>
          ) : (
            <Field key={f.key} label={String(f.label || f.key).replace(/:$/, '')}>
              <div className="m-readonly">{Array.isArray(fieldVal(f)) ? fieldVal(f).join(', ') : fieldVal(f) || '-'}</div>
            </Field>
          )))}
      </Section>

      <Section title="Price">
        {(data.lineItems || []).map((it, i) => (
          <div key={i} className="m-li">
            <Input value={it.desc || ''} disabled={!editable} aria-label="Description" onCommit={(v) => edit((d) => { d.lineItems[i].desc = v; })} />
            <Input value={it.price || ''} disabled={!editable} inputMode="decimal" aria-label="Price" onCommit={(v) => edit((d) => { d.lineItems[i].price = v.replace(/[^0-9.]/g, ''); })} />
          </div>
        ))}
        <div className="m-total"><span>Total</span><b>{total.known ? KBContract.fmtMoney(total.total) : 'a price is blank'}</b></div>
        <Field label="Deposit %">
          <input key={data.retainerPct} type="number" inputMode="numeric" min="0" max="100" step="5" disabled={!editable} defaultValue={data.retainerPct}
            onBlur={(e) => { const n = Math.min(100, Math.max(0, Number(e.target.value) || 0)); if (n !== store.get('contracts', id).data.retainerPct) edit((d) => { d.retainerPct = n; }); }} />
        </Field>
      </Section>

      <button type="button" className="btn m-wide" onClick={preview}>Preview</button>

      {canSend && (
        <Section title="Send for signature">
          <label className="m-radio"><input type="radio" name="how" checked={mode === 'email'} onChange={() => setMode('email')} /> Email it to</label>
          {mode === 'email' && <input type="email" inputMode="email" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />}
          <label className="m-radio"><input type="radio" name="how" checked={mode === 'text'} onChange={() => setMode('text')} /> I'll text the link myself</label>
          <button type="button" className="btn btn-primary m-wide" onClick={send}>Send for signature</button>
        </Section>
      )}
    </div>
  );
}
