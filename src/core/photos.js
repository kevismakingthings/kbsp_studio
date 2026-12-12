// The photo library: a folder on each computer (synced with Syncthing) with a folder per shoot,
// each holding RAWS, EDITS and DELIVER:
//
//   <library>/2026/5. RODRIGO + SHOKO WEDDING (11.21.26)/RAWS/IMG_0001.CR3
//                                                       /EDITS
//                                                       /DELIVER
//
// The shoot folder's name comes from a pattern ({n} is the next number in its year folder). Where the
// library is differs between the Mac and the PC, so it's kept in each computer's config.json
// ("photos": { root, backup, personal }). The database keeps the shoot folder's path inside the
// library (jobs.photo_folder), which is the same on both computers.
//
// Importing: the card's files are grouped into sessions (by shooting day, split at long gaps), each
// session goes to a shoot, to the personal folder, or stays on the card. The native side copies
// (verified, never overwriting; a file already there with the same size is skipped). Afterwards the
// job is marked imported, moved to Editing, and its to-do "Import photos" is ticked off.
import { safeName, nowIso, today, ymd, addDays, firstName, localDate, localDateTime } from './util.js';
import { typeLabel } from './schema.js';
import { logActivity, setStage, syncJob } from './automation.js';

export const PHOTO_DEFAULTS = {
  enabledAt: null, // when the library was first set up: shoots from then on get folders
  autoFolders: true, // make a shoot's folders on their own
  createWhen: 'booked', // 'booked': once the job is booked; 'dated': as soon as it has a shoot date
  folderPattern: '{yyyy}/{n}. {NAMES} {TYPE} ({mm}.{dd}.{yy})',
  subfolders: { raws: 'RAWS', edits: 'EDITS', deliver: 'DELIVER' },
  personalPattern: '{yyyy}/{yyyy}-{mm}-{dd}',
  rename: false,
  renamePattern: '{date}_{client}_{original}',
  skipJpegWithRaw: false, // RAW+JPEG cameras: leave the JPEG twins on the card
  videos: true,
  verify: true, // read every copy back and compare
  ejectWhenDone: true, // eject the card when everything on it is safely in the library
  cardPrompt: true, // notify when a memory card is inserted
  editingStage: true, // move the job to Editing after its photos are imported
};

const MEDIA_SHOWN = ['raw', 'jpeg', 'heif', 'image'];
export const DAY_STARTS_AT_HOUR = 4;
export const SESSION_GAP_MINUTES = 120; // a longer break than this on one day starts a new session
export const PERSONAL = '__personal';
const BOOKED_STAGES = ['booked', 'shot', 'editing', 'delivered', 'review_asked', 'closed'];

export function getPhotoPrefs(store) {
  const saved = store.getSetting('photos') || {};
  return { ...PHOTO_DEFAULTS, ...saved, subfolders: { ...PHOTO_DEFAULTS.subfolders, ...(saved.subfolders || {}) } };
}
export const setPhotoPrefs = (store, patch) => store.setSetting('photos', { ...getPhotoPrefs(store), ...patch });
export const photosEnabled = (store) => !!getPhotoPrefs(store).enabledAt;

export const joinPath = (...parts) => parts.filter((p) => p != null && p !== '').join('/').replace(/\/{2,}/g, '/');
const clean = (s) => String(s || '').trim().replace(/\/+$/, '');
const inside = (p, root) => p === root || p.startsWith(root + '/');

// ---------- the library on this computer ----------
export function library(ctx) {
  const l = ctx.config && ctx.config.photos;
  return l && l.root ? { backup: null, personal: null, root: l.root, ...(l.backup ? { backup: l.backup } : {}), ...(l.personal ? { personal: l.personal } : {}) } : null;
}

