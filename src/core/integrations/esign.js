// E-signature, whichever service does it (Documenso or DocuSeal).
//
// The app sends the exact contract PDF it made, with the photographer's signature already on it,
// and places the client's Signature and Date fields on the signature lines (positions come from
// the contract layout). The service emails the client a signing link (or you text it yourself),
// and the app downloads the signed PDF into the client's folder when it's done.
//
// Each provider module only talks to its API:
//   status(ctx)                 -> { connected, baseUrl, ... }
//   saveConfig(ctx, { apiKey, baseUrl }), disconnect(ctx), test(ctx)
//   create(ctx, request)        -> { id, link, ownerLink }
//   fetch(ctx, id, { download }) -> { status, completedAt, signedPdf?, auditPdf? }
// Everything else (rendering the PDF, updating the job, saving files) happens here.
import { IntegrationError, afterSend, getIntegration, setIntegration } from './context.js';
import { renderContractPdf, contractFileName } from '../contracts.js';
import { getBusiness } from '../seed.js';
import { jobFolder, writeDoc } from '../datafolder.js';
import { logActivity, syncJob } from '../automation.js';
import { nowIso, today } from '../util.js';
import { documenso } from './documenso.js';
import { docuseal } from './docuseal.js';

export const ESIGN_PROVIDERS = [documenso, docuseal];
const byId = (id) => ESIGN_PROVIDERS.find((p) => p.id === id);
const DONE = ['completed', 'declined', 'cancelled'];

export function esignProvider(store) {
  return byId(getIntegration(store, 'esign').provider) || documenso;
}
export function setEsignProvider(store, id) {
  if (!byId(id)) throw new Error('Unknown e-signature service: ' + id);
  setIntegration(store, 'esign', { provider: id });
}

export async function esignStatus(ctx, providerId) {
  const p = providerId ? byId(providerId) : esignProvider(ctx.store);
  return { provider: p.id, label: p.label, ...(await p.status(ctx)) };
}

