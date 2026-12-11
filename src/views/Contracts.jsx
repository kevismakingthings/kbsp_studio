import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Field, Select, Check, Empty, Pill, Tabs, AutoGrow, useUi } from '../components/ui.jsx';
import { KBContract } from '../contract/contract-layout.js';
import { BUILTIN_TEMPLATES } from '../contract/templates.js';
import { allFields, listTemplates, templateFor, blankContractData, saveContractPdf, setContractStatus, CONTRACT_STATUSES } from '../core/contracts.js';
import { getBusiness, getPrefs } from '../core/seed.js';
import { syncJob } from '../core/automation.js';
import { typeLabel } from '../core/schema.js';
import { fmtAgo, fmtDay } from '../core/util.js';

const clone = (o) => JSON.parse(JSON.stringify(o));
const FIELD_TYPES = [['text', 'Text'], ['multiline', 'Multi-line text'], ['date', 'Date'], ['time', 'Time'], ['checklist', 'Checkboxes']];
const CLAUSE_HELP = 'One paragraph per line. Start a line with "• " or "- " for a bullet. {notice}, {images}, {delivery} and any field key are filled in; {notice|possessive} prints "7 days\'".';

// ---------------------------------------------------------------- list
export function ContractsList({ tab: initialTab }) {
  const store = useStore();
  const { navigate } = useApp();
  const [tab, setTab] = useState(initialTab || 'contracts');
  const [status, setStatus] = useState(null);
  const contracts = store.list('contracts', { order: 'updated_at desc' }).filter((c) => !status || c.status === status);
  return (
    <div className="page">
      <header className="page-head"><h1>Contracts</h1><Tabs tabs={[['contracts', 'Contracts'], ['templates', 'Templates']]} value={tab} onChange={setTab} /></header>
      {tab === 'templates' ? <TemplateEditor /> : (
        <Card actions={<Select value={status} onChange={setStatus} options={CONTRACT_STATUSES} placeholder="All statuses" />}>
          {contracts.length === 0 ? <Empty>No contracts yet. Open a job and choose “Create contract”.</Empty> : (
            <table className="table clickable">
              <thead><tr><th>Client</th><th>Template</th><th>Shoot</th><th>Status</th><th>Updated</th></tr></thead>
              <tbody>
                {contracts.map((c) => {
                  const job = store.get('jobs', c.job_id) || {};
                  const client = store.get('clients', job.client_id) || {};
                  return (
                    <tr key={c.id} onClick={() => navigate('contract', c.id)}>
                      <td><b>{client.name || c.data?.fields?.client_name}</b></td>
                      <td>{c.data?.template?.name || c.template_id}</td>
                      <td>{job.shoot_date ? fmtDay(job.shoot_date, { year: true }) : ''}</td>
                      <td><Pill tone={{ signed: 'good', sent: 'warn', void: 'muted' }[c.status]}>{(CONTRACT_STATUSES.find((s) => s[0] === c.status) || [0, c.status])[1]}</Pill>{c.esign_status && c.status !== 'signed' ? <span className="muted"> · e-sign {c.esign_status}</span> : null}</td>
                      <td className="muted">{fmtAgo(c.updated_at)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </Card>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- preview
export function ContractPreview({ data, business, onBlanks }) {
  const [pages, setPages] = useState([]);
  const [err, setErr] = useState(null);
  useEffect(() => {
    const t = setTimeout(() => {
      try {
        const ps = KBContract.layout(KBContract.buildModel(data, data.template, business));
        setPages(ps.map((p) => KBContract.renderSVG(p)));
        setErr(null);
        if (onBlanks) {
          onBlanks(allFields(data.template).filter((f) => f.type !== 'checklist' && !String((data.fields || {})[f.key] || '').trim()).map((f) => f.label.replace(/:$/, '')));
        }
      } catch (e) { setErr(e.message); }
    }, 120);
    return () => clearTimeout(t);
  }, [data, business, onBlanks]);
  return (
    <div className="preview">
      <div className="preview-bar muted">{pages.length} page{pages.length === 1 ? '' : 's'} · preview matches the PDF exactly</div>
      {err && <div className="banner banner-danger">Preview error: {err}</div>}
      <div className="pages">{pages.map((svg, i) => <div key={i} className="page-svg" dangerouslySetInnerHTML={{ __html: svg }} />)}</div>
    </div>
  );
}

// ---------------------------------------------------------------- contract editor
export function ContractEditor({ id }) {
  const store = useStore(['contracts', 'settings', 'templates']);
  const { host, navigate } = useApp();
  const { run, ask } = useUi();
  const row = store.get('contracts', id);
  const [data, setData] = useState(row ? row.data : null);
  const [blanks, setBlanks] = useState([]);
  const saveTimer = useRef(null);
  const latestId = useRef(id);
  const business = getBusiness(store);

  useEffect(() => { if (row && latestId.current !== id) { latestId.current = id; setData(row.data); } }, [id]); // eslint-disable-line
  useEffect(() => () => clearTimeout(saveTimer.current), []);
  if (!row || !data) return <div className="page"><Empty>This contract was deleted.</Empty></div>;
  const job = store.get('jobs', row.job_id) || {};
  const client = store.get('clients', job.client_id) || {};
  const tpl = data.template;
  const latest = templateFor(store, row.template_id);
  const outdated = latest && JSON.stringify({ ...latest, builtin: undefined, id: undefined, name: undefined }) !== JSON.stringify({ ...tpl, builtin: undefined, id: undefined, name: undefined });
  const locked = row.status === 'signed' || row.status === 'void';

  const update = (fn) => {
    setData((d) => {
      const next = clone(d);
      fn(next);
      clearTimeout(saveTimer.current);
      saveTimer.current = setTimeout(() => { store.patch('contracts', id, { data: next }); syncJob(store, row.job_id); }, 300);
      return next;
    });
  };
  const flush = () => { clearTimeout(saveTimer.current); store.patch('contracts', id, { data }); syncJob(store, row.job_id); };

  return (
    <div className="editor">
      <section className="editor-form">
        <div className="form-head">
          <div>
            <div className="eyebrow"><button className="link" onClick={() => navigate('job', job.id)}>← {client.name} · {job.title || typeLabel(job.type)}</button></div>
            <h1>{tpl.title}</h1>
          </div>
          <Select value={row.status} options={CONTRACT_STATUSES} onChange={(v) => v && setContractStatus(store, id, v)} aria-label="Status" className={`status-select status-${row.status}`} />
        </div>
        {locked && <div className="banner">This contract is {row.status}. Changes here won't change what the client signed; void it and make a new one for real changes.</div>}
        {outdated && !locked && (
          <div className="banner">The “{latest.name}” template changed since this contract was made. This contract keeps its original wording.{' '}
            <Button small onClick={async () => {
              if (!(await ask(`Update this contract to the latest “${latest.name}” template? Filled-in details are kept; wording and layout come from the template.`))) return;
              update((d) => {
                const t = clone(latest); delete t.builtin;
                d.template = t;
                for (const f of allFields(t)) if (!(f.key in d.fields)) d.fields[f.key] = f.type === 'checklist' ? [] : f.default || '';
                for (const v of t.vars || []) if (!(v.key in d.vars)) d.vars[v.key] = v.default || '';
              });
            }}>Use latest template</Button></div>
        )}

        <Section title="Event details">
          <div className="grid2">{allFields(tpl).map((f) => <FieldInput key={f.key} f={f} value={data.fields[f.key]} onChange={(v) => update((d) => { d.fields[f.key] = v; })} />)}</div>
        </Section>

        <Section title="Package & fees">
          <LineItems items={data.lineItems} onChange={(items) => update((d) => { d.lineItems = items; })} />
          <p className="hint">Type a number for a price (“300” prints as $300) or words like “Included”. Leave a price empty to print a blank $____ line for handwriting (the total then prints blank too).</p>
        </Section>

        <Section title="Payment">
          <div className="grid3">
            <Field label="Retainer %"><input type="number" min="0" max="100" step="5" value={data.retainerPct} onChange={(e) => update((d) => { d.retainerPct = Number(e.target.value) || 0; })} /></Field>
            <Field label="Retainer due"><input value={data.retainerDue} onChange={(e) => update((d) => { d.retainerDue = e.target.value; })} /></Field>
            <Field label="Balance due"><input value={data.balanceDue} onChange={(e) => update((d) => { d.balanceDue = e.target.value; })} /></Field>
          </div>
          <Check checked={data.showQuoteNote !== false} onChange={(v) => update((d) => { d.showQuoteNote = v; })}>Print the “Quote valid for the date above…” note (when the total is known)</Check>
          <Field label="Extra note under the fees (optional)" wide><AutoGrow rows={1} value={data.extraNote || ''} onChange={(e) => update((d) => { d.extraNote = e.target.value; })} /></Field>
          <div className="field"><span className="field-label">Tick payment methods (optional)</span>
            <div className="checks">{(business.paymentMethods || []).map((m) => (
              <Check key={m} checked={(data.paymentChecked || []).includes(m)} onChange={(v) => update((d) => { d.paymentChecked = v ? [...(d.paymentChecked || []), m] : (d.paymentChecked || []).filter((x) => x !== m); })}>{m}</Check>
            ))}</div>
          </div>
        </Section>

        <Section title="Terms">
          <div className="grid3">{(tpl.vars || []).map((v) => (
            <Field key={v.key} label={v.label} hint={v.hint}><input value={data.vars[v.key] ?? ''} placeholder={v.default || ''} onChange={(e) => update((d) => { d.vars[v.key] = e.target.value; })} /></Field>
          ))}</div>
          {data.clauses ? (
            <div>
              <p className="hint">This contract has its own wording. {CLAUSE_HELP}</p>
              <ClauseEditor clauses={data.clauses} onChange={(cl) => update((d) => { d.clauses = cl; })} />
              <Button small kind="ghost" onClick={async () => { if (await ask('Throw away this contract\'s custom wording and use the template text?')) update((d) => { d.clauses = null; }); }}>Reset wording to template</Button>
            </div>
          ) : <Button small onClick={() => update((d) => { d.clauses = clone(tpl.clauses); })}>Edit clause wording for this contract only…</Button>}
        </Section>

        <Section title="Signatures">
          <Field label="Client printed name" hint={`Defaults to the client name. Photographer: ${business.ownerName || '(set in Settings)'}${business.signatureImage ? ' (your saved signature is stamped on the PDF)' : ''}`}>
            <input value={data.clientPrintedName || ''} placeholder={data.fields.client_name || '________________'} onChange={(e) => update((d) => { d.clientPrintedName = e.target.value; })} />
          </Field>
        </Section>

        <Section title="Private notes">
          <AutoGrow rows={2} placeholder="Not printed." value={data.notes || ''} onChange={(e) => update((d) => { d.notes = e.target.value; })} />
        </Section>

        <div className="form-actions sticky-actions">
          <Button kind="primary" onClick={() => run(() => { flush(); return saveContractPdf(host, store, id, { markSent: row.status === 'draft' }); }, (r) => `Saved ${r.fileName} to ${client.name}'s folder`)}>
            {row.status === 'draft' ? 'Save PDF & mark sent' : 'Save PDF'}
          </Button>
          {row.pdf_path && <Button onClick={() => run(() => host.openPath(row.pdf_path))}>Open PDF</Button>}
          <Button kind="ghost" onClick={() => { flush(); navigate('job', job.id); }}>Back to job</Button>
          <span className="muted small">{blanks.length ? `Blank: ${blanks.join(', ')} (prints as ________ for handwriting)` : ''}</span>
        </div>
      </section>
      <ContractPreview data={data} business={business} onBlanks={setBlanks} />
    </div>
  );
}

function Section({ title, children }) {
  return <section className="section"><h2>{title}</h2>{children}</section>;
}

function FieldInput({ f, value, onChange }) {
  const type = f.type || 'text';
  if (type === 'checklist') {
    const cur = Array.isArray(value) ? value : [];
    return (
      <div className="field"><span className="field-label">{f.label.replace(/:$/, '')}</span>
        <div className="checks">{(f.options || []).map((o) => <Check key={o} checked={cur.includes(o)} onChange={(v) => onChange(v ? [...cur, o] : cur.filter((x) => x !== o))}>{o}</Check>)}</div>
      </div>
    );
  }
  return (
    <Field label={f.label.replace(/:$/, '')}>
      {type === 'multiline' ? <AutoGrow rows={1} value={value || ''} onChange={(e) => onChange(e.target.value)} data-field={f.key} />
        : <input type={type === 'date' ? 'date' : type === 'time' ? 'time' : 'text'} value={value || ''} onChange={(e) => onChange(e.target.value)} data-field={f.key} placeholder={f.default || ''} />}
    </Field>
  );
}

function move(arr, i, d) {
  const a = [...arr];
  const j = i + d;
  if (j < 0 || j >= a.length) return a;
  [a[i], a[j]] = [a[j], a[i]];
  return a;
}

function LineItems({ items, onChange }) {
  const set = (i, k, v) => onChange(items.map((it, j) => (j === i ? { ...it, [k]: v } : it)));
  const total = KBContract.computeTotals({ lineItems: items, retainerPct: 40 });
  return (
    <div className="line-items">
      <div className="li-head"><span>Description</span><span>Amount</span><span>Price</span><span /></div>
      {items.map((it, i) => (
        <div key={i} className="li-row">
          <AutoGrow rows={1} value={it.desc || ''} onChange={(e) => set(i, 'desc', e.target.value)} aria-label="Description" />
          <input value={it.amount || ''} onChange={(e) => set(i, 'amount', e.target.value)} aria-label="Amount" />
          <input value={it.price || ''} onChange={(e) => set(i, 'price', e.target.value)} aria-label="Price" />
          <div className="row-actions">
            <button className="icon" disabled={i === 0} onClick={() => onChange(move(items, i, -1))} aria-label="Move up">↑</button>
            <button className="icon" disabled={i === items.length - 1} onClick={() => onChange(move(items, i, 1))} aria-label="Move down">↓</button>
            <button className="icon danger" onClick={() => onChange(items.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
          </div>
        </div>
      ))}
      <div className="row"><Button small onClick={() => onChange([...items, { desc: '', amount: '', price: '' }])}>+ Add line</Button>
        <span className="muted">Total: {total.known ? KBContract.fmtMoney(total.total) : '$______ (a price is blank)'}</span></div>
    </div>
  );
}

function ClauseEditor({ clauses, onChange }) {
  const set = (i, k, v) => onChange(clauses.map((c, j) => (j === i ? { ...c, [k]: v } : c)));
  return (
    <div className="clauses">
      {clauses.map((c, i) => (
        <div key={i} className="clause">
          <div className="clause-head">
            <span className="muted">{i + 1}.</span>
            <input value={c.title} onChange={(e) => set(i, 'title', e.target.value)} aria-label="Clause title" />
            <div className="row-actions">
              <button className="icon" disabled={i === 0} onClick={() => onChange(move(clauses, i, -1))} aria-label="Move up">↑</button>
              <button className="icon" disabled={i === clauses.length - 1} onClick={() => onChange(move(clauses, i, 1))} aria-label="Move down">↓</button>
              <button className="icon danger" onClick={() => onChange(clauses.filter((_, j) => j !== i))} aria-label="Remove">✕</button>
            </div>
          </div>
          <AutoGrow rows={2} value={c.text} onChange={(e) => set(i, 'text', e.target.value)} aria-label="Clause text" />
        </div>
      ))}
      <Button small onClick={() => onChange([...clauses, { title: 'NEW SECTION', text: '' }])}>+ Add section</Button>
    </div>
  );
}

// ---------------------------------------------------------------- template editor
function slugKey(label, taken) {
  let base = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'field';
  let k = base, n = 2;
  while (taken.has(k)) k = `${base}_${n++}`;
  return k;
}

export function TemplateEditor() {
  const store = useStore(['templates', 'settings']);
  const { ask, toast } = useUi();
  const templates = listTemplates(store);
  const [selId, setSelId] = useState(templates[0] && templates[0].id);
  const [draft, setDraft] = useState(null);
  const [dirty, setDirty] = useState(false);
  const business = getBusiness(store);
  const prefs = getPrefs(store);

  useEffect(() => {
    const t = templateFor(store, selId);
    setDraft(t ? clone(t) : null);
    setDirty(false);
  }, [selId]); // eslint-disable-line
  const previewData = useMemo(() => (draft ? { ...blankContractData(draft, prefs), template: draft } : null), [draft]); // eslint-disable-line
  if (!draft) return <Empty>No templates.</Empty>;
  const builtin = !!(store.get('templates', draft.id) || {}).builtin;
  const edit = (fn) => { setDraft((d) => { const n = clone(d); fn(n); return n; }); setDirty(true); };
  const flat = (draft.eventRows || []).flat();
  const setFlat = (n, list) => { const rows = []; for (let i = 0; i < list.length; i += 2) rows.push([list[i] || null, list[i + 1] || null]); n.eventRows = rows; };

  const switchTo = async (id) => {
    if (dirty && !(await ask('Discard unsaved template changes?', { danger: true, ok: 'Discard' }))) return;
    setSelId(id);
  };
  const save = () => {
    if (!draft.name.trim()) return toast('Give the template a name.', { error: true });
    const cur = store.get('templates', draft.id);
    const body = clone(draft);
    delete body.builtin;
    store.save('templates', { ...cur, id: draft.id, name: draft.name, body });
    setDirty(false);
    toast('Template saved. Existing contracts keep their wording until you choose “Use latest template”.');
  };
  const duplicate = () => {
    const taken = new Set(templates.map((t) => t.id));
    const id = slugKey(draft.name + ' copy', taken);
    const body = { ...clone(draft), id, name: draft.name + ' (copy)' };
    store.save('templates', { id, name: body.name, body, builtin: 0, sort: templates.length + 1 });
    setSelId(id);
  };
  const reset = async () => {
    const orig = BUILTIN_TEMPLATES.find((t) => t.id === draft.id);
    if (!orig || !(await ask('Reset this template to the original wording?', { danger: true, ok: 'Reset' }))) return;
    store.patch('templates', draft.id, { body: orig, name: orig.name });
    setDraft(clone({ ...orig }));
    setDirty(false);
  };
  const remove = async () => {
    if (!(await ask(`Delete the “${draft.name}” template? Contracts made from it keep their copy.`, { danger: true, ok: 'Delete' }))) return;
    store.remove('templates', draft.id);
    setSelId(templates.find((t) => t.id !== draft.id).id);
  };

  return (
    <div className="editor in-page">
      <section className="editor-form">
        <div className="row wrap">
          <Select value={selId} onChange={(v) => v && switchTo(v)} options={templates.map((t) => [t.id, t.name + (t.builtin ? '' : ' (custom)')])} aria-label="Template" />
          <Button kind="primary" disabled={!dirty} onClick={save}>Save template</Button>
          <Button onClick={duplicate}>Duplicate</Button>
          {builtin ? <Button kind="ghost" onClick={reset}>Reset to original</Button> : <Button kind="ghost-danger" onClick={remove}>Delete</Button>}
        </div>
        <Section title="Basics">
          <div className="grid3">
            <Field label="Name (menu)"><input value={draft.name} onChange={(e) => edit((n) => { n.name = e.target.value; })} /></Field>
            <Field label="Contract title"><input value={draft.title} onChange={(e) => edit((n) => { n.title = e.target.value; })} /></Field>
            <Field label="File name tag" hint="KBSP_CONTRACT_CLIENT_<TAG>.pdf"><input value={draft.fileTag} onChange={(e) => edit((n) => { n.fileTag = e.target.value; })} /></Field>
          </div>
        </Section>
        <Section title="Event details table">
          <p className="hint">Fields fill the table two per row: left, right, left, right…</p>
          <div className="tpl-fields">
            <div className="tf-head"><span>Label (as printed)</span><span>Type</span><span>Default / options</span><span /></div>
            {flat.map((f, i) => f && (
              <div key={f.key + i} className="tf-row">
                <input value={f.label} title={'key: ' + f.key} onChange={(e) => edit((n) => { const l = (n.eventRows || []).flat(); l[i].label = e.target.value; setFlat(n, l); })} />
                <select value={f.type || 'text'} disabled={f.key === 'client_name'} onChange={(e) => edit((n) => { const l = (n.eventRows || []).flat(); l[i].type = e.target.value; if (e.target.value === 'checklist' && !l[i].options) l[i].options = []; setFlat(n, l); })}>
                  {FIELD_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
                {f.type === 'checklist'
                  ? <input value={(f.options || []).join('; ')} placeholder="Option A; Option B" onChange={(e) => edit((n) => { const l = (n.eventRows || []).flat(); l[i].options = e.target.value.split(';').map((s) => s.trim()).filter(Boolean); setFlat(n, l); })} />
                  : <input value={f.default || ''} placeholder="(blank)" onChange={(e) => edit((n) => { const l = (n.eventRows || []).flat(); l[i].default = e.target.value; setFlat(n, l); })} />}
                <div className="row-actions">
                  <button className="icon" disabled={i === 0 || f.key === 'client_name'} onClick={() => edit((n) => setFlat(n, move((n.eventRows || []).flat(), i, -1)))}>↑</button>
                  <button className="icon" disabled={i === flat.length - 1 || f.key === 'client_name'} onClick={() => edit((n) => setFlat(n, move((n.eventRows || []).flat(), i, 1)))}>↓</button>
                  <button className="icon danger" disabled={f.key === 'client_name'} onClick={() => edit((n) => setFlat(n, (n.eventRows || []).flat().filter((_, j) => j !== i)))}>✕</button>
                </div>
              </div>
            ))}
            <Button small onClick={async () => {
              const label = await ask('Label for the new field, as printed (e.g. “Venue:”)', { title: 'Add field', input: '' });
              if (!label) return;
              edit((n) => { const l = (n.eventRows || []).flat().filter(Boolean); l.push({ key: slugKey(label.replace(/:$/, ''), new Set(l.map((x) => x.key))), label: /:$/.test(label) ? label : label + ':' }); setFlat(n, l); });
            }}>+ Add field</Button>
          </div>
        </Section>
        <Section title="Default package lines"><LineItems items={draft.lineItems || []} onChange={(items) => edit((n) => { n.lineItems = items; })} /></Section>
        <Section title="Fill-ins used in the terms">
          <p className="hint">Short values you change per client, used in clause text as {'{key}'}.</p>
          {(draft.vars || []).map((v, i) => (
            <div key={v.key} className="tv-row">
              <code>{'{' + v.key + '}'}</code>
              <input value={v.label} onChange={(e) => edit((n) => { n.vars[i].label = e.target.value; })} />
              <input value={v.default || ''} placeholder="default" onChange={(e) => edit((n) => { n.vars[i].default = e.target.value; })} />
              <button className="icon danger" onClick={() => edit((n) => { n.vars.splice(i, 1); })}>✕</button>
            </div>
          ))}
          <Button small onClick={async () => {
            const label = await ask('Name of the new fill-in (e.g. “Number of outfits”)', { title: 'Add fill-in', input: '' });
            if (!label) return;
            edit((n) => { n.vars = n.vars || []; n.vars.push({ key: slugKey(label, new Set([...n.vars.map((x) => x.key), ...flat.filter(Boolean).map((x) => x.key)])), label, default: '' }); });
          }}>+ Add fill-in</Button>
        </Section>
        <Section title="Terms & conditions"><p className="hint">{CLAUSE_HELP}</p><ClauseEditor clauses={draft.clauses || []} onChange={(cl) => edit((n) => { n.clauses = cl; })} /></Section>
      </section>
      {previewData && <ContractPreview data={previewData} business={business} />}
    </div>
  );
}
