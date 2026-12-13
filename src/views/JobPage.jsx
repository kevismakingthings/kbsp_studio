import React, { useEffect, useState } from 'react';
import { JobPhotos } from './Photos.jsx';
import { useApp, useStore } from '../context.js';
import { Button, Card, Field, Input, Select, Check, Empty, Money, Modal, Pill, useUi, useCopy } from '../components/ui.jsx';
import { PAYMENT_KINDS, STAGE_INDEX, typeLabel } from '../core/schema.js';
import { jobMoney, syncJob, logActivity, activeContract } from '../core/automation.js';
import { createContract, saveContractPdf, setContractStatus, attachSignedCopy, listTemplates, CONTRACT_STATUSES } from '../core/contracts.js';
import { saveReceipt } from '../core/receipt.js';
import { jobFolder } from '../core/datafolder.js';
import { getBusiness, getPrefs } from '../core/seed.js';
import { geocode } from '../core/integrations/weather.js';
import { esignStatus, sendForSignature, checkSignature, ESIGN_PROVIDERS, esignProvider } from '../core/integrations/esign.js';
import { reviewLink } from '../core/integrations/places.js';
import { getIntegration } from '../core/integrations/context.js';
import { phoneContractSend } from '../core/requests.js';
import { serverServices } from '../core/services.js';
import {
  TRACKER_STEPS, TRACKER_LINK_STEPS, autoTrackerStep, trackerStepLabel, trackerFor, trackerUrl, trackerStatus, startTracker, stopTracker,
} from '../core/integrations/tracker.js';
import { useReschedule, StageSelect, TYPE_OPTIONS, ShootConditions, ContactLinks, SnippetPicker, snippetContext } from './common.jsx';
import { AvailabilityNote } from './QuickInquiry.jsx';
import { Timeline } from './ClientPage.jsx';
import { fmtDay, fmtAgo, nowIso, today, fillTemplate, money, localDate } from '../core/util.js';

export function JobPage({ id }) {
  const store = useStore();
  const { navigate, back } = useApp();
  const { ask } = useUi();
  const job = store.get('jobs', id);
  if (!job) return <div className="page"><Empty>This job was deleted.</Empty></div>;
  const client = store.get('clients', job.client_id) || {};
  const save = (patch) => { store.batch(() => { store.patch('jobs', id, patch); syncJob(store, id); }); };

  const remove = async () => {
    if (!(await ask(`Delete this ${typeLabel(job.type).toLowerCase()} job for ${client.name}? Its contract records, payments, tasks and calendar entries go too (files in the data folder stay).`, { danger: true, ok: 'Delete job' }))) return;
    store.batch(() => {
      for (const t of ['contracts', 'payments', 'tasks', 'calendar_items', 'activities']) for (const r of store.list(t, { where: { job_id: id } })) store.remove(t, r.id);
      store.remove('jobs', id);
    });
    back();
  };

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <div className="eyebrow"><button className="link" onClick={() => navigate('client', client.id)}>{client.name}</button> · {typeLabel(job.type)}{job.stage === 'lost' && job.lost_reason ? ` · lost: ${job.lost_reason}` : ''}</div>
          <h1><Input className="title-input" value={job.title || `${client.name} · ${typeLabel(job.type)}`} onCommit={(v) => save({ title: v.trim() === `${client.name} · ${typeLabel(job.type)}` ? null : v.trim() || null })} aria-label="Job title" /></h1>
        </div>
        <div className="toolbar"><ContactLinks client={client} /><StageSelect job={job} /></div>
      </header>
      <div className="cols cols-2-1">
        <div>
          <ShootCard job={job} save={save} />
          <ContractCard job={job} client={client} />
          <PaymentsCard job={job} />
          <DeliveryCard job={job} client={client} save={save} />
          <TrackerCard job={job} client={client} />
          <Timeline jobId={id} clientId={client.id} />
        </div>
        <div>
          <TasksCard job={job} />
          <JobPhotos job={job} />
          <PlanCard job={job} save={save} />
          <FilesCard job={job} client={client} />
          <Card title="Saved replies" className="card-snippets">
            <SnippetPicker client={client} job={job} onUsed={(s) => logActivity(store, { client_id: client.id, job_id: id, kind: 'text', body: `Sent “${s.title}”` })} />
          </Card>
          <div className="row"><Button small kind="ghost-danger" onClick={remove}>Delete job</Button></div>
        </div>
      </div>
    </div>
  );
}

