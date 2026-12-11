// CSV export for bookkeeping, and CSV import for social stats.
import { jobMoney } from './automation.js';
import { typeLabel, stageLabel } from './schema.js';
import { localDate } from './util.js';

export function csvCell(v) {
  if (v == null) return '';
  const s = typeof v === 'number' ? String(Math.round(v * 100) / 100) : String(v);
  // keep spreadsheet apps from treating text as a formula
  const safe = /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
}

export function toCsv(header, rows) {
  return [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  text = String(text).replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const maps = (store) => ({
  jobs: Object.fromEntries(store.list('jobs').map((j) => [j.id, j])),
  clients: Object.fromEntries(store.list('clients').map((c) => [c.id, c])),
});

const inYear = (d, year) => !year || (d || '').startsWith(String(year));

// Payments received (the one to hand to a tax tool or accountant).
export function paymentsCsv(store, { year } = {}) {
  const { jobs, clients } = maps(store);
  const rows = store.list('payments', { order: 'received_at' })
    .filter((p) => p.received_at && inYear(localDate(p.received_at), year))
    .map((p) => {
      const j = jobs[p.job_id] || {};
      const c = clients[j.client_id] || {};
      const amt = p.kind === 'refund' ? -Math.abs(p.amount || 0) : p.amount || 0;
      return [localDate(p.received_at), c.name, j.title || typeLabel(j.type), typeLabel(j.type), j.shoot_date, p.kind, p.method, amt, p.note === 'From contract' ? '' : p.note, p.receipt_path];
    });
  return toCsv(['Date received', 'Client', 'Job', 'Shoot type', 'Shoot date', 'Payment', 'Method', 'Amount', 'Note', 'Receipt file'], rows);
}

export function jobsCsv(store, { year } = {}) {
  const { clients } = maps(store);
  const rows = store.list('jobs', { order: 'shoot_date' })
    .filter((j) => inYear(j.shoot_date || j.created_at, year))
    .map((j) => {
      const c = clients[j.client_id] || {};
      const m = jobMoney(store, j);
      return [c.name, typeLabel(j.type), j.title, stageLabel(j.stage), localDate(j.inquiry_date || j.created_at), j.shoot_date, c.source, m.total, m.paid, m.outstanding, localDate(j.delivered_at), j.lost_reason];
    });
  return toCsv(['Client', 'Type', 'Title', 'Stage', 'Inquiry date', 'Shoot date', 'Source', 'Total', 'Paid', 'Outstanding', 'Delivered', 'Lost reason'], rows);
}

export function clientsCsv(store) {
  const jobs = store.list('jobs');
  const byId = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const rows = store.list('clients', { order: 'name' }).map((c) => {
    const mine = jobs.filter((j) => j.client_id === c.id);
    const value = mine.reduce((s, j) => s + (jobMoney(store, j).paid || 0), 0);
    return [c.name, c.partner_name, c.email, c.phone, c.instagram, c.source, c.referred_by ? (byId[c.referred_by] || {}).name : '', mine.length, value, (c.tags || []).join('; '), localDate(c.created_at)];
  });
  return toCsv(['Name', 'Partner', 'Email', 'Phone', 'Instagram', 'Source', 'Referred by', 'Jobs', 'Paid to date', 'Tags', 'Added'], rows);
}

export function incomeByMonth(store, { year } = {}) {
  const { jobs } = maps(store);
  const months = {};
  for (const p of store.list('payments')) {
    if (!p.received_at || !inYear(localDate(p.received_at), year)) continue;
    const m = localDate(p.received_at).slice(0, 7);
    const t = (jobs[p.job_id] || {}).type || 'other';
    const amt = p.kind === 'refund' ? -Math.abs(p.amount || 0) : p.amount || 0;
    months[m] ||= { total: 0, byType: {} };
    months[m].total += amt;
    months[m].byType[t] = (months[m].byType[t] || 0) + amt;
  }
  return months;
}

export function incomeCsv(store, { year } = {}) {
  const months = incomeByMonth(store, { year });
  const types = [...new Set(Object.values(months).flatMap((m) => Object.keys(m.byType)))].sort();
  const rows = Object.keys(months).sort().map((m) => [m, months[m].total, ...types.map((t) => months[m].byType[t] || 0)]);
  return toCsv(['Month', 'Collected', ...types.map(typeLabel)], rows);
}

// ---------- social CSV import (Meta Business Suite / Instagram exports, or a hand-made sheet) ----------
const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z]/g, '');
const num = (s) => {
  const t = String(s || '').replace(/[,\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? Math.round(Number(t)) : null;
};
function toYmd(s) {
  const t = String(s || '').trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(t);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/.exec(t);
  if (m) return `${m[3].length === 2 ? '20' + m[3] : m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
  const d = new Date(t);
  return isNaN(d) ? null : d.toISOString().slice(0, 10);
}

export function importSocialCsv(store, text, platform = 'instagram') {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('The file has no data rows.');
  const head = rows[0].map(norm);
  const col = (...names) => head.findIndex((h) => names.some((n) => h === n || h.startsWith(n)));
  const isPosts = col('permalink', 'postid', 'publishtime') >= 0;
  let added = 0, updated = 0;
  store.batch(() => {
    if (isPosts) {
      const c = {
        id: col('postid', 'mediaid', 'id'), link: col('permalink', 'link'), at: col('publishtime', 'date', 'posted'), kind: col('posttype', 'type', 'mediatype'),
        cap: col('description', 'caption'), views: col('views', 'plays', 'impressions'), reach: col('reach'), likes: col('likes'), comments: col('comments'),
        shares: col('shares'), saves: col('saves'),
      };
      const existing = store.list('social_posts', { where: { platform } });
      for (const r of rows.slice(1)) {
        const ext = (c.id >= 0 && r[c.id]) || (c.link >= 0 && r[c.link]) || null;
        if (!ext) continue;
        const cur = existing.find((p) => p.external_id === ext || (p.permalink && p.permalink === r[c.link]));
        const row = {
          ...(cur || {}), platform, external_id: ext, status: 'posted', source: 'csv',
          permalink: c.link >= 0 ? r[c.link] : cur && cur.permalink, posted_at: c.at >= 0 ? toYmd(r[c.at]) : cur && cur.posted_at,
          kind: c.kind >= 0 ? String(r[c.kind]).toLowerCase() : cur && cur.kind, caption: c.cap >= 0 ? r[c.cap] : cur && cur.caption,
          views: c.views >= 0 ? num(r[c.views]) : null, reach: c.reach >= 0 ? num(r[c.reach]) : null, likes: c.likes >= 0 ? num(r[c.likes]) : null,
          comments: c.comments >= 0 ? num(r[c.comments]) : null, shares: c.shares >= 0 ? num(r[c.shares]) : null, saves: c.saves >= 0 ? num(r[c.saves]) : null,
          metrics_updated_at: new Date().toISOString(),
        };
        store.save('social_posts', row);
        cur ? updated++ : added++;
      }
    } else {
      const c = {
        date: col('date', 'day'), followers: col('followers', 'followercount'), following: col('following'), posts: col('posts', 'mediacount'),
        reach: col('reach', 'accountsreached'), views: col('views', 'impressions'), pv: col('profilevisits', 'profileviews'), web: col('websiteclicks', 'linkclicks', 'externallinktaps'),
        nf: col('newfollowers', 'follows'),
      };
      if (c.date < 0) throw new Error('Could not find a "Date" column.');
      const existing = store.list('social_snapshots', { where: { platform } });
      for (const r of rows.slice(1)) {
        const date = toYmd(r[c.date]);
        if (!date) continue;
        const cur = existing.find((s) => s.date === date);
        const pick = (k) => (c[k] >= 0 ? num(r[c[k]]) : cur ? cur[{ pv: 'profile_views', web: 'website_clicks', nf: 'new_followers' }[k] || k] : null);
        store.save('social_snapshots', {
          ...(cur || {}), platform, date, source: 'csv', followers: pick('followers'), following: pick('following'), posts: pick('posts'),
          reach: pick('reach'), views: pick('views'), profile_views: pick('pv'), website_clicks: pick('web'), new_followers: pick('nf'),
        });
        cur ? updated++ : added++;
      }
    }
  });
  return { kind: isPosts ? 'posts' : 'daily stats', added, updated };
}
