// DocuSeal (docuseal.com cloud, EU cloud, or a self-hosted copy with a Pro license).
// Sends the contract as a one-off PDF with POST /submissions/pdf, which is part of DocuSeal's
// Pro API: the free open-source edition only sends from templates made in its web UI.
// The shared flow is in esign.js.
import { IntegrationError, afterSend, apiError, sendingCall, getIntegration, setIntegration } from './context.js';
import { bytesToB64 } from '../util.js';
import { KBContract } from '../../contract/contract-layout.js';

const KEY = 'docuseal_api_key';
export const DOCUSEAL_SERVERS = [
  { id: 'https://api.docuseal.com', label: 'docuseal.com (US)' },
  { id: 'https://api.docuseal.eu', label: 'docuseal.eu (EU)' },
];
const baseUrl = (ctx) => ((ctx.pinned?.esign?.provider === 'docuseal' && ctx.pinned.esign.baseUrl) || getIntegration(ctx.store, 'docuseal').baseUrl || DOCUSEAL_SERVERS[0].id).replace(/\/+$/, '');

async function call(ctx, method, path, json) {
  const key = await ctx.host.secretGet(KEY);
  if (!key) throw new IntegrationError('Add your DocuSeal API key in Settings > Connections.', { reconnect: true });
  const r = await ctx.host.http({ method, url: baseUrl(ctx) + path, json, headers: { 'X-Auth-Token': key } });
  if (!r.ok) throw apiError('DocuSeal', r);
  return r.json();
}

// Relative (0..1) area from a layout anchor in points.
const area = (a) => ({ page: a.page, x: a.x / KBContract.PAGE_W, y: a.y / KBContract.PAGE_H, w: a.w / KBContract.PAGE_W, h: a.h / KBContract.PAGE_H });

export const docuseal = {
  id: 'docuseal',
  label: 'DocuSeal',
  secretKey: KEY,
  servers: DOCUSEAL_SERVERS,

  async status(ctx) {
    const cfg = getIntegration(ctx.store, 'docuseal');
    return { connected: !!(await ctx.host.secretGet(KEY)), baseUrl: baseUrl(ctx), lastError: cfg.lastError };
  },
  async saveConfig(ctx, { apiKey, baseUrl: url }) {
    if (apiKey) await ctx.host.secretSet(KEY, apiKey.trim());
    if (url) setIntegration(ctx.store, 'docuseal', { baseUrl: url.trim().replace(/\/+$/, '') });
  },
  disconnect: (ctx) => ctx.host.secretDelete(KEY),
  async test(ctx) {
    await call(ctx, 'GET', '/submissions?limit=1');
    return true;
  },

  async create(ctx, { title, bytes, signers, sendEmail, message, replyTo, contractId }) {
    const fields = signers.flatMap((s) => [
      { name: `${s.role} Signature`, type: 'signature', role: s.role, required: true, areas: [area(s.signature)] },
      { name: s.role === 'Client' ? 'Date' : `${s.role} Date`, type: 'date', role: s.role, required: true, areas: [area(s.date)] },
      ...(s.textFields || []).map((tf) => ({
        name: tf.label,
        type: 'text',
        role: s.role,
        required: !!tf.required,
        ...(tf.value ? { default_value: tf.value } : {}),
        areas: [area(tf.anchor)],
      })),
    ]);
    const body = {
      name: title,
      send_email: sendEmail,
      order: 'preserved',
      reply_to: replyTo,
      documents: [{ name: title, file: bytesToB64(bytes), fields }],
      submitters: signers.map((s) => ({
        role: s.role, name: s.name, email: s.email || undefined, send_email: s.sendEmail,
        external_id: s.role === 'Client' ? contractId : undefined,
      })),
    };
    if (message) body.message = message;
    const res = await sendingCall(call(ctx, 'POST', '/submissions/pdf', body));
    // it went out: an answer that can't be read is never "not sent"
    try {
      const subs = res.submitters || [];
      const linkOf = (s) => s && (s.embed_src || (s.slug ? `${baseUrl(ctx).replace('://api.', '://').replace(/\/api$/, '')}/s/${s.slug}` : null));
      return {
        id: res.id,
        link: linkOf(subs.find((s) => s.role === 'Client') || subs[0]),
        ownerLink: linkOf(subs.find((s) => s.role === 'Photographer')),
      };
    } catch (e) { throw afterSend(e); }
  },

  async fetch(ctx, id, { download }) {
    const sub = await call(ctx, 'GET', `/submissions/${encodeURIComponent(id)}`);
    const client = (sub.submitters || []).find((s) => s.role === 'Client') || {};
    const status = sub.status === 'completed' ? 'completed' : client.declined_at ? 'declined' : client.opened_at ? 'opened' : 'sent';
    const out = { status, completedAt: sub.completed_at || null };
    if (status !== 'completed' || !download) return out;
    const docs = sub.documents && sub.documents.length ? sub.documents : (await call(ctx, 'GET', `/submissions/${encodeURIComponent(id)}/documents`)).documents || [];
    if (docs[0] && docs[0].url) {
      const r = await ctx.host.http({ url: docs[0].url, binary: true });
      if (!r.ok) throw new IntegrationError('Could not download the signed PDF from DocuSeal.');
      out.signedPdf = r.bytes;
    }
    if (sub.audit_log_url) {
      const r = await ctx.host.http({ url: sub.audit_log_url, binary: true }).catch(() => null);
      if (r && r.ok) out.auditPdf = r.bytes;
    }
    return out;
  },
};