function ShootCard({ job, save }) {
  const { store, ctx, host } = useApp();
  const { ask, toast, run } = useUi();
  const [places, setPlaces] = useState(null);
  const packages = store.list('packages', { order: 'sort' }).filter((p) => p.active || p.id === job.package_id);

  const reschedule = useReschedule();
  const changeDate = async (field, v) => {
    if (field === 'shoot_date') return reschedule(job, v || null);
    save({ [field]: v || null });
  };

  const find = () => run(async () => {
    const res = await geocode(ctx, job.location_name);
    if (!res.length) throw new Error('No place found. Try adding the city.');
    setPlaces(res);
  });

  const mapUrl = job.lat != null ? `https://www.google.com/maps/search/?api=1&query=${job.lat},${job.lng}` : job.location_name ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(job.location_name)}` : null;
  return (
    <Card title="Shoot" actions={<ShootConditions job={job} />}>
      <div className="form">
        <Field label="Type"><Select value={job.type} onChange={(v) => v && save({ type: v })} options={TYPE_OPTIONS} /></Field>
        <Field label="Package"><Select value={job.package_id} options={packages.map((p) => [p.id, `${p.name}${p.price != null ? ' · ' + money(p.price) : ''}`])} placeholder="-"
          onChange={(v) => { const p = packages.find((x) => x.id === v); save({ package_id: v, quoted_total: p && p.price != null ? p.price : job.quoted_total }); }} /></Field>
        <Field label="Date"><input type="date" value={job.shoot_date || ''} onChange={(e) => changeDate('shoot_date', e.target.value)} /></Field>
        <Field label="Start time"><input type="time" value={job.start_time || ''} onChange={(e) => save({ start_time: e.target.value || null })} /></Field>
        <Field label="Coverage (minutes)"><Input type="number" value={job.coverage_minutes ?? ''} onCommit={(v) => save({ coverage_minutes: v })} /></Field>
        <Field label="Quoted total"><Input value={job.quoted_total ?? ''} onCommit={(v) => save({ quoted_total: v.replace(/[$,]/g, '') })} placeholder="$" /></Field>
        <Field label="Location" wide>
          <div className="row">
            <Input value={job.location_name} onCommit={(v) => save({ location_name: v || null, lat: null, lng: null })} placeholder="e.g. Bolsa Chica State Beach" />
            <Button onClick={find} disabled={!job.location_name}>Find on map</Button>
            {mapUrl && <Button kind="ghost" onClick={() => host.openUrl(mapUrl)}>Open map</Button>}
          </div>
          {places && (
            <div className="place-results">
              {places.map((p) => <button key={p.name} onClick={() => { save({ lat: p.lat, lng: p.lng }); setPlaces(null); toast('Location pinned: sunset and weather now use it.'); }}>{p.name}</button>)}
              <button className="muted" onClick={() => setPlaces(null)}>Cancel</button>
            </div>
          )}
          {job.lat != null && <span className="hint">Pinned at {job.lat.toFixed(4)}, {job.lng.toFixed(4)}</span>}
        </Field>
        <Field label="Parking, permits, meeting spot" wide><Input value={job.location_notes} onCommit={(v) => save({ location_notes: v })} multiline rows={1} /></Field>
      </div>
      <AvailabilityNote date={job.shoot_date} excludeJobId={job.id} />
      {job.reschedule_count > 0 && <p className="hint">Rescheduled {job.reschedule_count}× (contract allows one free reschedule).</p>}
    </Card>
  );
}

function ContractCard({ job, client }) {
  const { store, host, ctx, navigate } = useApp();
  const { run, ask } = useUi();
  const copy = useCopy();
  const [sending, setSending] = useState(false);
  const c = activeContract(store, job.id);
  const all = store.list('contracts', { where: { job_id: job.id }, order: 'created_at desc' });
  const templates = listTemplates(store);
  const [tpl, setTpl] = useState(templates.find((t) => t.id === job.type) ? job.type : templates[0] && templates[0].id);

  if (!c) {
    return (
      <Card title="Contract">
        <div className="row">
          <Select value={tpl} onChange={setTpl} options={templates.map((t) => [t.id, t.name])} aria-label="Template" />
          <Button kind="primary" onClick={() => { const nc = createContract(store, job, tpl); navigate('contract', nc.id); }}>Create contract</Button>
        </div>
        <p className="hint">Filled in from this job: names, date, time, location and package price.</p>
        {all.length > 0 && <p className="hint">{all.length} void contract{all.length > 1 ? 's' : ''}.</p>}
      </Card>
    );
  }
  const statusLabel = (CONTRACT_STATUSES.find((s) => s[0] === c.status) || [0, c.status])[1];
  // a send asked for on the phone, through the sync server: never a second one from here meanwhile,
  // and a warning when it may have gone out
  const { busy: fromPhone, warning: phoneUnsure } = phoneContractSend(store, c, { now: Date.parse(store.stamp()), label: serverEsignLabel(store) });
  const esign = c.esign_provider ? { completed: 'signed online', opened: 'opened by client', declined: 'declined', cancelled: 'cancelled', sent: 'waiting for client' }[c.esign_status] || c.esign_status : null;

  return (
    <Card title="Contract" actions={<Pill tone={{ signed: 'good', sent: 'warn', void: 'muted' }[c.status]}>{statusLabel}{esign ? ` · ${esign}` : ''}</Pill>}>
      <div className="row wrap">
        <Button kind="primary" onClick={() => navigate('contract', c.id)}>{c.status === 'draft' ? 'Edit contract' : 'View / edit'}</Button>
        <Button onClick={() => run(() => saveContractPdf(host, store, c.id, { markSent: c.status === 'draft' }), (r) => `Saved ${r.fileName}`)}>
          {c.status === 'draft' ? 'Save PDF & mark sent' : 'Save PDF again'}
        </Button>
        {c.pdf_path && <Button kind="ghost" onClick={() => run(() => host.openPath(c.pdf_path))}>Open PDF</Button>}
        {c.status !== 'signed' && c.status !== 'void' && <Button disabled={fromPhone} onClick={() => setSending(true)}>Send for e-signature…</Button>}
        {c.esign_id && !['completed', 'declined', 'cancelled'].includes(c.esign_status) && <Button kind="ghost" onClick={() => run(() => checkSignature(ctx, c.id), (s) => `Status: ${s}`)}>Check status</Button>}
        {c.esign_link && c.esign_status !== 'completed' && <Button kind="ghost" onClick={() => copy(c.esign_link, 'Signing link copied')}>Copy signing link</Button>}
      </div>
      <div className="row wrap">
        {c.status !== 'signed' && <Button small kind="ghost" onClick={() => setContractStatus(store, c.id, 'signed')}>Mark signed</Button>}
        <Button small kind="ghost" onClick={() => run(async () => {
          const p = await host.pickFile({ title: 'Signed contract (PDF or photo)', filters: [{ name: 'PDF or image', extensions: ['pdf', 'jpg', 'jpeg', 'png', 'heic'] }] });
          if (p) return attachSignedCopy(host, store, c.id, p);
        }, (r) => (r ? 'Signed copy attached' : null))}>Attach signed copy…</Button>
        {c.signed_pdf_path && <Button small kind="ghost" onClick={() => run(() => host.openPath(c.signed_pdf_path))}>Open signed copy</Button>}
        <Button small kind="ghost-danger" onClick={async () => { if (await ask('Void this contract? You can then make a new one.', { danger: true, ok: 'Void' })) setContractStatus(store, c.id, 'void'); }}>Void</Button>
      </div>
      {fromPhone && c.status !== 'signed' && c.status !== 'void' && <p className="hint">Being sent from the phone…</p>}
      {phoneUnsure && <p className="hint warn-text">{phoneUnsure}</p>}
      <p className="hint">
        {c.sent_at ? `Sent ${fmtAgo(c.sent_at)}. ` : ''}{c.signed_at ? `Signed ${fmtDay(localDate(c.signed_at))}. ` : ''}
        {c.status === 'sent' && !c.esign_id ? 'Clients who sign on paper: attach a photo or scan of the signed copy.' : ''}
      </p>
      {sending && <SendSignature contract={c} client={client} onClose={() => setSending(false)} />}
    </Card>
  );
}

function SendSignature({ contract, client, onClose }) {
  const { store, ctx, host, navigate } = useApp();
  const { run } = useUi();
  const copy = useCopy();
  const [st, setSt] = useState(null);
  const [email, setEmail] = useState(client.email || '');
  const [mode, setMode] = useState(client.email ? 'email' : 'link');
  const [done, setDone] = useState(null);
  useEffect(() => { esignStatus(ctx).then(setSt); }, [ctx]);
  const biz = getBusiness(store);
  if (st && !st.connected) {
    return (
      <Modal title="Send for e-signature" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <p>Connect {st.label} first, in <button className="link" onClick={() => { onClose(); navigate('settings', null, { tab: 'connections' }); }}>Settings → Connections</button>.</p>
      </Modal>
    );
  }
  const send = () => run(async () => {
    if (mode === 'email' && email && email !== client.email) store.patch('clients', client.id, { email });
    const r = await sendForSignature(ctx, contract.id, { email: mode === 'email' ? email : undefined, sendEmail: mode === 'email' });
    setDone(r);
  });
  return (
    <Modal title="Send for e-signature" onClose={onClose} footer={done ? <Button kind="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={send}>Send</Button></>}>
      {done ? (
        <div>
          {done.ownerLink && <>
            <p>Sign it yourself first:</p>
            <div className="row"><input readOnly value={done.ownerLink} /><Button onClick={() => copy(done.ownerLink, 'Link copied')}>Copy</Button><Button onClick={() => host.openUrl(done.ownerLink)}>Open</Button></div>
          </>}
          <p>Sent. {mode === 'email' ? `${st.label} emails ${email} a link to sign${done.ownerLink ? ' once you have signed' : ''}.` : `Text or DM this link to the client${done.ownerLink ? ' after you have signed' : ''}:`}</p>
          {done.link && <div className="row"><input readOnly value={done.link} /><Button onClick={() => copy(done.link, 'Link copied')}>Copy</Button></div>}
          <p className="hint">The app checks for the signature every few minutes and saves the signed PDF in the client's folder.</p>
        </div>
      ) : (
        <div>
          <p>The client signs online; the signed PDF comes back into {client.name}'s folder automatically.</p>
          {biz.signatureImage ? <p className="hint">Your saved signature is already on the PDF, so only the client signs.</p>
            : <p className="hint">No saved signature (Settings → Business), so {st?.label || 'the signing service'} asks you to sign first, then sends it to the client.</p>}
          <label className="radio"><input type="radio" checked={mode === 'email'} onChange={() => setMode('email')} /> Email it to the client</label>
          {mode === 'email' && <Field label="Client email"><input type="email" value={email} onChange={(e) => setEmail(e.target.value)} /></Field>}
          <label className="radio"><input type="radio" checked={mode === 'link'} onChange={() => setMode('link')} /> I'll text or DM the link myself</label>
        </div>
      )}
    </Modal>
  );
}

function PaymentsCard({ job }) {
  const { store, host } = useApp();
  const { run, ask } = useUi();
  const [editing, setEditing] = useState(null);
  const m = jobMoney(store, job);
  const pays = [...m.payments].sort((a, b) => (a.due_on || a.received_at || '').localeCompare(b.due_on || b.received_at || ''));
  return (
    <Card title="Payments" actions={<span className="money-summary">Total <Money value={m.total} /> · Paid <Money value={m.paid} /> · Due <b><Money value={m.outstanding} /></b></span>}>
      {pays.length === 0 && <Empty>No payments yet. The retainer and balance appear once the contract has a total.</Empty>}
      {pays.length > 0 && (
        <table className="table">
          <thead><tr><th>Payment</th><th className="num">Amount</th><th>Due</th><th>Received</th><th /></tr></thead>
          <tbody>
            {pays.map((p) => (
              <tr key={p.id} className={p.received_at ? '' : 'pending'}>
                <td>{(PAYMENT_KINDS.find((k) => k.id === p.kind) || { label: p.kind }).label}{p.note && p.note !== 'From contract' ? <span className="muted"> · {p.note}</span> : null}</td>
                <td className="num"><Money value={p.kind === 'refund' ? -Math.abs(p.amount) : p.amount} /></td>
                <td>{p.due_on ? fmtDay(p.due_on) : '-'}</td>
                <td>{p.received_at ? `${fmtDay(localDate(p.received_at))}${p.method ? ' · ' + p.method : ''}` : <Button small kind="primary" onClick={() => setEditing({ ...p, received_at: today() })}>Record</Button>}</td>
                <td className="row-actions">
                  {p.received_at && (p.receipt_path
                    ? <Button small kind="ghost" onClick={() => run(() => host.openPath(p.receipt_path))}>Receipt</Button>
                    : <Button small kind="ghost" onClick={() => run(() => saveReceipt(host, store, p.id), 'Receipt saved to the client folder')}>Make receipt</Button>)}
                  <button className="icon" title="Edit" onClick={() => setEditing(p)}>✎</button>
                  {!p.id.startsWith('pay-') && <button className="icon danger" title="Delete" onClick={async () => { if (await ask('Delete this payment?', { danger: true, ok: 'Delete' })) store.remove('payments', p.id); }}>✕</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="row"><Button small onClick={() => setEditing({ job_id: job.id, kind: 'extra', amount: '', received_at: today() })}>+ Add payment</Button></div>
      {editing && <PaymentModal payment={editing} job={job} onClose={() => setEditing(null)} />}
    </Card>
  );
}

export function PaymentModal({ payment, job, onClose }) {
  const { store } = useApp();
  const { toast } = useUi();
  const biz = getBusiness(store);
  const methods = (biz.paymentMethods || []).map((m) => m.replace(/\s*\(.*$/, ''));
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
    <Modal title={payment.id ? 'Payment' : 'Add payment'} onClose={onClose} footer={<><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Save</Button></>}>
      <div className="grid2">
        <Field label="Kind"><Select value={p.kind} onChange={set('kind')} options={PAYMENT_KINDS} /></Field>
        <Field label="Amount"><input inputMode="decimal" value={p.amount ?? ''} onChange={(e) => set('amount')(e.target.value)} autoFocus /></Field>
        <Field label="Received on" hint="Leave empty if not paid yet"><input type="date" value={p.received_at || ''} onChange={(e) => set('received_at')(e.target.value)} /></Field>
        <Field label="Method"><Select value={p.method} onChange={set('method')} options={methods} placeholder="-" /></Field>
        <Field label="Due on"><input type="date" value={p.due_on || ''} onChange={(e) => set('due_on')(e.target.value || null)} /></Field>
        <Field label="Note"><input value={p.note === 'From contract' ? '' : p.note || ''} onChange={(e) => set('note')(e.target.value)} /></Field>
      </div>
      {p.method === 'Credit Card' && <p className="hint">Card payments carry the 3% processing fee: record the full amount the client paid.</p>}
    </Modal>
  );
}

function DeliveryCard({ job, client, save }) {
  const { store, host } = useApp();
  const copy = useCopy();
  const prefs = getPrefs(store);
  const link = reviewLink(store);
  const askReview = () => {
    const snip = store.list('snippets').find((s) => /gallery|review/i.test(s.title));
    const text = fillTemplate(snip ? snip.body : 'Hi {first_name}! If you have a minute, a Google review would mean a lot: {review_link}', snippetContext(store, job, client));
    copy(text, 'Review request copied. Paste it in your text or DM.');
    save({ review_requested_at: nowIso() });
    logActivity(store, { client_id: client.id, job_id: job.id, kind: 'text', body: 'Asked for a Google review' });
  };
  return (
    <Card title="Delivery & review">
      <div className="form">
        <Field label="Gallery link" wide>
          <div className="row">
            <Input value={job.gallery_url} onCommit={(v) => save({ gallery_url: v || null })} placeholder="https://…" />
            {job.gallery_url && <Button kind="ghost" onClick={() => host.openUrl(job.gallery_url)}>Open</Button>}
          </div>
        </Field>
        <Field label="Gallery due" hint={job.delivery_due_manual ? 'Set by hand' : 'From the shoot date + delivery time in the contract'}>
          <input type="date" value={job.delivery_due || ''} onChange={(e) => save({ delivery_due: e.target.value || null, delivery_due_manual: e.target.value ? 1 : 0 })} />
        </Field>
        <Field label="Posting permission" hint={job.type === 'proposal' ? 'Proposal contracts say: nothing public until the engagement is announced.' : null}>
          <Select value={job.posting_permission || prefs.postingDefault[job.type]} onChange={(v) => save({ posting_permission: v })}
            options={[['yes', 'OK to post'], ['hold', 'Hold until announced'], ['no', 'Do not post']]} />
        </Field>
      </div>
      <div className="row wrap">
        {job.delivered_at
          ? <><Pill tone="good">Delivered {fmtDay(localDate(job.delivered_at))}</Pill><Button small kind="ghost" onClick={() => save({ delivered_at: null })}>Undo</Button></>
          : <Button kind="primary" onClick={() => save({ delivered_at: nowIso() })} disabled={STAGE_INDEX[job.stage] < STAGE_INDEX.booked}>Mark gallery delivered</Button>}
        {job.reviewed_at ? <Pill tone="good">Reviewed ★</Pill>
          : <Button onClick={askReview} disabled={!job.delivered_at} title={link ? '' : 'Set up Google reviews in Settings to include your review link'}>
            {job.review_requested_at ? `Asked ${fmtAgo(job.review_requested_at)} · ask again` : 'Ask for a review'}</Button>}
        {!job.reviewed_at && job.review_requested_at && <Button small kind="ghost" onClick={() => save({ reviewed_at: nowIso() })}>They reviewed</Button>}
      </div>
    </Card>
  );
}

// The client's page on kev-bot.me: where their shoot is at, from the inquiry to the review.
function TrackerCard({ job, client }) {
  const { ctx, store, host, navigate, syncIntegrations } = useApp();
  const { ask } = useUi();
  const copy = useCopy();
  const [st, setSt] = useState(null);
  useEffect(() => { trackerStatus(ctx).then(setSt).catch(() => {}); }, [ctx, job.tracker_code]);
  const cfg = getIntegration(store, 'tracker');
  const first = (client.name || '').trim().split(/\s+/)[0] || 'your client';
  const patch = (fields) => store.patch('jobs', job.id, fields);
  const notConnected = st && !st.connected && (
    <p className="hint">Add the tracker key in <button className="link" onClick={() => navigate('settings', null, { tab: 'connections' })}>Settings &gt; Connections</button> so the page goes online.</p>
  );
  if (!job.tracker_code) {
    return (
      <Card title="Client tracker">
        <p>Give {first} a private page on kev-bot.me that shows where their {typeLabel(job.type).toLowerCase()} is at, from the inquiry to the review. It updates on its own as the job moves along.</p>
        {notConnected}
        <div className="row">
          <Button disabled={job.stage === 'lost'} onClick={() => { startTracker(store, job.id); syncIntegrations({ force: true, only: 'tracker' }); }}>Make a tracker page</Button>
        </div>
      </Card>
    );
  }
  const url = trackerUrl(ctx, job.tracker_code);
  const t = trackerFor(store, job);
  const auto = autoTrackerStep(store, job);
  const step = t ? t.step : null;
  const notes = job.tracker_notes || {};
  const links = job.tracker_links || {};
  const takeDown = async () => {
    if (!(await ask(`Take ${first}'s tracker page down? The link stops working. You can make a new page later (with a new link).`, { danger: true, ok: 'Take it down' }))) return;
    stopTracker(store, job.id);
    syncIntegrations({ force: true, only: 'tracker' });
  };
  const sent = cfg.sent && cfg.sent[job.tracker_code];
  return (
    <Card title="Client tracker" actions={step ? <Pill tone={step === 'complete' ? 'good' : undefined}>{trackerStepLabel(step)}</Pill> : <Pill tone="muted">Offline</Pill>}>
      <div className="stack">
        <div className="row wrap">
          <code className="tracker-link">{url}</code>
          <Button small onClick={() => copy(url, 'Tracker link copied. Send it to ' + first + '.')}>Copy link</Button>
          <Button small kind="ghost" onClick={() => host.openUrl(url)}>Open</Button>
        </div>
        {notConnected}
        {job.stage === 'lost' && <p className="hint">This job is lost, so its page is down.</p>}
        {cfg.lastError && st?.connected && <div className="banner banner-danger">{cfg.lastError}</div>}
        <div className="form">
          <Field label="Step shown" hint={job.tracker_step ? 'Set by hand' : 'From the stage, contract, payments and dates'}>
            <Select value={job.tracker_step || ''} onChange={(v) => patch({ tracker_step: v })}
              placeholder={`Automatic (${auto ? trackerStepLabel(auto) : 'none'})`} options={TRACKER_STEPS.map((s) => [s.id, s.label])} aria-label="Tracker step" />
          </Field>
          {step && step !== 'complete' && (
            <Field label={`Note on "${trackerStepLabel(step)}"`} hint="Shown to the client under this step" wide>
              <Input value={notes[step] || ''} onCommit={(v) => patch({ tracker_notes: { ...notes, [step]: v.trim() || undefined } })} placeholder="Optional" />
            </Field>
          )}
          {TRACKER_LINK_STEPS.map((s) => (
            <Field key={s.id} label={`${s.label} link`} hint={step === s.id ? 'The button on the current step' : null}>
              <Input value={links[s.id] || ''} onCommit={(v) => patch({ tracker_links: { ...links, [s.id]: v.trim() || undefined } })} placeholder="https://…" />
            </Field>
          ))}
        </div>
        <p className="hint">The contract's signing link, the gallery link and your Google review link are added on their own.</p>
        <div className="row">
          {sent && cfg.lastSync && <span className="muted small">Updated {fmtAgo(cfg.lastSync)}</span>}
          <Button small kind="ghost-danger" onClick={takeDown}>Take page down</Button>
        </div>
      </div>
    </Card>
  );
}