// create: false just records the folder (so it can be read) without making anything.
export async function saveLibrary(ctx, { root, backup = null, personal = null }, { create = true } = {}) {
  root = clean(root);
  if (!root.startsWith('/')) throw new Error('Choose the photo library folder.');
  if (root.split('/').filter(Boolean).length < 2) throw new Error('Pick a folder inside your home folder or a drive, not the whole disk.');
  const lib = { root, backup: clean(backup) || null, personal: clean(personal) || null };
  if (lib.backup && (inside(lib.backup, root) || inside(root, lib.backup))) throw new Error('The backup copy has to go somewhere outside the library (another drive is best).');
  if (lib.personal && (lib.personal === root || inside(root, lib.personal))) throw new Error('Pick a personal photos folder that is not the library itself.');
  const cur = await ctx.host.configGet();
  await ctx.host.configSet({ ...cur, photos: lib });
  if (ctx.config) ctx.config.photos = lib;
  if (!create) return lib;
  await ctx.host.photos.mkdir(root);
  if (!photosEnabled(ctx.store)) setPhotoPrefs(ctx.store, { enabledAt: nowIso() });
  return lib;
}

export async function forgetLibrary(ctx) {
  const cur = await ctx.host.configGet();
  delete cur.photos;
  await ctx.host.configSet(cur);
  if (ctx.config) delete ctx.config.photos;
}

// Picked a folder that holds the clients folder (e.g. "KEV_BOT'S SHOTS!" with "CLIENTS" in it)?
export async function suggestRoot(ctx, picked) {
  const { entries = [] } = await ctx.host.photos.list(picked).catch(() => ({}));
  const sub = entries.find((e) => e.isDir && /^clients?$/i.test(e.name));
  return sub ? joinPath(picked, sub.name) : picked;
}

// Is the library there right now (drive mounted, Syncthing folder present)?
export async function libraryStatus(ctx) {
  const lib = library(ctx);
  if (!lib) return { configured: false };
  const l = await ctx.host.photos.list(lib.root).catch(() => ({ exists: false }));
  const disk = l.exists ? await ctx.host.photos.disk(lib.root).catch(() => null) : null;
  return { configured: true, lib, reachable: !!l.exists, disk, linked: ctx.store.list('jobs').filter((j) => j.photo_folder).length };
}

async function requireReachable(ctx) {
  const st = await libraryStatus(ctx);
  if (!st.configured) throw new Error('Set up your photo library first (Settings → Photos).');
  if (!st.reachable) throw new Error(`Your photo library isn't reachable at ${st.lib.root}. Is the drive connected and is Syncthing's folder there?`);
  return st;
}

// ---------- folder names ----------
const shortType = (type) => typeLabel(type).split(/\s*\/\s*/)[0];

function dateTokens(date) {
  const [yyyy, mm, dd] = (date || today()).split('-');
  return { yyyy, yy: yyyy.slice(2), mm, m: String(+mm), dd, d: String(+dd), date: `${yyyy}-${mm}-${dd}` };
}

export function folderTokens(store, job) {
  const client = store.get('clients', job.client_id) || {};
  const names = [firstName(client.name), firstName(client.partner_name)].filter(Boolean).join(' + ') || 'Client';
  const type = shortType(job.type);
  return {
    ...dateTokens(job.shoot_date), names, NAMES: names.toUpperCase(), client: client.name || 'Client', CLIENT: (client.name || 'Client').toUpperCase(),
    type, TYPE: type.toUpperCase(), title: job.title || type,
  };
}

// "{yyyy}/{n}. {NAMES}" -> "2026/5. RODRIGO + SHOKO"; every part made safe for a file name.
export function fillPath(pattern, tokens) {
  return String(pattern || '').split('/').map((seg) => {
    const out = seg.replace(/\{(\w+)\}/g, (m, k) => (tokens[k] != null ? String(tokens[k]) : ''))
      .replace(/\(\s*\)/g, '').replace(/\s+/g, ' ').trim();
    return out ? safeName(out, '') : '';
  }).filter(Boolean).join('/');
}

const leadingNumber = (name) => { const m = /^(\d+)(?=[.\s)_-]|$)/.exec(name || ''); return m ? +m[1] : null; };
const stripNumber = (name) => String(name || '').replace(/^\d+\s*[.)_-]?\s*/, '').trim().toUpperCase();
const parentOf = (rel) => rel.split('/').slice(0, -1).join('/');
const baseOf = (rel) => rel.split('/').pop();

