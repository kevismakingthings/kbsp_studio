// The client shoot tracker on kev-bot.me. Each job can have a private page at
//   https://kev-bot.me/track/<code>/
// showing the client where their shoot is at, from the inquiry to the review. The page reads the
// job's tracker from the tracker API (a Cloudflare Worker at https://api.kev-bot.me, whose code is
// in the kev-bot.me repo, cloudflare/tracker-api); this keeps that up to date:
//   PUT    /track/<code>   save one   (Authorization: Bearer <tracker key>)
//   DELETE /track/<code>   take one down
//   GET    /track          list them (used to test the key)
// What the page shows is worked out from the job (stage, contract, payments, dates) by
// trackerFor(); a job's own tracker_step, tracker_links and tracker_notes can add to it.
// Only what changed since the last save is sent. A lost or deleted job's page is taken down.
// Receipts (deposit, final payment) and the signed contract go up as files too:
//   PUT    /track/<code>/files/<name>   (name: deposit_receipt, final_receipt, signed_contract)
//   DELETE /track/<code>/files/<name>
// and the page's "docs" link to them, once each is uploaded.
import { IntegrationError, apiError, endpoints, getIntegration, setIntegration } from './context.js';
import { activeContract, jobMoney } from '../automation.js';
import { reviewLink } from './places.js';
import { daysBetween, fmtTime12, nowIso, parseYmd, stableHash, today } from '../util.js';

const KEY = 'tracker_key';
const NAME = 'tracker';

// The tracker's steps, in order (the page has the wording for each).
export const TRACKER_STEPS = [
  { id: 'inquiry', label: 'Inquiry' },
  { id: 'quote', label: 'Quote' },
  { id: 'contract', label: 'Contract' },
  { id: 'deposit', label: 'Deposit' },
  { id: 'planning', label: 'Planning' },
  { id: 'final_payment', label: 'Final payment' },
  { id: 'shoot', label: 'Shoot day' },
  { id: 'editing', label: 'Editing' },
  { id: 'gallery', label: 'Gallery' },
  { id: 'review', label: 'Review' },
  { id: 'complete', label: 'All done' },
];
export const trackerStepLabel = (id) => (TRACKER_STEPS.find((s) => s.id === id) || { label: id || '' }).label;
// Steps whose button needs a link you add by hand (the others come from the job).
export const TRACKER_LINK_STEPS = [
  { id: 'quote', label: 'Quote' },
  { id: 'deposit', label: 'Deposit payment' },
  { id: 'planning', label: 'Questionnaire' },
  { id: 'final_payment', label: 'Balance payment' },
];
const SHOOT_WORDS = {
  proposal: 'proposal', wedding: 'wedding', engagement: 'engagement session', family: 'family session',
  graduation: 'grad session', headshot: 'headshots', pet: 'pet session', event: 'event', other: 'shoot',
};
// The shoot is "coming up" (the shoot day step) this many days before it; the balance shows as the
// current step once the shoot or the balance's due date is this close (it's paid before the shoot).
export const SHOOT_SOON_DAYS = 7;
const CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i: easy to read out

