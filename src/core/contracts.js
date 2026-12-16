// Contracts inside the app: PDF rendering + re-exports of non-PDF contract helpers.
import { jsPDF } from 'jspdf';
import { KBContract } from '../contract/contract-layout.js';
import { KB_FONTS } from '../contract/fonts.js';
import { getBusiness } from './seed.js';
import { jobFolder, writeDoc } from './datafolder.js';
import { logActivity, syncJob, clientOf } from './automation.js';
import { nowIso, today } from './util.js';
import { contractPages, contractFileName } from './contracts-data.js';

export {
  CONTRACT_STATUSES, allFields, templateFor, listTemplates, blankContractData,
  contractDataFromJob, createContract, contractPages, contractFileName,
  setContractStatus, attachSignedCopy, activeContract,
} from './contracts-data.js';

const shortDate = (iso) => {
  const [y, m, d] = (iso || today()).split('-').map(Number);
  return `${m}/${d}/${y}`;
};

// stamp: { signatureImage: dataURL, date: 'YYYY-MM-DD' } puts the photographer's signature on the PDF.
export function renderContractPdf(data, business, { stamp } = {}) {
  const pages = contractPages(data, business);
  const name = contractFileName(data, business);
  const doc = KBContract.renderPDF(pages, jsPDF, KB_FONTS, {
    title: name.replace(/\.pdf$/, ''), author: business.ownerName || '', subject: data.template.title || '', creator: 'KBSP Studio',
  });
  const anchors = KBContract.anchors(pages);
  if (stamp && stamp.signatureImage) {
    const sig = anchors.find((a) => a.name === 'photographer_signature');
    const dt = anchors.find((a) => a.name === 'photographer_date');
    if (sig) {
      doc.setPage(sig.page);
      const props = doc.getImageProperties(stamp.signatureImage);
      const scale = Math.min(sig.w / props.width, sig.h / props.height);
      doc.addImage(stamp.signatureImage, 'PNG', sig.x + 4, sig.y + (sig.h - props.height * scale) - 1, props.width * scale, props.height * scale);
    }
    if (dt) {
      doc.setPage(dt.page);
      doc.setFont('JetBrainsMono-Regular', 'normal');
      doc.setFontSize(9.5);
      doc.setTextColor(0, 0, 0);
      doc.text(shortDate(stamp.date), dt.x + 2, dt.y + dt.h - 3);
    }
  }
  return { bytes: new Uint8Array(doc.output('arraybuffer')), fileName: name, pages, anchors };
}

// Write the contract PDF into the job's folder. Marks a draft as sent when asked.
export async function saveContractPdf(host, store, contractId, { markSent = false, stampSignature = true } = {}) {
  const c = store.get('contracts', contractId);
  const job = store.get('jobs', c.job_id);
  const client = clientOf(store, job);
  const business = getBusiness(store);
  const stamp = stampSignature && business.signatureImage ? { signatureImage: business.signatureImage, date: today() } : null;
  const { bytes, fileName } = renderContractPdf(c.data, business, { stamp });
  const rel = await writeDoc(host, jobFolder(client, job), fileName, bytes);
  store.batch(() => {
    const patch = { pdf_path: rel };
    if (markSent && c.status === 'draft') Object.assign(patch, { status: 'sent', sent_at: nowIso() });
    store.patch('contracts', c.id, patch);
    if (patch.status === 'sent') logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Contract sent (${fileName})` });
    syncJob(store, job.id);
  });
  return { rel, bytes, fileName };
}
