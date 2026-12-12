// Business rules: what stage a job is in, what's due, what goes on the calendar.
// Every function here is idempotent: running it again changes nothing if nothing changed.
import { STAGE_INDEX, stageLabel, typeLabel } from './schema.js';
import { KBContract } from '../contract/contract-layout.js';
import { getPrefs } from './seed.js';
import { addDays, daysBetween, today as todayStr, nowIso, firstName, money, fmtDay, localDate } from './util.js';

const idx = (stage) => (STAGE_INDEX[stage] ?? 0);

// ---------- lookups ----------
export const clientOf = (store, job) => (job ? store.get('clients', job.client_id) : null);

export function activeContract(store, jobId) {
  const all = store.list('contracts', { where: { job_id: jobId }, order: 'created_at desc' });
  return all.find((c) => c.status !== 'void') || null;
}

export function jobTitle(store, job, client) {
  client = client || clientOf(store, job);
  return `${(client && client.name) || 'Client'} · ${job.title || typeLabel(job.type)}`;
}

export function contractTotals(contract) {
  if (!contract || !contract.data) return null;
  return KBContract.computeTotals(contract.data);
}

// Money for one job: the contract total if known, else the quoted total.
export function jobMoney(store, job) {
  const contract = activeContract(store, job.id);
  const t = contractTotals(contract);
  const total = t && t.known ? t.total : job.quoted_total != null ? job.quoted_total : null;
  const pays = store.list('payments', { where: { job_id: job.id } });
  let paid = 0;
  for (const p of pays) {
    if (!p.received_at) continue;
    paid += p.kind === 'refund' ? -Math.abs(p.amount || 0) : p.amount || 0;
  }
  const tips = pays.filter((p) => p.received_at && p.kind === 'tip').reduce((s, p) => s + (p.amount || 0), 0);
  const outstanding = total != null ? Math.max(0, Math.round((total - (paid - tips)) * 100) / 100) : null;
  return { total, paid, outstanding, contract, totals: t, payments: pays };
}

// ---------- activity log ----------
export function logActivity(store, { client_id, job_id, kind = 'note', body, at }) {
  return store.save('activities', { client_id, job_id, kind, body, at: at || nowIso() });
}

export function setStage(store, job, stage, { auto = false, reason } = {}) {
  if (job.stage === stage) return job;
  return store.batch(() => {
    const saved = store.patch('jobs', job.id, { stage, lost_reason: stage === 'lost' ? reason || job.lost_reason : job.lost_reason });
    logActivity(store, {
      client_id: job.client_id, job_id: job.id, kind: 'system',
      body: `${auto ? 'Moved' : 'Moved'} to ${stageLabel(stage)}${auto ? ' (automatic)' : ''}${stage === 'lost' && reason ? ': ' + reason : ''}`,
    });
    return saved;
  });
}

// "~1 week", "6-8 weeks", "10 days", "48 hours" -> days (upper end)
export function parseDeliveryDays(text) {
  const m = /(\d+)(?:\s*-\s*(\d+))?\s*(day|week|month|hour)/i.exec(String(text || ''));
  if (!m) return null;
  const n = Number(m[2] || m[1]);
  const unit = m[3].toLowerCase();
  return unit === 'week' ? n * 7 : unit === 'month' ? n * 30 : unit === 'hour' ? Math.ceil(n / 24) : n;
}

export function deliveryDaysFor(store, job, contract) {
  if (job.delivery_days) return job.delivery_days;
  const fromContract = contract && contract.data && contract.data.vars ? parseDeliveryDays(contract.data.vars.delivery) : null;
  return fromContract || getPrefs(store).deliveryDays[job.type] || 14;
}

// ---------- the payment schedule a contract implies ----------
export function ensurePaymentSchedule(store, job, contract) {
  const t = contractTotals(contract);
  if (!t || !t.known) return;
  const data = contract.data || {};
  const balanceOnShoot = /^day of (the )?shoot$/i.test((data.balanceDue || 'Day of shoot').trim());
  const plan = [
    { id: `pay-retainer-${job.id}`, kind: 'retainer', amount: t.retainer, due_on: localDate(contract.sent_at || contract.created_at || nowIso()) },
    { id: `pay-balance-${job.id}`, kind: 'balance', amount: t.balance, due_on: balanceOnShoot ? job.shoot_date || null : null },
  ];
  store.batch(() => {
    for (const p of plan) {
      const cur = store.get('payments', p.id);
      if (cur && cur.received_at) continue; // never touch a recorded payment
      if (cur && cur.amount === p.amount && cur.due_on === p.due_on) continue;
      store.save('payments', { ...(cur || {}), ...p, job_id: job.id, method: cur ? cur.method : null, note: cur ? cur.note : 'From contract' });
    }
  });
}