export function newTrackerCode() {
  const bytes = new Uint8Array(10);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

export function trackerApi(ctx) {
  return String(endpoints(ctx).trackerApi || '').replace(/\/+$/, '');
}
export function trackerUrl(ctx, code) {
  return `${String(endpoints(ctx).trackerPage || '').replace(/\/+$/, '')}/${code}/`;
}

export async function trackerStatus(ctx) {
  const cfg = getIntegration(ctx.store, NAME);
  const hasKey = !!(await ctx.host.secretGet(KEY));
  const count = ctx.store.list('jobs').filter((j) => j.tracker_code).length;
  return { connected: hasKey, hasKey, count, lastSync: cfg.lastSync || null, lastError: cfg.lastError || null };
}

export async function saveTrackerKey(ctx, key) {
  if (!key || !key.trim()) throw new IntegrationError('Paste the tracker key.');
  await ctx.host.secretSet(KEY, key.trim());
  setIntegration(ctx.store, NAME, { lastError: null });
}

export async function disconnectTracker(ctx) {
  await ctx.host.secretDelete(KEY);
}

async function call(ctx, method, path, json) {
  const key = await ctx.host.secretGet(KEY);
  if (!key) throw new IntegrationError('Add the tracker key in Settings > Connections.', { reconnect: true });
  const base = trackerApi(ctx);
  let r;
  try {
    r = await ctx.host.http({ method, url: base + path, json, headers: { Authorization: `Bearer ${key}` }, timeoutMs: 20_000 });
  } catch (e) {
    throw new IntegrationError(`Shoot tracker: can't reach ${base} (${e.message || e})`);
  }
  if (r.status === 401) throw new IntegrationError('The shoot tracker didn\'t accept the key. Check it in Settings > Connections.', { status: 401, reconnect: true });
  if (r.status === 404 && method === 'DELETE') return null;
  if (!r.ok) throw apiError('Shoot tracker', r);
  return r.json();
}

export async function testTracker(ctx) {
  const r = await call(ctx, 'GET', '/track');
  if (!r || !Array.isArray(r.trackers)) throw new IntegrationError('That answered, but not like the shoot tracker does.');
  return r.trackers.length;
}

// ---------- what a job's page shows ----------
export function autoTrackerStep(store, job) {
  if (!job || job.stage === 'lost') return null;
  const contract = activeContract(store, job.id);
  const m = jobMoney(store, job);
  const owes = m.outstanding != null && m.outstanding > 0;
  switch (job.stage) {
    case 'inquiry': return 'inquiry';
    case 'quoted': return 'quote';
    case 'contract_sent': return contract && contract.status === 'signed' ? 'deposit' : 'contract';
    case 'booked': {
      const near = (ymd) => { const d = ymd ? daysBetween(today(), ymd) : null; return d != null && d <= SHOOT_SOON_DAYS; };
      const soon = near(job.shoot_date);
      const balance = m.payments.find((p) => p.kind === 'balance' && !p.received_at);
      if (owes && (soon || (balance && near(balance.due_on)))) return 'final_payment';
      return soon ? 'shoot' : 'planning';
    }
    case 'shot':
    case 'editing': return 'editing';
    case 'delivered': return 'gallery';
    case 'review_asked': return job.reviewed_at ? 'complete' : 'review';
    case 'closed': return 'complete';
    default: return 'inquiry';
  }
}

function clockPlus(time, minutes) {
  const [h, m] = time.split(':').map(Number);
  const t = h * 60 + m + minutes;
  return `${Math.floor(t / 60) % 24}:${String(t % 60).padStart(2, '0')}`;
}

function shootTime(job) {
  if (!job.start_time) return '';
  const start = fmtTime12(job.start_time);
  if (!job.coverage_minutes) return start;
  const end = fmtTime12(clockPlus(job.start_time, job.coverage_minutes));
  // "3:30 – 10:00 PM" when both are PM, else "11:00 AM – 1:00 PM"
  const [s, sp] = start.split(' '), [, ep] = end.split(' ');
  return sp === ep ? `${s} – ${end}` : `${start} – ${end}`;
}

function monthDay(ymd) {
  const d = parseYmd(ymd);
  return d ? d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) : '';
}