function TasksCard({ job }) {
  const { store } = useApp();
  const [title, setTitle] = useState('');
  const [due, setDue] = useState('');
  const tasks = store.list('tasks', { where: { job_id: job.id } }).sort((a, b) => (!!a.done_at - !!b.done_at) || (a.due_on || '9').localeCompare(b.due_on || '9'));
  const add = () => { if (!title.trim()) return; store.save('tasks', { job_id: job.id, title: title.trim(), due_on: due || null }); setTitle(''); setDue(''); };
  return (
    <Card title="To-do">
      <ul className="tasks">
        {tasks.map((t) => (
          <li key={t.id} className={t.done_at ? 'done' : t.due_on && t.due_on < today() ? 'late' : ''}>
            <Check checked={!!t.done_at} onChange={(v) => store.patch('tasks', t.id, { done_at: v ? nowIso() : null })}>{t.title}</Check>
            {t.due_on && <span className="muted">{fmtDay(t.due_on)}</span>}
            {!t.auto_key && <button className="icon danger" title="Delete" onClick={() => store.remove('tasks', t.id)}>✕</button>}
          </li>
        ))}
        {tasks.length === 0 && <li className="muted">Nothing yet.</li>}
      </ul>
      <div className="log-row">
        <input placeholder="Add a to-do…" value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        <input type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due" />
        <Button onClick={add}>Add</Button>
      </div>
    </Card>
  );
}