export async function sendForSignature(ctx, contractId, { email, sendEmail = true, message } = {}) {
  const { store } = ctx;
  const p = ctx.pinned?.esign ? byId(ctx.pinned.esign.provider) : esignProvider(store);
  const c = store.get('contracts', contractId);
  const job = store.get('jobs', c.job_id);
  const client = store.get('clients', job.client_id);
  const business = getBusiness(store);
  if (sendEmail && !email) throw new IntegrationError('Add the client\'s email, or choose "I\'ll text the link myself".');
  if (!(await p.status(ctx)).connected) throw new IntegrationError(`Connect ${p.label} in Settings > Connections first.`, { reconnect: true });
  const stamp = business.signatureImage ? { signatureImage: business.signatureImage, date: today() } : null;
  const isCouple = (c.data.template?.eventRows || []).flat().some((fd) => fd && fd.key === 'partner_name');
  const { bytes, fileName, anchors } = renderContractPdf(c.data, business, { stamp, fillableNames: isCouple });
  const find = (name) => {
    const a = anchors.find((x) => x.name === name);
    if (!a) throw new IntegrationError(`This contract has no ${name.replace('_', ' ')} line to sign on.`);
    return a;
  };
  const opt = (name) => anchors.find((x) => x.name === name) || null;
  const textFields = [];
  if (isCouple) {
    const cn = opt('client_name');
    if (cn) textFields.push({ name: 'client_name', label: 'Client Name', placeholder: 'Full Name', value: (c.data.fields?.client_name || '').trim() || (client.name || '').trim(), required: true, anchor: cn });
    const pn = opt('partner_name');
    if (pn) textFields.push({ name: 'partner_name', label: "Partner's Name", placeholder: "Partner's Full Name", value: (c.data.fields?.partner_name || '').trim() || (client.partner_name || '').trim(), required: true, anchor: pn });
  }
  const signers = [];
  if (!stamp) signers.push({ role: 'Photographer', name: business.ownerName || business.businessName || 'Photographer', email: business.email || '', sendEmail: true, signature: find('photographer_signature'), date: find('photographer_date') });
  signers.push({ role: 'Client', name: client.name, email: email || client.email || '', sendEmail: !!sendEmail, signature: find('client_signature'), date: find('client_date'), textFields });

  const res = await p.create(ctx, {
    title: fileName.replace(/\.pdf$/i, ''), fileName, bytes, signers, sendEmail: !!sendEmail, message,
    subject: `Your contract with ${business.businessName || business.ownerName || 'your photographer'}: please sign`,
    replyTo: business.email || undefined, contractId,
  });
  // The service has it now: an error from here on must not read as "not sent".
  try {
    // keep a copy of exactly what was sent; the signed copy is named after it
    // (on the server there is no data folder: the hook keeps the bytes and computers fetch them)
    // (keepSentCopy returns true once the copy is kept; otherwise the contract isn't flagged)
    let sentPath = null, kept = false;
    if (ctx.keepSentCopy) kept = (await ctx.keepSentCopy(contractId, fileName, bytes)) === true;
    else sentPath = await writeDoc(ctx.host, jobFolder(client, job), fileName, bytes);
    store.batch(() => {
      store.patch('contracts', c.id, {
        ...(!ctx.keepSentCopy ? { pdf_path: sentPath } : kept ? { pdf_path: null, sent_copy_on_server: 1 } : {}),
        esign_provider: p.id, esign_id: String(res.id), esign_status: 'sent', esign_link: res.link || null, esign_checked_at: nowIso(),
        status: c.status === 'draft' ? 'sent' : c.status, sent_at: c.sent_at || nowIso(),
      });
      logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Sent for e-signature with ${p.label}${sendEmail ? ' to ' + email : ' (link to text)'}` });
      syncJob(store, job.id);
    });
  } catch (e) { throw afterSend(e); }
  return { id: res.id, link: res.link, ownerLink: res.ownerLink, provider: p.id };
}

// Ask the service how it's going; when signed, save the signed PDF (and audit log) in the job folder.
export async function checkSignature(ctx, contractId) {
  const { store, host } = ctx;
  const c = store.get('contracts', contractId);
  if (!c || !c.esign_id) return null;
  const p = byId(c.esign_provider) || docuseal; // contracts sent before there was a choice used DocuSeal
  const r = await p.fetch(ctx, c.esign_id, { download: !c.signed_pdf_path });
  const patch = { esign_status: r.status, esign_checked_at: nowIso() };
  if (r.status !== 'completed' || c.signed_pdf_path) {
    store.patch('contracts', c.id, patch);
    return r.status;
  }
  const job = store.get('jobs', c.job_id);
  const client = store.get('clients', job.client_id);
  const dir = jobFolder(client, job);
  if (r.signedPdf) {
    // no sent copy here yet (the server sent it and it hasn't been fetched): the name it will get
    const sentName = c.pdf_path ? c.pdf_path.split('/').pop() : sentCopyName(store, c);
    const name = `${sentName.replace(/\.pdf$/i, '')}_SIGNED.pdf`;
    patch.signed_pdf_path = await writeDoc(host, dir, name, r.signedPdf);
  }
  if (r.auditPdf) await writeDoc(host, dir, 'Signature audit log.pdf', r.auditPdf);
  Object.assign(patch, { status: 'signed', signed_at: r.completedAt || nowIso() });
  store.batch(() => {
    store.patch('contracts', c.id, patch);
    logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Client signed the contract (${p.label})` });
    syncJob(store, job.id);
  });
  return r.status;
}

// The name sendForSignature gives the sent copy.
function sentCopyName(store, c) {
  try { return contractFileName(c.data, getBusiness(store)); } catch { return 'CONTRACT.pdf'; }
}

// Called every sync: check each contract that is out for signature.
export async function checkAllPending(ctx) {
  const pending = ctx.store.list('contracts')
    .filter((c) => c.esign_id && byId(c.esign_provider || 'docuseal') && !DONE.includes(c.esign_status) && c.status !== 'void');
  const out = [];
  for (const c of pending) {
    const p = byId(c.esign_provider) || docuseal;
    if (!(await p.status(ctx)).connected) continue; // not connected on this computer
    out.push(await checkSignature(ctx, c.id));
  }
  return out;
}