// What the tracker API gets for a job (null: the job shouldn't have a page).
export function trackerFor(store, job, docs = {}) {
  if (!job || !job.tracker_code) return null;
  const step = job.tracker_step || autoTrackerStep(store, job);
  if (!step) return null;
  const client = store.get('clients', job.client_id) || {};
  const pkg = job.package_id ? store.get('packages', job.package_id) : null;
  const contract = activeContract(store, job.id);
  const extra = job.tracker_links || {};
  const links = {
    quote: extra.quote,
    contract: extra.contract || (contract && contract.status !== 'signed' ? contract.esign_link : null),
    deposit: extra.deposit,
    planning: extra.planning,
    final_payment: extra.final_payment,
    gallery: extra.gallery || job.gallery_url,
    review: extra.review || reviewLink(store),
  };
  const notes = {};
  for (const [k, v] of Object.entries(job.tracker_notes || {})) if (v && String(v).trim()) notes[k] = String(v).trim();
  const name = [client.name, client.partner_name].map((s) => String(s || '').trim()).filter(Boolean).join(' & ');
  return {
    name: name || 'there',
    shoot: SHOOT_WORDS[job.type] || 'shoot',
    date: job.shoot_date || '',
    time: shootTime(job),
    location: job.location_name || '',
    package: (pkg && pkg.name) || '',
    gallery_by: job.delivered_at ? '' : monthDay(job.delivery_due),
    step,
    links: Object.fromEntries(Object.entries(links).filter(([, v]) => v && /^(https?:\/\/|mailto:)/i.test(String(v).trim())).map(([k, v]) => [k, String(v).trim()])),
    notes,
    ...(Object.values(docs).some(Boolean) ? { docs: Object.fromEntries(Object.entries(docs).filter(([, v]) => v)) } : {}),
  };
}

// ---------- receipts and the signed contract ----------
// The files a job's page links to: name -> the file's path in the data folder.
export const TRACKER_FILES = { deposit_receipt: 'deposit', final_receipt: 'final_payment', signed_contract: 'contract' };
export const OLD_SERVICE = 'Update the tracker service (see the README) to show receipts and signed contracts.';
const FILE_TYPES = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic' };

export function trackerFiles(store, job) {
  const out = {};
  const latest = (kind) => store.list('payments', { where: { job_id: job.id } })
    .filter((p) => p.kind === kind && p.received_at && p.receipt_path)
    .sort((a, b) => String(b.received_at).localeCompare(String(a.received_at)))[0];
  const dep = latest('retainer'), bal = latest('balance');
  if (dep) out.deposit_receipt = dep.receipt_path;
  if (bal) out.final_receipt = bal.receipt_path;
  const c = activeContract(store, job.id);
  if (c && c.status === 'signed' && c.signed_pdf_path) out.signed_contract = c.signed_pdf_path;
  return out;
}

async function sha256Hex(bytes) {
  const d = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('');
}

// false: the tracker service is from before files (it doesn't know the address)
async function upload(ctx, code, name, rel, bytes) {
  const key = await ctx.host.secretGet(KEY);
  if (!key) throw new IntegrationError('Add the tracker key in Settings > Connections.', { reconnect: true });
  const ext = String(rel).split('.').pop().toLowerCase();
  const base = String(rel).split('/').pop().replace(/[^\x20-\x7e]/g, '_');
  let r;
  try {
    r = await ctx.host.http({
      method: 'PUT', url: `${trackerApi(ctx)}/track/${code}/files/${name}`, bytes, timeoutMs: 60_000,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': FILE_TYPES[ext] || 'application/pdf', 'X-File-Name': base },
    });
  } catch (e) {
    throw new IntegrationError(`Shoot tracker: can't reach ${trackerApi(ctx)} (${e.message || e})`);
  }
  if (r.status === 404 || r.status === 405) return false;
  if (r.status === 401) throw new IntegrationError('The shoot tracker didn\'t accept the key. Check it in Settings > Connections.', { status: 401, reconnect: true });
  if (!r.ok) throw apiError('Shoot tracker', r);
  return true;
}

const DOC_LABEL = { deposit_receipt: 'deposit receipt', final_receipt: 'final receipt', signed_contract: 'signed contract' };

// What is up for a page, as the service says: name -> sha256. The service is the record, not this
// computer's settings (they sync between computers, and a file can go from the service by other
// ways). null: the service is from before files.
async function listFiles(ctx, code) {
  try {
    const r = await call(ctx, 'GET', `/track/${code}/files`);
    return { ...((r && r.files) || {}) };
  } catch (e) {
    if (e.status === 404 || e.status === 405) return null;
    throw e;
  }
}