async function dirsIn(ctx, lib, rel) {
  const l = await ctx.host.photos.list(joinPath(lib.root, rel)).catch(() => ({ entries: [] }));
  return (l.entries || []).filter((e) => e.isDir).map((e) => e.name);
}

// The folder a job's photos would get (path inside the library), with the next free number.
export async function nextFolder(ctx, job, { n } = {}) {
  const prefs = getPhotoPrefs(ctx.store);
  const tokens = folderTokens(ctx.store, job);
  const pattern = prefs.folderPattern || PHOTO_DEFAULTS.folderPattern;
  if (!pattern.includes('{n}')) return fillPath(pattern, tokens);
  if (n == null) {
    const parent = parentOf(fillPath(pattern, { ...tokens, n: 0 }));
    const nums = (await dirsIn(ctx, library(ctx), parent)).map(leadingNumber).filter((x) => x != null);
    n = nums.length ? Math.max(...nums) + 1 : 1;
  }
  return fillPath(pattern, { ...tokens, n });
}

// A folder already in the library that is this job's: same name apart from the number, or one that
// has the shoot date and the client's first name in it.
export async function findExisting(ctx, job) {
  const lib = library(ctx);
  if (!lib || !job.shoot_date) return null;
  const want = await nextFolder(ctx, job, { n: 0 });
  const parent = parentOf(want);
  const dirs = await dirsIn(ctx, lib, parent);
  const t = folderTokens(ctx.store, job);
  const same = dirs.find((d) => stripNumber(d) === stripNumber(baseOf(want)));
  if (same) return joinPath(parent, same);
  const first = firstName(ctx.store.get('clients', job.client_id)?.name).toUpperCase();
  const dates = [`${t.mm}.${t.dd}.${t.yy}`, `${t.m}.${t.d}.${t.yy}`, `${t.mm}.${t.dd}.${t.yyyy}`, `${t.m}.${t.d}.${t.yyyy}`, t.date, `${t.mm}-${t.dd}-${t.yy}`];
  const close = dirs.filter((d) => first && d.toUpperCase().includes(first) && dates.some((x) => new RegExp(`(^|[^0-9])${x.replace(/\./g, '\\.')}($|[^0-9])`).test(d)));
  return close.length === 1 ? joinPath(parent, close[0]) : null;
}

// Absolute folders for a job that has a folder.
export function jobFolders(ctx, job) {
  const lib = library(ctx);
  if (!lib || !job || !job.photo_folder) return null;
  return foldersFor(ctx, job.photo_folder);
}
function foldersFor(ctx, rel) {
  const lib = library(ctx);
  const sub = getPhotoPrefs(ctx.store).subfolders;
  const abs = joinPath(lib.root, rel);
  return {
    rel, abs, raws: joinPath(abs, sub.raws), edits: joinPath(abs, sub.edits), deliver: joinPath(abs, sub.deliver),
    backup: lib.backup ? joinPath(lib.backup, rel, sub.raws) : null,
  };
}

// Make (or find) a job's folder and its RAWS/EDITS/DELIVER. rel: use this folder (from a plan).
export async function ensureJobFolders(ctx, job, { status, rel } = {}) {
  await (status || requireReachable(ctx));
  let folder = job.photo_folder || rel || (await findExisting(ctx, job)) || (await nextFolder(ctx, job));
  const p = foldersFor(ctx, folder);
  for (const d of [p.raws, p.edits, p.deliver]) await ctx.host.photos.mkdir(d);
  if (job.photo_folder !== folder) ctx.store.patch('jobs', job.id, { photo_folder: folder });
  return p;
}

// Point a job at a folder the user picked (must be inside the library).
export async function linkFolder(ctx, job, absPath) {
  const lib = library(ctx);
  const p = clean(absPath);
  if (!lib || !p.startsWith(lib.root + '/')) throw new Error(`Pick a folder inside your photo library (${lib ? lib.root : 'not set up'}).`);
  const rel = p.slice(lib.root.length + 1);
  ctx.store.patch('jobs', job.id, { photo_folder: rel, photo_folder_keep: null });
  return ensureJobFolders(ctx, ctx.store.get('jobs', job.id), { rel });
}