function PlanCard({ job, save }) {
  return (
    <Card title="Plan">
      <div className="form one">
        <Field label="Shot list"><Input value={job.shot_list} onCommit={(v) => save({ shot_list: v })} multiline rows={3} placeholder="Must-have shots, family groupings…" /></Field>
        <Field label="Gear"><Input value={job.gear_list} onCommit={(v) => save({ gear_list: v })} multiline rows={2} placeholder="Bodies, lenses, flash, reflector…" /></Field>
        <Field label="Second shooter"><Input value={job.second_shooter} onCommit={(v) => save({ second_shooter: v })} /></Field>
        <Field label="Notes"><Input value={job.notes} onCommit={(v) => save({ notes: v })} multiline rows={2} /></Field>
      </div>
    </Card>
  );
}

function FilesCard({ job, client }) {
  const { host } = useApp();
  const { run } = useUi();
  const store = useStore(['contracts', 'payments']);
  const dir = jobFolder(client, job);
  const [files, setFiles] = useState([]);
  const refresh = () => host.list(dir).then(setFiles).catch(() => setFiles([]));
  useEffect(() => { refresh(); }, [dir, store.list('contracts', { where: { job_id: job.id } }).map((c) => c.pdf_path + c.signed_pdf_path).join(), store.list('payments', { where: { job_id: job.id } }).map((p) => p.receipt_path).join()]); // eslint-disable-line
  const attach = () => run(async () => {
    const p = await host.pickFile({ title: 'Add a file to this job' });
    if (!p) return null;
    const name = p.split(/[\\/]/).pop();
    await host.importFile(p, `${dir}/${name}`);
    refresh();
    return name;
  }, (n) => (n ? `Added ${n}` : null));
  return (
    <Card title="Files" actions={<><Button small kind="ghost" onClick={attach}>Add…</Button><Button small kind="ghost" onClick={() => run(async () => { await host.mkdir(dir); await host.reveal(dir); })}>Show folder</Button></>}>
      <p className="hint path">{dir}</p>
      <ul className="files">
        {files.filter((f) => !f.isDir && !f.name.startsWith('.')).map((f) => (
          <li key={f.name}><button className="link" onClick={() => run(() => host.openPath(`${dir}/${f.name}`))}>{f.name}</button></li>
        ))}
        {files.length === 0 && <li className="muted">No files yet.</li>}
      </ul>
    </Card>
  );
}

// the e-signing service the server sends with (handed over from a computer), else this computer's
function serverEsignLabel(store) {
  const id = serverServices(store).esign?.provider;
  return (ESIGN_PROVIDERS.find((p) => p.id === id) || esignProvider(store)).label;
}
