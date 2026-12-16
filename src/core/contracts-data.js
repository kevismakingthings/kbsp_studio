// Contract data helpers (no jsPDF or embedded fonts): safe to import on mobile startup.
import { KBContract } from '../contract/contract-layout.js';
import { getBusiness, getPrefs } from './seed.js';
import { jobFolder } from './datafolder.js';
import { activeContract, logActivity, syncJob, clientOf } from './automation.js';
import { nowIso } from './util.js';

export const CONTRACT_STATUSES = [
  ['draft', 'Draft'], ['sent', 'Sent'], ['signed', 'Signed'], ['void', 'Void'],
];

const clone = (o) => JSON.parse(JSON.stringify(o));
export const allFields = (tpl) => (tpl.eventRows || []).flat().filter(Boolean);

export function templateFor(store, id) {
  const row = store.get('templates', id);
  return row ? { ...row.body, id: row.id, name: row.name } : null;
}

export function listTemplates(store) {
  return store.list('templates', { order: 'sort' }).map((t) => ({ ...t.body, id: t.id, name: t.name, builtin: !!t.builtin }));
}

// A blank contract (same shape as the standalone editor's contracts).
export function blankContractData(tpl, prefs) {
  const fields = {};
  for (const f of allFields(tpl)) fields[f.key] = f.type === 'checklist' ? [] : f.default || '';
  const vars = {};
  for (const v of tpl.vars || []) vars[v.key] = v.default || '';
  const t = clone(tpl);
  delete t.builtin;
  return {
    templateId: tpl.id,
    template: t, // snapshot: later template edits never change a sent contract's wording
    fields, vars,
    lineItems: clone(tpl.lineItems || []),
    retainerPct: Number(prefs && prefs.retainerPct) || 40,
    retainerDue: 'At signing',
    balanceDue: 'Day of shoot',
    showQuoteNote: true,
    extraNote: '',
    paymentChecked: [],
    clientPrintedName: '',
    clauses: null,
    notes: '',
  };
}

// Fill a new contract from the job, the client and the package.
export function contractDataFromJob(store, job, templateId) {
  const tpl = templateFor(store, templateId || job.type) || templateFor(store, 'headshot');
  const client = clientOf(store, job) || {};
  const data = blankContractData(tpl, getPrefs(store));
  const f = data.fields;
  const set = (k, v) => { if (k in f && v) f[k] = v; };
  set('client_name', client.name);
  set('partner_name', client.partner_name);
  set('shoot_date', job.shoot_date);
  set('shoot_time', job.start_time);
  set('location', job.location_name);
  const pkg = job.package_id ? store.get('packages', job.package_id) : null;
  if (pkg && pkg.amount_text) set('coverage', pkg.amount_text);
  else if (job.coverage_minutes) set('coverage', job.coverage_minutes % 60 === 0 ? `Up to ${job.coverage_minutes / 60} hour${job.coverage_minutes === 60 ? '' : 's'}` : `${job.coverage_minutes} min`);
  if (job.second_shooter) set('second_shooter', job.second_shooter);

  const first = data.lineItems[0];
  if (first) {
    if (pkg) {
      if (pkg.description) first.desc = pkg.description;
      if (pkg.amount_text) first.amount = pkg.amount_text;
      if (pkg.price != null) first.price = String(pkg.price);
    }
    if (!String(first.price || '').trim() && job.quoted_total != null) first.price = String(job.quoted_total);
    // With a known price, drop the blank "(if applicable)" lines so the total prints (as on the
    // real KBSP contracts). They can be added back in the editor.
    if (String(first.price || '').trim()) data.lineItems = data.lineItems.filter((it, i) => i === 0 || String(it.price || '').trim());
  }
  return data;
}

export function createContract(store, job, templateId) {
  const data = contractDataFromJob(store, job, templateId);
  return store.batch(() => {
    const c = store.save('contracts', { job_id: job.id, template_id: data.templateId, data, status: 'draft' });
    logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Contract started (${data.template.name})` });
    return c;
  });
}

export function contractPages(data, business) {
  return KBContract.layout(KBContract.buildModel(data, data.template, business));
}

export function contractFileName(data, business) {
  return KBContract.fileName(data, data.template, business);
}

export function setContractStatus(store, contractId, status) {
  const c = store.get('contracts', contractId);
  const job = store.get('jobs', c.job_id);
  store.batch(() => {
    const patch = { status };
    if (status === 'sent' && !c.sent_at) patch.sent_at = nowIso();
    if (status === 'signed' && !c.signed_at) patch.signed_at = nowIso();
    store.patch('contracts', c.id, patch);
    logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Contract marked ${status}` });
    syncJob(store, job.id);
  });
}

// Attach the client's signed copy (a PDF or photo the user picked).
export async function attachSignedCopy(host, store, contractId, pickedPath) {
  const c = store.get('contracts', contractId);
  const job = store.get('jobs', c.job_id);
  const client = clientOf(store, job);
  const ext = (/\.([a-z0-9]+)$/i.exec(pickedPath) || [, 'pdf'])[1].toLowerCase();
  const base = contractFileName(c.data, getBusiness(store)).replace(/\.pdf$/, '');
  const rel = `${jobFolder(client, job)}/${base}_SIGNED.${ext}`;
  await host.importFile(pickedPath, rel);
  store.batch(() => {
    store.patch('contracts', c.id, { signed_pdf_path: rel, status: 'signed', signed_at: c.signed_at || nowIso() });
    logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: 'Signed contract attached' });
    syncJob(store, job.id);
  });
  return rel;
}

export { activeContract };