// Should this job's folder be renamed (the shoot moved, or the names changed)? Returns the new path or null.
export async function suggestedRename(ctx, job) {
  if (!job.photo_folder || !job.shoot_date) return null;
  const pattern = getPhotoPrefs(ctx.store).folderPattern || PHOTO_DEFAULTS.folderPattern;
  const n = leadingNumber(baseOf(job.photo_folder));
  let want = await nextFolder(ctx, job, { n: n == null ? 0 : n });
  if (pattern.includes('{n}') && (n == null || parentOf(want) !== parentOf(job.photo_folder))) want = await nextFolder(ctx, job);
  if (want === job.photo_folder || want === job.photo_folder_keep) return null;
  return want;
}

export async function renameJobFolder(ctx, job, to) {
  const lib = library(ctx);
  await requireReachable(ctx);
  await ctx.host.photos.rename(joinPath(lib.root, job.photo_folder), joinPath(lib.root, to));
  if (lib.backup) await ctx.host.photos.rename(joinPath(lib.backup, job.photo_folder), joinPath(lib.backup, to)).catch(() => {});
  ctx.store.patch('jobs', job.id, { photo_folder: to, photo_folder_keep: null });
  return foldersFor(ctx, to);
}

const wantsFolder = (prefs, j) => j.shoot_date && j.stage !== 'lost' && !j.photo_folder
  && (prefs.createWhen === 'dated' || BOOKED_STAGES.includes(j.stage));

// Folders for shoots booked since the library was set up (runs when jobs change).
export async function autoJobFolders(ctx) {
  const prefs = getPhotoPrefs(ctx.store);
  if (!prefs.enabledAt || !prefs.autoFolders || !library(ctx)) return 0;
  const since = addDays(localDate(prefs.enabledAt), -7);
  const todo = ctx.store.list('jobs').filter((j) => wantsFolder(prefs, j) && j.shoot_date >= since);
  if (!todo.length) return 0;
  const st = await libraryStatus(ctx);
  if (!st.reachable) return 0; // never build a fresh tree where the library should be
  for (const j of todo) await ensureJobFolders(ctx, ctx.store.get('jobs', j.id), { status: st });
  return todo.length;
}

// Shoots from before the library was set up, without a folder.
export function unlinkedJobs(store) {
  return store.list('jobs').filter((j) => j.shoot_date && j.stage !== 'lost' && !j.photo_folder && (BOOKED_STAGES.includes(j.stage) || j.shoot_date < today()));
}

// Link the folders that are already there; make folders for booked shoots still to come.
export async function backfillJobFolders(ctx) {
  const st = await requireReachable(ctx);
  let linked = 0, created = 0;
  const jobs = unlinkedJobs(ctx.store).sort((a, b) => a.shoot_date.localeCompare(b.shoot_date) || (a.created_at || '').localeCompare(b.created_at || ''));
  for (const j of jobs) {
    const found = await findExisting(ctx, j);
    if (found) { await ensureJobFolders(ctx, j, { status: st, rel: found }); linked++; }
  }
  for (const j of jobs) {
    const cur = ctx.store.get('jobs', j.id);
    if (!cur.photo_folder && BOOKED_STAGES.includes(cur.stage) && cur.shoot_date >= today()) { await ensureJobFolders(ctx, cur, { status: st }); created++; }
  }
  return { linked, created };
}

export function personalDir(ctx, date) {
  const lib = library(ctx);
  if (!lib || !lib.personal) return null;
  return joinPath(lib.personal, fillPath(getPhotoPrefs(ctx.store).personalPattern || PHOTO_DEFAULTS.personalPattern, dateTokens(date)));
}

// ---------- memory cards ----------
export async function findCards(ctx) {
  const vols = await ctx.host.photos.volumes().catch(() => []);
  return vols;
}