// ---------- keep one job's derived data up to date ----------
const localIso = (date, time) => (time ? `${date}T${time.length === 5 ? time + ':00' : time}` : date);
function endFrom(date, time, minutes) {
  if (!time) return date;
  const [h, m] = time.split(':').map(Number);
  const d = new Date(`${date}T00:00:00`);
  d.setHours(h, m + (minutes || 60), 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:00`;
}

function upsertAuto(store, table, autoKey, row) {
  const cur = store.list(table, { where: { auto_key: autoKey } })[0];
  if (!row) {
    if (cur && table === 'calendar_items') store.remove(table, cur.id);
    return null;
  }
  if (cur) {
    const changed = Object.keys(row).some((k) => JSON.stringify(cur[k] ?? null) !== JSON.stringify(row[k] ?? null));
    return changed ? store.save(table, { ...cur, ...row }) : cur;
  }
  return store.save(table, { ...row, auto_key: autoKey });
}

function autoTask(store, key, job, { title, due_on, done, active }) {
  const cur = store.list('tasks', { where: { auto_key: key } })[0];
  if (!cur) {
    if (!active || done) return;
    store.save('tasks', { auto_key: key, job_id: job.id, title, due_on });
    return;
  }
  if (done && !cur.done_at) store.save('tasks', { ...cur, done_at: nowIso() });
  else if (!done && active && (cur.title !== title || cur.due_on !== due_on)) store.save('tasks', { ...cur, title, due_on });
  else if (!active && !cur.done_at) store.remove('tasks', cur.id);
}

export function syncJob(store, jobId, { today = todayStr() } = {}) {
  let job = store.get('jobs', jobId);
  if (!job) return null;
  const prefs = getPrefs(store);
  return store.batch(() => {
    const client = clientOf(store, job);
    const name = (client && client.name) || 'Client';
    const contract = activeContract(store, job.id);
    if (contract) ensurePaymentSchedule(store, job, contract);
    const m = jobMoney(store, job);

    // stage rules
    const s = idx(job.stage);
    const auto = (stage) => { job = setStage(store, job, stage, { auto: true }); };
    if (job.stage !== 'lost' && job.stage !== 'closed') {
      if (contract && ['sent', 'signed'].includes(contract.status) && s < idx('contract_sent')) auto('contract_sent');
      if (contract && contract.status === 'signed' && m.paid > 0 && idx(job.stage) < idx('booked')) auto('booked');
      if (job.stage === 'booked' && job.shoot_date && job.shoot_date < today) auto('shot');
      if (job.delivered_at && idx(job.stage) < idx('delivered')) auto('delivered');
      if (job.review_requested_at && idx(job.stage) < idx('review_asked')) auto('review_asked');
      if (['delivered', 'review_asked'].includes(job.stage) && job.delivered_at && m.outstanding === 0 &&
          daysBetween(localDate(job.delivered_at), today) >= prefs.closeAfterDays) auto('closed');
    }

    const booked = idx(job.stage) >= idx('booked') && job.stage !== 'lost';
    const live = job.stage !== 'lost';

    // delivery due date
    const deliveryDue = job.shoot_date && booked ? addDays(job.shoot_date, deliveryDaysFor(store, job, contract)) : null;
    if (deliveryDue && !job.delivered_at && job.delivery_due !== deliveryDue && !job.delivery_due_manual) {
      job = store.patch('jobs', job.id, { delivery_due: deliveryDue });
    }
    const due = job.delivery_due || deliveryDue;

    // calendar
    upsertAuto(store, 'calendar_items', `shoot:${job.id}`, job.shoot_date && live ? {
      job_id: job.id, kind: 'shoot', title: `${name} · ${job.title || typeLabel(job.type)}`,
      starts_at: localIso(job.shoot_date, job.start_time), ends_at: endFrom(job.shoot_date, job.start_time, job.coverage_minutes),
      all_day: job.start_time ? 0 : 1, location: job.location_name || null, source: 'auto',
    } : null);
    upsertAuto(store, 'calendar_items', `gallery:${job.id}`, due && booked && !job.delivered_at ? {
      job_id: job.id, kind: 'gallery_due', title: `Gallery due: ${name}`, starts_at: due, ends_at: due, all_day: 1, source: 'auto',
    } : null);
    const sneak = prefs.sneakPeekTypes.includes(job.type) && job.shoot_date && booked && !job.delivered_at;
    upsertAuto(store, 'calendar_items', `sneak:${job.id}`, sneak ? {
      job_id: job.id, kind: 'gallery_due', title: `Sneak peeks: ${name}`, starts_at: addDays(job.shoot_date, 2), ends_at: addDays(job.shoot_date, 2), all_day: 1, source: 'auto',
    } : null);

    // tasks
    autoTask(store, `confirm:${job.id}`, job, {
      title: `Confirm time & spot with ${firstName(name)}`, due_on: job.shoot_date ? addDays(job.shoot_date, -2) : null,
      active: booked && !!job.shoot_date, done: !!job.shoot_date && job.shoot_date < today,
    });
    // photo library set up: a to-do to get the card into it, ticked off by the import
    // (only for shoots from the week before it was set up on, so old jobs don't fill the list)
    const photosSince = (store.getSetting('photos') || {}).enabledAt;
    const importable = !!photosSince && booked && !!job.shoot_date && job.shoot_date >= addDays(localDate(photosSince), -7) && !job.delivered_at;
    autoTask(store, `import:${job.id}`, job, {
      title: `Import & back up ${firstName(name)}'s photos`, due_on: job.shoot_date,
      active: importable && (job.shoot_date <= addDays(today, 1) || !!job.imported_at), done: !!job.imported_at,
    });
    autoTask(store, `deliver:${job.id}`, job, {
      title: `Deliver gallery to ${firstName(name)}`, due_on: due, active: booked && !!due, done: !!job.delivered_at,
    });
    autoTask(store, `review:${job.id}`, job, {
      title: `Ask ${firstName(name)} for a Google review`,
      due_on: job.delivered_at ? addDays(localDate(job.delivered_at), prefs.reviewAskAfterDays) : null,
      active: !!job.delivered_at, done: !!job.review_requested_at || !!job.reviewed_at,
    });

    // posting permission default
    if (!job.posting_permission) job = store.patch('jobs', job.id, { posting_permission: prefs.postingDefault[job.type] || 'yes' });
    return job;
  });
}

