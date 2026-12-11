// Payment receipts as PDFs, in the same letterhead style as the contracts.
import { jsPDF } from 'jspdf';
import { KB_FONTS } from '../contract/fonts.js';
import { getBusiness } from './seed.js';
import { jobFolder, writeDoc } from './datafolder.js';
import { jobMoney, clientOf, logActivity } from './automation.js';
import { money, fmtDay, localDate } from './util.js';
import { typeLabel, PAYMENT_KINDS } from './schema.js';

const PLUM = [102, 58, 84], NAVY = [31, 56, 100], LINK = [17, 85, 204], FILL = [226, 230, 235];
const F = { regular: 'JetBrainsMono-Regular', bold: 'JetBrainsMono-Bold', italic: 'JetBrainsMono-Italic' };
const ML = 64.8, MR = 547.2;

export function receiptNumber(payment) {
  return 'R-' + (localDate(payment.received_at) || '').replace(/-/g, '') + '-' + payment.id.replace(/[^a-z0-9]/gi, '').slice(-4).toUpperCase();
}

export function renderReceiptPdf({ business, client, job, payment, summary }) {
  const doc = new jsPDF({ unit: 'pt', format: 'letter', compress: true });
  for (const k of Object.keys(F)) { doc.addFileToVFS(F[k] + '.ttf', KB_FONTS[k]); doc.addFont(F[k] + '.ttf', F[k], 'normal'); }
  let y = 57.6;
  const text = (s, { size = 9.5, font = 'regular', color = [0, 0, 0], x = ML, align } = {}) => {
    doc.setFont(F[font], 'normal'); doc.setFontSize(size); doc.setTextColor(...color);
    const tx = align === 'center' ? (612 - s.length * 0.6 * size) / 2 : align === 'right' ? x - s.length * 0.6 * size : x;
    doc.text(s, tx, y + size * 1.02);
  };
  const line = (size) => { y += size * 1.32 * 1.15; };

  text(business.businessName || '', { size: 16, font: 'bold', color: PLUM }); line(16); y += 4;
  for (const l of [business.addressLine, business.email].filter(Boolean)) { text(l); line(9.5); }
  if (business.website) { text(business.website, { color: LINK }); line(9.5); }
  y += 8;
  text('PAYMENT RECEIPT', { size: 13, font: 'bold', color: PLUM, align: 'center' }); line(13); y += 10;

  const kind = (PAYMENT_KINDS.find((k) => k.id === payment.kind) || { label: payment.kind }).label;
  const rows = [
    ['Receipt #', receiptNumber(payment)],
    ['Date received', fmtDay(localDate(payment.received_at), { year: true })],
    ['Received from', client.name || ''],
    ['For', `${job.title || typeLabel(job.type)} photography${job.shoot_date ? ' · ' + fmtDay(job.shoot_date, { year: true }) : ''}`],
    ['Payment', kind],
    ['Method', payment.method || ''],
    ['Amount', money(payment.amount, { cents: true })],
  ];
  text('DETAILS', { size: 11, font: 'bold', color: NAVY }); line(11); y += 3;
  const colX = 200, rowH = 18;
  for (const [i, [k, v]] of rows.entries()) {
    if (i === rows.length - 1) { doc.setFillColor(...FILL); doc.rect(ML, y, MR - ML, rowH, 'F'); }
    doc.setDrawColor(0); doc.setLineWidth(0.5);
    doc.rect(ML, y, MR - ML, rowH, 'S'); doc.line(colX, y, colX, y + rowH);
    const save = y; y += 4;
    text(k, { font: 'bold', x: ML + 5.5 }); text(String(v), { x: colX + 5.5, font: i === rows.length - 1 ? 'bold' : 'regular' });
    y = save + rowH;
  }
  y += 16;
  if (summary && summary.total != null) {
    text('ACCOUNT SUMMARY', { size: 11, font: 'bold', color: NAVY }); line(11); y += 3;
    for (const [k, v] of [['Contract total', money(summary.total, { cents: true })], ['Paid to date', money(summary.paid, { cents: true })], ['Balance remaining', money(summary.outstanding, { cents: true })]]) {
      text(k, { x: ML + 5.5 }); text(v, { x: MR - 5.5, align: 'right' }); line(9.5);
    }
    y += 10;
  }
  if (payment.note && payment.note !== 'From contract') { text(payment.note, { font: 'italic', size: 9 }); line(9); y += 6; }
  text(`Thank you! - ${business.ownerName || ''}`, { font: 'italic' });
  doc.setProperties({ title: `Receipt ${receiptNumber(payment)}`, author: business.ownerName || '', creator: 'KBSP Studio' });
  return new Uint8Array(doc.output('arraybuffer'));
}

export function receiptFileName(business, client, payment) {
  const clean = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${clean(business.filePrefix) || 'KBSP'}_RECEIPT_${clean(client.name) || 'CLIENT'}_${localDate(payment.received_at)}_${clean(payment.kind)}.pdf`;
}

export async function saveReceipt(host, store, paymentId) {
  const payment = store.get('payments', paymentId);
  if (!payment || !payment.received_at) throw new Error('Record the payment as received first.');
  const job = store.get('jobs', payment.job_id);
  const client = clientOf(store, job);
  const business = getBusiness(store);
  const bytes = renderReceiptPdf({ business, client, job, payment, summary: jobMoney(store, job) });
  const rel = await writeDoc(host, jobFolder(client, job), receiptFileName(business, client, payment), bytes);
  store.batch(() => {
    store.patch('payments', payment.id, { receipt_path: rel });
    logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Receipt saved for ${money(payment.amount)} ${payment.kind}` });
  });
  return rel;
}