// The shooting day of a file: before 4 am counts as the night before.
export function shootingDay(ms) {
  const d = new Date(ms);
  if (d.getHours() < DAY_STARTS_AT_HOUR) return addDays(ymd(d), -1);
  return ymd(d);
}

const stemKey = (f) => f.rel.replace(/\.[^./]+$/, '').toLowerCase();

// Sessions: the files of one shooting day, split where nothing was shot for SESSION_GAP_MINUTES
// (a personal walk in the morning and a shoot in the evening come out as two).
export function groupSessions(files, { gapMinutes = SESSION_GAP_MINUTES } = {}) {
  const sorted = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs);
  const out = [];
  let cur = null;
  for (const f of sorted) {
    const day = shootingDay(f.mtimeMs);
    if (!cur || cur.date !== day || f.mtimeMs - cur.last > gapMinutes * 60000) {
      cur = { date: day, files: [], bytes: 0, counts: {}, first: f.mtimeMs, last: f.mtimeMs };
      out.push(cur);
    }
    cur.files.push(f);
    cur.bytes += f.size;
    cur.counts[f.kind] = (cur.counts[f.kind] || 0) + 1;
    cur.last = f.mtimeMs;
  }
  const perDay = {};
  for (const g of out) {
    perDay[g.date] = (perDay[g.date] || 0) + 1;
    g.key = `${g.date}#${perDay[g.date]}`;
    g.photos = MEDIA_SHOWN.reduce((n, k) => n + (g.counts[k] || 0), 0);
  }
  for (const g of out) g.ofDay = perDay[g.date];
  return out;
}

// Jobs that could be this day's shoot: shot that day first, then a day either side.
export function jobsForDay(store, date) {
  const jobs = store.list('jobs').filter((j) => j.stage !== 'lost' && j.shoot_date);
  const exact = jobs.filter((j) => j.shoot_date === date);
  const near = jobs.filter((j) => j.shoot_date === addDays(date, -1) || j.shoot_date === addDays(date, 1));
  return { exact, near, best: exact.length === 1 ? exact[0] : null };
}

// Which session is which shoot (Map key -> jobId). Only shoots on that very day. With a start time,
// sessions overlapping the booked hours (an hour either side, more after); without one, the day's
// biggest session. Anything else (a walk before the shoot) is left for you to place.
export function matchSessions(store, sessions) {
  const out = new Map();
  const byDay = {};
  for (const s of sessions) (byDay[s.date] = byDay[s.date] || []).push(s);
  for (const [date, list] of Object.entries(byDay)) {
    const { exact } = jobsForDay(store, date);
    const timed = exact.filter((j) => /^\d{1,2}:\d{2}/.test(j.start_time || ''));
    for (const j of timed) {
      const start = localDateTime(date, j.start_time).getTime();
      const from = start - 60 * 60000, to = start + ((j.coverage_minutes || 120) + 90) * 60000;
      for (const s of list) if (!out.has(s.key) && s.last >= from && s.first <= to) out.set(s.key, j.id);
    }
    const untimed = exact.filter((j) => !timed.includes(j));
    const free = list.filter((s) => !out.has(s.key));
    if (untimed.length === 1 && free.length) out.set(free.reduce((a, b) => (b.files.length > a.files.length ? b : a)).key, untimed[0].id);
  }
  return out;
}

export async function scanSource(ctx, path) {
  const files = await ctx.host.photos.scan(path);
  return { files, sessions: groupSessions(files) };
}

const compact = (s) => safeName(s, 'Client').replace(/\s+/g, '');

export function fileName(store, prefs, job, f) {
  if (!prefs.rename || !job) return f.name;
  const client = store.get('clients', job.client_id);
  const ext = (/\.[^.]+$/.exec(f.name) || [''])[0];
  const original = f.name.slice(0, f.name.length - ext.length);
  const date = shootingDay(f.mtimeMs);
  const name = String(prefs.renamePattern || '{date}_{client}_{original}').replace(/\{(\w+)\}/g, (m, k) => ({
    date, client: compact(client ? client.name : 'Client'), first: compact(firstName(client && client.name)),
    type: compact(job.title || typeLabel(job.type)), original,
  })[k] ?? m);
  return safeName(name, original) + ext;
}