export function syncAll(store, opts) {
  store.batch(() => {
    for (const j of store.list('jobs')) syncJob(store, j.id, opts);
  });
}

// ---------- the "Needs you" list on Today ----------
export function needsYou(store, { today = todayStr(), now = Date.now(), integrations = {} } = {}) {
  const prefs = getPrefs(store);
  const out = [];
  const jobs = store.list('jobs');
  const jobById = Object.fromEntries(jobs.map((j) => [j.id, j]));
  const clientById = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const nameOf = (job) => (clientById[job.client_id] || {}).name || 'Client';

  for (const c of store.list('contracts', { where: { status: 'sent' } })) {
    const job = jobById[c.job_id];
    if (!job || job.stage === 'lost') continue;
    const d = daysBetween(localDate(c.sent_at || c.updated_at), today);
    if (d >= prefs.unsignedNagDays) out.push({ kind: 'contract', sev: 2, jobId: job.id, text: `${nameOf(job)} contract unsigned ${d}d`, sort: -d });
  }

  for (const p of store.list('payments')) {
    if (p.received_at || !p.due_on || p.kind === 'refund') continue;
    const job = jobById[p.job_id];
    if (!job || job.stage === 'lost') continue;
    const d = daysBetween(today, p.due_on);
    if (d > 3) continue;
    // a retainer only matters once the contract is out
    if (p.kind === 'retainer' && idx(job.stage) < idx('contract_sent')) continue;
    out.push({
      kind: 'payment', sev: d < 0 ? 3 : 2, jobId: job.id, paymentId: p.id,
      text: `${nameOf(job)} ${p.kind} ${money(p.amount)} ${d < 0 ? `overdue ${-d}d` : d === 0 ? 'due today' : `due ${fmtDay(p.due_on)}`}`,
      sort: d,
    });
  }

  for (const job of jobs) {
    if (job.stage === 'lost' || job.stage === 'closed') continue;
    const due = job.delivery_due;
    if (due && !job.delivered_at && idx(job.stage) >= idx('booked')) {
      const d = daysBetween(today, due);
      if (d <= 7) out.push({ kind: 'gallery', sev: d < 0 ? 3 : d <= 2 ? 2 : 1, jobId: job.id, text: `${nameOf(job)} gallery ${d < 0 ? `overdue ${-d}d` : d === 0 ? 'due today' : `due ${fmtDay(due)}`}`, sort: d });
    }
  }

  const waiting = jobs.filter((j) => j.stage === 'inquiry' && (now - new Date(j.created_at).getTime()) / 3600000 >= prefs.inquiryNagHours &&
    !store.list('activities', { where: { job_id: j.id } }).some((a) => a.kind !== 'system'));
  if (waiting.length === 1) out.push({ kind: 'inquiry', sev: 2, jobId: waiting[0].id, text: `${nameOf(waiting[0])} inquiry waiting for a reply`, sort: 0 });
  else if (waiting.length > 1) out.push({ kind: 'inquiry', sev: 2, text: `${waiting.length} inquiries waiting > ${prefs.inquiryNagHours}h`, route: 'pipeline', sort: 0 });

  for (const t of store.list('tasks')) {
    if (t.done_at || !t.due_on || t.due_on > today) continue;
    if (t.auto_key && t.auto_key.startsWith('deliver:')) continue; // shown as "gallery due"
    const job = t.job_id ? jobById[t.job_id] : null;
    if (job && job.stage === 'lost') continue;
    out.push({ kind: 'task', sev: t.due_on < today ? 2 : 1, jobId: job && job.id, taskId: t.id, text: t.title + (job && !t.title.includes(firstName(nameOf(job))) ? ` (${nameOf(job)})` : ''), sort: daysBetween(today, t.due_on) });
  }

  // Instagram DMs waiting on you (the 24-hour reply window is Meta's rule for replying from an app)
  for (const th of store.list('ig_threads')) {
    if (th.hidden_at || !th.last_inbound_at || th.last_from_me) continue;
    const closes = new Date(th.last_inbound_at).getTime() + 24 * 3600 * 1000;
    const unread = !th.read_at || th.read_at < th.last_inbound_at;
    if (closes <= now && !unread) continue;
    const c = th.client_id ? clientById[th.client_id] : null;
    const who = c ? c.name : th.username ? '@' + th.username : 'Someone';
    const h = Math.floor((closes - now) / 3600000);
    out.push({
      kind: 'dm', sev: closes > now && h < 4 ? 3 : 2, threadId: th.id, route: 'messages',
      text: `${who} messaged you on Instagram${closes > now ? ` · reply within ${h >= 1 ? h + 'h' : (Math.max(1, Math.round((closes - now) / 60000))) + 'm'}` : ''}`,
      sort: -1,
    });
  }

  if (!integrations.instagram) {
    const last = store.list('social_snapshots', { where: { platform: 'instagram' }, order: 'date desc', limit: 1 })[0];
    const d = last ? daysBetween(last.date, today) : null;
    if (d == null || d >= prefs.socialLogEveryDays) out.push({ kind: 'social', sev: 1, text: `Instagram: log followers${d != null ? ` (${d}d)` : ''}`, route: 'socials', sort: 5 });
  }

  return out.sort((a, b) => b.sev - a.sev || a.sort - b.sort);
}

export function upcomingShoots(store, { from = todayStr(), days = 7 } = {}) {
  const to = addDays(from, days);
  return store.all(
    `SELECT * FROM jobs WHERE shoot_date >= ? AND shoot_date < ? AND stage != 'lost' ORDER BY shoot_date, start_time`, [from, to],
  ).map((j) => store.decode('jobs', j));
}

export function monthStats(store, month = todayStr().slice(0, 7)) {
  let booked = 0;
  for (const j of store.list('jobs')) {
    if (!j.shoot_date || j.shoot_date.slice(0, 7) !== month) continue;
    if (j.stage === 'lost' || idx(j.stage) < idx('booked')) continue;
    booked += jobMoney(store, j).total || 0;
  }
  let paid = 0;
  for (const p of store.list('payments')) {
    if (!p.received_at || localDate(p.received_at).slice(0, 7) !== month) continue;
    paid += p.kind === 'refund' ? -Math.abs(p.amount || 0) : p.amount || 0;
  }
  return { booked, paid };
}