// Uploads a page's new or changed files. Returns its docs, how many went up, and the files up that
// it no longer wants; null: the service is from before files. A file that can't go up is noted in
// problems and left off the page (or its copy already up stays linked); the other pages go on.
async function pageFiles(ctx, job, code, problems) {
  const up = await listFiles(ctx, code);
  if (!up) return null;
  const wanted = trackerFiles(ctx.store, job);
  let count = 0;
  const docs = {};
  for (const [name, rel] of Object.entries(wanted)) {
    let bytes = null;
    try { bytes = await ctx.host.read(rel); } catch { bytes = null; }
    if (bytes) {
      const hash = await sha256Hex(bytes);
      if (up[name] !== hash) {
        try {
          if (!(await upload(ctx, code, name, rel, bytes))) return null;
          up[name] = hash;
          count++;
        } catch (e) {
          if (e.reconnect) throw e;
          const who = (trackerFor(ctx.store, job) || {}).name || 'A client';
          problems.push(`${who}: the ${DOC_LABEL[name]} didn't go up (${e.message || e}).`);
        }
      }
    }
    // not on this computer: whatever is up already stays, and stays linked
    if (up[name]) docs[TRACKER_FILES[name]] = `${trackerApi(ctx)}/track/${code}/files/${name}?v=${up[name].slice(0, 8)}`;
  }
  return { docs, count, unwanted: Object.keys(up).filter((n) => !wanted[n]) };
}

// ---------- keep the pages up to date ----------
// sent: { code: hash of what was last saved }, so only changes go out. Page by page: new or changed
// files go up, then the page is saved, then files no longer wanted come down, so a page never links
// to a file that isn't there. One sync at a time: one asked for while another runs waits for it,
// and runs once after it (with what has changed meanwhile, such as a page taken down).
let running = null, again = null;
export function syncTracker(ctx) {
  if (!running) {
    running = runSync(ctx).finally(() => { running = null; });
    return running;
  }
  if (!again) again = running.catch(() => {}).then(() => { again = null; return syncTracker(ctx); });
  return again;
}

async function runSync(ctx) {
  const { store } = ctx;
  const cfg = getIntegration(store, NAME);
  const sent = { ...(cfg.sent || {}) };
  let saved = 0, removed = 0, uploaded = 0, deleted = 0;
  let oldService = false;
  const problems = [];
  const done = () => setIntegration(store, NAME, {
    sent: { ...sent }, files: undefined, lastSync: nowIso(),
    lastError: oldService ? OLD_SERVICE : problems.join(' ') || null,
  });
  try {
    const live = new Set();
    for (const job of store.list('jobs')) {
      if (!trackerFor(store, job)) continue;
      const code = job.tracker_code;
      live.add(code);
      let f = null;
      if (!oldService) {
        f = await pageFiles(ctx, job, code, problems);
        if (f) uploaded += f.count; else oldService = true;
      }
      const t = trackerFor(store, job, f ? f.docs : {});
      const hash = stableHash(t);
      if (sent[code] !== hash) {
        await call(ctx, 'PUT', `/track/${code}`, t);
        sent[code] = hash;
        saved++;
      }
      for (const name of f ? f.unwanted : []) {
        await call(ctx, 'DELETE', `/track/${code}/files/${name}`);
        deleted++;
      }
    }
    for (const code of Object.keys(sent)) {
      if (live.has(code)) continue;
      await call(ctx, 'DELETE', `/track/${code}`); // its files go with it
      delete sent[code];
      removed++;
    }
  } finally {
    done();
  }
  return { saved, removed, uploaded, deleted };
}

// Give a job a page (or take it away: its page comes down at the next sync).
export function startTracker(store, jobId) {
  const job = store.get('jobs', jobId);
  if (!job) return null;
  if (job.tracker_code) return job.tracker_code;
  const code = newTrackerCode();
  store.patch('jobs', jobId, { tracker_code: code });
  return code;
}
export function stopTracker(store, jobId) {
  store.patch('jobs', jobId, { tracker_code: null, tracker_step: null });
}