// What to copy where. sessions: [{ key, date, files, jobId, subfolder }], where jobId is a job,
// PERSONAL, or empty (stays on the card); options override the saved prefs.
export async function buildPlan(ctx, sessions, options = {}) {
  const { store, host } = ctx;
  const prefs = { ...getPhotoPrefs(store), ...options };
  const lib = library(ctx);
  if (!lib) throw new Error('Set up your photo library first (Settings → Photos).');
  const items = [];
  let excluded = 0;
  const groups = {};
  const folderOf = {};
  for (const d of sessions) {
    const personal = d.jobId === PERSONAL;
    if (!d.jobId || (personal && !lib.personal)) { excluded += d.files.length; continue; }
    let job = null, dir, backupDir = null, g;
    const sub = safeName(d.subfolder || '', '').trim();
    if (personal) {
      dir = joinPath(personalDir(ctx, d.date), sub);
      g = groups[PERSONAL] = groups[PERSONAL] || { jobId: PERSONAL, personal: true, files: 0, bytes: 0, newFiles: 0, newBytes: 0, dirs: [] };
      if (!g.dirs.includes(personalDir(ctx, d.date))) g.dirs.push(personalDir(ctx, d.date));
    } else {
      job = store.get('jobs', d.jobId);
      if (!job) { excluded += d.files.length; continue; }
      if (!folderOf[job.id]) folderOf[job.id] = job.photo_folder || (await findExisting(ctx, job)) || (await nextFolder(ctx, job));
      const p = foldersFor(ctx, folderOf[job.id]);
      dir = joinPath(p.raws, sub);
      backupDir = p.backup ? joinPath(p.backup, sub) : null;
      g = groups[job.id] = groups[job.id] || { jobId: job.id, files: 0, bytes: 0, newFiles: 0, newBytes: 0, rel: p.rel, raws: p.raws, edits: p.edits, deliver: p.deliver, abs: p.abs };
    }
    const rawStems = new Set(d.files.filter((f) => f.kind === 'raw').map(stemKey));
    for (const f of d.files) {
      if (!prefs.videos && f.kind === 'video') { excluded++; continue; }
      if (prefs.skipJpegWithRaw && (f.kind === 'jpeg' || f.kind === 'heif') && rawStems.has(stemKey(f))) { excluded++; continue; }
      const name = fileName(store, prefs, job, f);
      const dests = [joinPath(dir, name)];
      if (backupDir) dests.push(joinPath(backupDir, name));
      items.push({ src: f.path, dests, size: f.size, kind: f.kind, jobId: g.jobId, dir, name, day: d.key || d.date });
      g.files++;
      g.bytes += f.size;
    }
  }
  // what's already there (same name and size = imported before)
  const listings = new Map();
  for (const it of items) {
    if (!listings.has(it.dir)) {
      const l = await host.photos.list(it.dir).catch(() => ({ entries: [] }));
      listings.set(it.dir, new Map((l.entries || []).map((e) => [e.name, e.size])));
    }
    it.already = listings.get(it.dir).get(it.name) === it.size;
    if (!it.already) { groups[it.jobId].newFiles++; groups[it.jobId].newBytes += it.size * it.dests.length; }
  }
  const newItems = items.filter((i) => !i.already);
  return {
    items, perJob: Object.values(groups), excluded,
    bytes: items.reduce((n, i) => n + i.size, 0),
    newFiles: newItems.length, newBytes: newItems.reduce((n, i) => n + i.size * i.dests.length, 0),
    backup: !!lib.backup,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Copy, then update the jobs. onProgress(status) gets { doneFiles, totalFiles, doneBytes, totalBytes, current, ... }.
export async function runImport(ctx, plan, { source = 'memory card', onProgress, pollMs = 400, signal, options = {} } = {}) {
  const { store, host } = ctx;
  const prefs = { ...getPhotoPrefs(store), ...options };
  const st = await requireReachable(ctx);
  for (const pj of plan.perJob) if (!pj.personal) await ensureJobFolders(ctx, store.get('jobs', pj.jobId), { status: st, rel: pj.rel });
  const started = Date.now();
  const id = await host.photos.copyStart(plan.items.map((i) => ({ src: i.src, dests: i.dests })), { verify: prefs.verify });
  if (signal) signal.onCancel = () => host.photos.copyCancel(id);
  let s;
  for (;;) {
    s = await host.photos.copyStatus(id);
    if (onProgress) onProgress(s);
    if (s.state !== 'running') break;
    await sleep(pollMs);
  }
  const bySrc = new Map((s.results || []).map((r) => [r.src, r.dests]));
  const errors = [];
  const summary = { copied: 0, skipped: 0, errors, bytes: 0, jobs: [], cancelled: s.state === 'cancelled', seconds: Math.round((Date.now() - started) / 1000) };
  store.batch(() => {
    for (const pj of plan.perJob) {
      let copied = 0, skipped = 0, bad = 0, bytes = 0;
      for (const it of plan.items.filter((i) => i.jobId === pj.jobId)) {
        const res = bySrc.get(it.src) || [];
        const primary = res[0];
        if (!primary) continue;
        if (primary.status === 'copied') { copied++; bytes += it.size; }
        else if (primary.status === 'skipped') skipped++;
        for (const r of res) if (r.status === 'error') { bad++; errors.push({ file: it.src, dest: r.path, error: r.error }); }
      }
      summary.copied += copied; summary.skipped += skipped; summary.bytes += bytes;
      if (pj.personal) {
        summary.jobs.push({ jobId: PERSONAL, personal: true, name: 'Personal photos', copied, skipped, errors: bad, dir: pj.dirs[0] });
        continue;
      }
      let job = store.get('jobs', pj.jobId);
      const client = store.get('clients', job.client_id);
      store.save('photo_imports', { job_id: job.id, at: nowIso(), source, files: copied + skipped, copied, skipped, errors: bad, bytes, dest: pj.raws });
      if (copied + skipped > 0) {
        job = store.patch('jobs', job.id, { imported_at: job.imported_at || nowIso() });
        if (copied > 0) logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Imported ${copied} file${copied === 1 ? '' : 's'} (${gb(bytes)}) from ${source}${skipped ? `, ${skipped} already there` : ''}${bad ? `, ${bad} failed` : ''}` });
        if (prefs.editingStage && ['booked', 'shot'].includes(job.stage)) job = setStage(store, job, 'editing', { auto: true });
        syncJob(store, job.id);
      }
      summary.jobs.push({ jobId: job.id, name: client ? client.name : 'Client', copied, skipped, errors: bad, folder: pj.abs, raws: pj.raws, edits: pj.edits, deliver: pj.deliver });
    }
  });
  summary.safeToFormat = !summary.cancelled && errors.length === 0 && plan.excluded === 0 && (s.results || []).length === plan.items.length;
  for (const j of summary.jobs) if (!j.personal) await refreshCounts(ctx, store.get('jobs', j.jobId)).catch(() => {});
  return summary;
}

export const gb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`);

// Raws, edits and finished photos on disk for a job; kept on the job so lists don't have to look at the disk.
export async function refreshCounts(ctx, job) {
  const p = jobFolders(ctx, job);
  if (!p) return null;
  const [raws, edits, deliver] = await Promise.all([p.raws, p.edits, p.deliver].map((d) => ctx.host.photos.scan(d).catch(() => [])));
  const count = (list) => list.filter((f) => f.kind !== 'sidecar').length;
  const out = { raws: count(raws), rawBytes: raws.reduce((n, f) => n + f.size, 0), edits: count(edits), deliver: count(deliver) };
  if (job.raw_count !== out.raws || job.edit_count !== out.edits || job.deliver_count !== out.deliver) ctx.store.patch('jobs', job.id, { raw_count: out.raws, edit_count: out.edits, deliver_count: out.deliver });
  return out;
}

export function photoTaskTitle(clientName) {
  return `Import & back up ${firstName(clientName) || 'the'}'s photos`;
}
