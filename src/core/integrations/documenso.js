// Documenso (open source; self-hosted Community Edition or app.documenso.com).
// API v2, as in the Documenso source (packages/trpc/server/envelope-router):
//   POST /envelope/create      multipart: payload (JSON) + files (the PDF); fields are placed in
//                              percent of the page (0-100) from the top-left, pages counted from 1
//   POST /envelope/distribute  sends it (email, or no email: we hand out the signing link)
//   GET  /envelope/{id}        status DRAFT|PENDING|COMPLETED|REJECTED|CANCELLED + recipients
//   GET  /envelope/item/{itemId}/download?version=signed   the signed PDF
//   GET  /envelope/{id}/audit-log/download                 the audit log PDF
// The API token goes in the Authorization header as is (no "Bearer"). The shared flow is in esign.js.
import { IntegrationError, afterSend, apiError, sendingCall, getIntegration, setIntegration } from './context.js';
import { KBContract } from '../../contract/contract-layout.js';

const KEY = 'documenso_api_token';
export const DOCUMENSO_CLOUD = 'https://app.documenso.com';

// Accepts "https://sign.example.com", ".../api/v2", ".../api/v1/" and returns the site address.
export function documensoSite(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/api(\/v\d+)?$/i, '').replace(/\/+$/, '');
}
// The server's worker pins the address it was handed with the key; otherwise the synced setting.
const site = (ctx) => documensoSite(ctx.pinned?.esign?.provider === 'documenso' && ctx.pinned.esign.baseUrl ? ctx.pinned.esign.baseUrl : getIntegration(ctx.store, 'documenso').baseUrl);

async function call(ctx, method, path, { json, multipart, binary } = {}) {
  const token = await ctx.host.secretGet(KEY);
  if (!token) throw new IntegrationError('Add your Documenso API token in Settings > Connections.', { reconnect: true });
  const base = site(ctx);
  if (!/^https?:\/\/[^/]+/i.test(base)) throw new IntegrationError('Add your Documenso server address in Settings > Connections.', { reconnect: true });
  let r;
  try {
    r = await ctx.host.http({ method, url: `${base}/api/v2${path}`, json, multipart, binary, headers: { Authorization: token }, timeoutMs: 60_000 });
  } catch (e) {
    const err = new IntegrationError(`Documenso: can't reach ${base}. Is the server running, and is the address right? (${e.message || e})`);
    if (e && e.noResponse) err.noResponse = true; // the server's worker must not call it "not sent"
    throw err;
  }
  if (r.status === 401) throw new IntegrationError('Documenso: the API token was not accepted. Make a new one in Documenso (Settings > API tokens).', { status: 401, reconnect: true });
  if (!r.ok) throw apiError('Documenso', r);
  return binary ? r : r.json();
}

const pct = (v, of) => Math.min(100, Math.max(0, Math.round((v / of) * 100 * 1000) / 1000));
const field = (type, a, fieldMeta) => ({
  identifier: 0, type, page: a.page, ...(fieldMeta ? { fieldMeta } : {}),
  positionX: pct(a.x, KBContract.PAGE_W), positionY: pct(a.y, KBContract.PAGE_H),
  width: pct(a.w, KBContract.PAGE_W), height: pct(a.h, KBContract.PAGE_H),
});
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } };
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

// The client is the last signer (the photographer, when they sign online, goes first).
function clientRecipient(recipients) {
  const signers = (recipients || []).filter((r) => r.role === 'SIGNER');
  return [...signers].sort((a, b) => (a.signingOrder ?? 0) - (b.signingOrder ?? 0) || (a.id ?? 0) - (b.id ?? 0)).pop() || {};
}

export const documenso = {
  id: 'documenso',
  label: 'Documenso',
  secretKey: KEY,
  cloud: DOCUMENSO_CLOUD,

  async status(ctx) {
    const cfg = getIntegration(ctx.store, 'documenso');
    return { connected: !!(await ctx.host.secretGet(KEY)) && !!site(ctx), baseUrl: site(ctx), lastError: cfg.lastError };
  },
  async saveConfig(ctx, { apiKey, baseUrl }) {
    if (baseUrl != null) {
      const s = documensoSite(baseUrl);
      if (!/^https?:\/\/[^/\s]+/i.test(s)) throw new IntegrationError('Enter the address of your Documenso server, like https://sign.example.com');
      setIntegration(ctx.store, 'documenso', { baseUrl: s });
    }
    if (apiKey) await ctx.host.secretSet(KEY, apiKey.trim());
  },
  disconnect: (ctx) => ctx.host.secretDelete(KEY),
  async test(ctx) {
    await call(ctx, 'GET', '/envelope?page=1&perPage=1');
    return true;
  },

  async create(ctx, { title, subject, fileName, bytes, signers, sendEmail, message, replyTo, contractId }) {
    const sequential = signers.length > 1;
    const meta = {
      distributionMethod: sendEmail ? 'EMAIL' : 'NONE',
      signingOrder: sequential ? 'SEQUENTIAL' : 'PARALLEL',
      dateFormat: 'MM/dd/yyyy',
      timezone: timeZone(),
      subject: (subject || `Please sign: ${title}`).slice(0, 254),
      ...(message ? { message: message.slice(0, 5000) } : {}),
      ...(replyTo ? { emailReplyTo: replyTo } : {}),
    };
    const payload = {
      type: 'DOCUMENT',
      title: title.slice(0, 255),
      externalId: contractId,
      meta,
      recipients: signers.map((s, i) => ({
        email: (s.email || '').trim().toLowerCase(),
        name: s.name,
        role: 'SIGNER',
        signingOrder: i + 1,
        // the date and optional fillable name fields in the contract's own text size (9pt)
        fields: [
          field('SIGNATURE', s.signature),
          field('DATE', s.date, { type: 'date', fontSize: 9, textAlign: 'left' }),
          ...(s.textFields || []).map((tf) => field('TEXT', tf.anchor, {
            type: 'text',
            label: tf.label,
            placeholder: tf.placeholder,
            text: tf.value || '',
            required: !!tf.required,
            readOnly: false,
            fontSize: 9,
            textAlign: 'left',
          })),
        ],
      })),
    };
    const created = await call(ctx, 'POST', '/envelope/create', {
      multipart: [
        { name: 'payload', value: JSON.stringify(payload) },
        { name: 'files', filename: fileName, contentType: 'application/pdf', bytes },
      ],
    });
    if (!created || !created.id) throw new IntegrationError('Documenso did not return the new document.');
    const sent = await sendingCall(call(ctx, 'POST', '/envelope/distribute', { json: { envelopeId: created.id, meta: { distributionMethod: meta.distributionMethod } } }));
    // it went out: an answer that can't be read is never "not sent"
    try {
      const recips = sent.recipients || [];
      const client = signers[signers.length - 1];
      const match = (s) => recips.find((r) => same(r.name, s.name) && same(r.email, s.email));
      const clientR = match(client) || clientRecipient(recips.map((r) => ({ ...r, role: r.role || 'SIGNER' })));
      const owner = sequential ? match(signers[0]) || recips.find((r) => r !== clientR) : null;
      return { id: created.id, link: clientR?.signingUrl || null, ownerLink: owner?.signingUrl || null };
    } catch (e) { throw afterSend(e); }
  },

  async fetch(ctx, id, { download }) {
    const env = await call(ctx, 'GET', `/envelope/${encodeURIComponent(id)}`);
    const client = clientRecipient(env.recipients);
    const status = env.status === 'COMPLETED' ? 'completed'
      : env.status === 'REJECTED' || (env.recipients || []).some((r) => r.signingStatus === 'REJECTED') ? 'declined'
      : env.status === 'CANCELLED' ? 'cancelled'
      : client.readStatus === 'OPENED' ? 'opened' : 'sent';
    const out = { status, completedAt: env.completedAt || null };
    if (status !== 'completed' || !download) return out;
    const item = (env.envelopeItems || [])[0];
    if (!item) throw new IntegrationError('Documenso says the contract is signed but returned no file.');
    const r = await call(ctx, 'GET', `/envelope/item/${encodeURIComponent(item.id)}/download?version=signed`, { binary: true });
    out.signedPdf = r.bytes;
    const log = await call(ctx, 'GET', `/envelope/${encodeURIComponent(id)}/audit-log/download`, { binary: true }).catch(() => null);
    if (log && log.bytes && log.bytes.length) out.auditPdf = log.bytes;
    return out;
  },
};
