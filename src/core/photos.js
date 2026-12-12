// The photo library: a folder on each computer (synced with Syncthing) holding a raws folder and an
// edits folder, with a folder per client inside each, and a folder per shoot inside that:
//
//   <library>/Raws/Nathan Park/2026-12-17 Proposal/IMG_0001.CR3
//   <library>/Edits/Nathan Park/2026-12-17 Proposal/
//
// Where the library is differs between the Mac and the PC, so it's kept in each computer's
// config.json ("photos": { root, raws, edits, backup }). The database only keeps folder NAMES
// (clients.photos_dir, jobs.photos_dir), which are the same on both computers.
//
// Importing: the card's files are grouped by shooting day (photos before 4 am count as the night
// before), each day is matched to the job shot that day, and the files are copied by the native side
// (verified, never overwriting; a file already there with the same size is skipped). Afterwards the
// job is marked imported, moved to Editing, and its to-do "Import photos" is ticked off.
import { safeName, nowIso, today, ymd, addDays, fillTemplate, firstName } from './util.js';
import { typeLabel } from './schema.js';
import { logActivity, setStage, syncJob } from './automation.js';

export const PHOTO_DEFAULTS = {
  enabledAt: null, // when the library was first set up: clients added after this get folders
  clientFolders: true, // make Raws/<client> and Edits/<client> when a client is added
  shootFolders: true, // a folder per shoot inside the client's folder
  shootFolderName: '{date} {type}',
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

export const getPhotoPrefs = (store) => ({ ...PHOTO_DEFAULTS, ...(store.getSetting('photos') || {}) });
export const setPhotoPrefs = (store, patch) => store.setSetting('photos', { ...getPhotoPrefs(store), ...patch });
export const photosEnabled = (store) => !!getPhotoPrefs(store).enabledAt;

export const joinPath = (...parts) => parts.filter((p) => p != null && p !== '').join('/').replace(/\/{2,}/g, '/');

// ---------- the library on this computer ----------
export function library(ctx) {
  const l = ctx.config && ctx.config.photos;
  return l && l.root ? { raws: 'Raws', edits: 'Edits', backup: null, ...l } : null;
}

// create: false just records the folder (so its subfolders can be read) without making anything.
export async function saveLibrary(ctx, { root, raws = 'Raws', edits = 'Edits', backup = null }, { create = true } = {}) {
  const clean = (s) => String(s || '').trim().replace(/\/+$/, '');
  root = clean(root);
  if (!root.startsWith('/')) throw new Error('Choose the photo library folder.');
  if (root.split('/').filter(Boolean).length < 2) throw new Error('Pick a folder inside your home folder or a drive, not the whole disk.');
  const sub = (s, d) => safeName(clean(s) || d, d);
  const lib = { root, raws: sub(raws, 'Raws'), edits: sub(edits, 'Edits'), backup: clean(backup) || null };
  if (lib.backup && (lib.backup === root || lib.backup.startsWith(root + '/'))) throw new Error('The backup copy has to go somewhere outside the library (another drive is best).');
  const cur = await ctx.host.configGet();
  const next = { ...cur, photos: lib };
  await ctx.host.configSet(next);
  if (ctx.config) ctx.config.photos = lib;
  if (!create) return lib;
  await ctx.host.photos.mkdir(joinPath(root, lib.raws));
  await ctx.host.photos.mkdir(joinPath(root, lib.edits));
  if (!photosEnabled(ctx.store)) setPhotoPrefs(ctx.store, { enabledAt: nowIso() });
  return lib;
}

export async function forgetLibrary(ctx) {
  const cur = await ctx.host.configGet();
  delete cur.photos;
  await ctx.host.configSet(cur);
  if (ctx.config) delete ctx.config.photos;
}

// Existing subfolders that look like the raws and edits folders.
export async function guessSubfolders(ctx, root) {
  const { entries } = await ctx.host.photos.list(root).catch(() => ({ entries: [] }));
  const dirs = entries.filter((e) => e.isDir).map((e) => e.name);
  return {
    dirs,
    raws: dirs.find((d) => /^raws?$/i.test(d)) || dirs.find((d) => /raw/i.test(d)) || 'Raws',
    edits: dirs.find((d) => /^edit(s|ed)?$/i.test(d)) || dirs.find((d) => /edit|export|final/i.test(d)) || 'Edits',
  };
}

// Is the library there right now (drive mounted, Syncthing folder present)?
export async function libraryStatus(ctx) {
  const lib = library(ctx);
  if (!lib) return { configured: false };
  const [r, e] = await Promise.all([ctx.host.photos.list(joinPath(lib.root, lib.raws)), ctx.host.photos.list(joinPath(lib.root, lib.edits))].map((p) => p.catch(() => ({ exists: false }))));
  const disk = await ctx.host.photos.disk(lib.root).catch(() => null);
  return { configured: true, lib, reachable: !!(r.exists && e.exists), clientDirs: r.exists ? r.entries.filter((x) => x.isDir).map((x) => x.name) : [], disk };
}

// ---------- folder names ----------
export function clientDirName(store, client) {
  if (client.photos_dir) return client.photos_dir;
  const taken = new Set(store.list('clients').filter((c) => c.id !== client.id && c.photos_dir).map((c) => c.photos_dir.toLowerCase()));
  const base = safeName(client.name, 'Client');
  for (let i = 1; ; i++) {
    const n = i === 1 ? base : `${base} (${i})`;
    if (!taken.has(n.toLowerCase())) return n;
  }
}

export function shootDirName(store, job) {
  if (job.photos_dir != null) return job.photos_dir;
  const prefs = getPhotoPrefs(store);
  if (!prefs.shootFolders) return '';
  const date = job.shoot_date || today();
  return safeName(fillTemplate(prefs.shootFolderName || '{date} {type}', { date, type: job.title || typeLabel(job.type), year: date.slice(0, 4), month: date.slice(0, 7) }).trim(), date);
}

// Absolute folders for a job (whether or not they exist yet).
export function jobPaths(ctx, job) {
  const lib = library(ctx);
  const client = job && ctx.store.get('clients', job.client_id);
  if (!lib || !client) return null;
  const c = clientDirName(ctx.store, client), s = shootDirName(ctx.store, job);
  return {
    raws: joinPath(lib.root, lib.raws, c, s), edits: joinPath(lib.root, lib.edits, c, s),
    backup: lib.backup ? joinPath(lib.backup, lib.raws, c, s) : null, clientDir: c, shootDir: s,
  };
}

export function clientPaths(ctx, client) {
  const lib = library(ctx);
  if (!lib || !client) return null;
  const c = clientDirName(ctx.store, client);
  return { raws: joinPath(lib.root, lib.raws, c), edits: joinPath(lib.root, lib.edits, c), clientDir: c };
}

async function requireReachable(ctx) {
  const st = await libraryStatus(ctx);
  if (!st.configured) throw new Error('Set up your photo library first (Settings → Photos).');
  if (!st.reachable) throw new Error(`Your photo library isn't reachable at ${st.lib.root}. Is the drive connected and is Syncthing's folder there?`);
  return st;
}

export async function ensureClientFolders(ctx, client, { status } = {}) {
  const st = status || (await requireReachable(ctx));
  const { store, host } = ctx;
  const name = clientDirName(store, client);
  await host.photos.mkdir(joinPath(st.lib.root, st.lib.raws, name));
  await host.photos.mkdir(joinPath(st.lib.root, st.lib.edits, name));
  if (client.photos_dir !== name) store.patch('clients', client.id, { photos_dir: name });
  return name;
}

export async function ensureJobFolders(ctx, job, { status } = {}) {
  const st = status || (await requireReachable(ctx));
  const client = ctx.store.get('clients', job.client_id);
  await ensureClientFolders(ctx, client, { status: st });
  const p = jobPaths(ctx, job);
  await ctx.host.photos.mkdir(p.raws);
  await ctx.host.photos.mkdir(p.edits);
  if (job.photos_dir == null || job.photos_dir !== p.shootDir) ctx.store.patch('jobs', job.id, { photos_dir: p.shootDir });
  return p;
}

// Folders for clients added since the library was set up (runs when clients change).
export async function autoClientFolders(ctx) {
  const prefs = getPhotoPrefs(ctx.store);
  if (!prefs.enabledAt || !prefs.clientFolders || !library(ctx)) return 0;
  const todo = ctx.store.list('clients').filter((c) => !c.photos_dir && !c.archived_at && c.created_at >= prefs.enabledAt);
  if (!todo.length) return 0;
  const st = await libraryStatus(ctx);
  if (!st.reachable) return 0; // never build a fresh tree where the library should be
  for (const c of todo) await ensureClientFolders(ctx, c, { status: st });
  return todo.length;
}

// For clients from before the library: link folders that already have their name, make the rest.
export async function backfillClientFolders(ctx, { create = true } = {}) {
  const st = await requireReachable(ctx);
  const existing = new Map(st.clientDirs.map((d) => [d.toLowerCase(), d]));
  let linked = 0, created = 0;
  for (const c of ctx.store.list('clients').filter((x) => !x.photos_dir && !x.archived_at)) {
    const match = existing.get(safeName(c.name, 'Client').toLowerCase());
    if (match) { ctx.store.patch('clients', c.id, { photos_dir: match }); await ensureClientFolders(ctx, ctx.store.get('clients', c.id), { status: st }); linked++; }
    else if (create) { await ensureClientFolders(ctx, c, { status: st }); created++; }
  }
  return { linked, created };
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

export function groupByDay(files) {
  const days = new Map();
  for (const f of files) {
    const day = shootingDay(f.mtimeMs);
    if (!days.has(day)) days.set(day, { date: day, files: [], bytes: 0, counts: {} });
    const g = days.get(day);
    g.files.push(f);
    g.bytes += f.size;
    g.counts[f.kind] = (g.counts[f.kind] || 0) + 1;
  }
  for (const g of days.values()) {
    g.photos = MEDIA_SHOWN.reduce((n, k) => n + (g.counts[k] || 0), 0);
    g.first = Math.min(...g.files.map((f) => f.mtimeMs));
    g.last = Math.max(...g.files.map((f) => f.mtimeMs));
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// Jobs that could be this day's shoot: shot that day first, then a day either side.
export function jobsForDay(store, date) {
  const jobs = store.list('jobs').filter((j) => j.stage !== 'lost' && j.shoot_date);
  const exact = jobs.filter((j) => j.shoot_date === date);
  const near = jobs.filter((j) => j.shoot_date === addDays(date, -1) || j.shoot_date === addDays(date, 1));
  return { exact, near, best: exact.length === 1 ? exact[0] : null };
}

export async function scanSource(ctx, path) {
  const files = await ctx.host.photos.scan(path);
  return { files, days: groupByDay(files) };
}

const compact = (s) => safeName(s, 'Client').replace(/\s+/g, '');

export function fileName(store, prefs, job, f) {
  if (!prefs.rename) return f.name;
  const client = store.get('clients', job.client_id);
  const ext = (/\.[^.]+$/.exec(f.name) || [''])[0];
  const original = f.name.slice(0, f.name.length - ext.length);
  const date = shootingDay(f.mtimeMs);
  const name = fillTemplate(prefs.renamePattern || '{date}_{client}_{original}', {
    date, client: compact(client ? client.name : 'Client'), first: compact(firstName(client && client.name)),
    type: compact(job.title || typeLabel(job.type)), original,
  });
  return safeName(name, original) + ext;
}

// What to copy where. days: [{ date, files, jobId, subfolder }]; options override the saved prefs.
// Returns { items, perJob, excluded, bytes, newBytes, newFiles }.
export async function buildPlan(ctx, days, options = {}) {
  const { store, host } = ctx;
  const prefs = { ...getPhotoPrefs(store), ...options };
  const lib = library(ctx);
  if (!lib) throw new Error('Set up your photo library first (Settings → Photos).');
  const items = [];
  let excluded = 0;
  const perJob = {};
  for (const d of days) {
    if (!d.jobId) { excluded += d.files.length; continue; }
    const job = store.get('jobs', d.jobId);
    const p = jobPaths(ctx, job);
    const rawStems = new Set(d.files.filter((f) => f.kind === 'raw').map(stemKey));
    for (const f of d.files) {
      if (!prefs.videos && f.kind === 'video') { excluded++; continue; }
      if (prefs.skipJpegWithRaw && (f.kind === 'jpeg' || f.kind === 'heif') && rawStems.has(stemKey(f))) { excluded++; continue; }
      const name = fileName(store, prefs, job, f);
      const sub = safeName(d.subfolder || '', '').trim();
      const dest = joinPath(p.raws, sub, name);
      const dests = [dest];
      if (p.backup) dests.push(joinPath(p.backup, sub, name));
      items.push({ src: f.path, dests, size: f.size, kind: f.kind, jobId: job.id, dir: joinPath(p.raws, sub), name, day: d.date });
      perJob[job.id] = perJob[job.id] || { jobId: job.id, files: 0, bytes: 0, newFiles: 0, newBytes: 0, raws: p.raws, edits: p.edits };
      perJob[job.id].files++;
      perJob[job.id].bytes += f.size;
    }
  }
  // what's already in the library (same name and size = imported before)
  const listings = new Map();
  for (const it of items) {
    if (!listings.has(it.dir)) {
      const l = await host.photos.list(it.dir).catch(() => ({ entries: [] }));
      listings.set(it.dir, new Map(l.entries.map((e) => [e.name, e.size])));
    }
    it.already = listings.get(it.dir).get(it.name) === it.size;
    if (!it.already) { perJob[it.jobId].newFiles++; perJob[it.jobId].newBytes += it.size; }
  }
  const newItems = items.filter((i) => !i.already);
  return {
    items, perJob: Object.values(perJob), excluded,
    bytes: items.reduce((n, i) => n + i.size, 0),
    newFiles: newItems.length, newBytes: newItems.reduce((n, i) => n + i.size, 0) * (lib.backup ? 2 : 1),
    backup: !!lib.backup,
  };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Copy, then update the jobs. onProgress(status) gets { doneFiles, totalFiles, doneBytes, totalBytes, current, ... }.
export async function runImport(ctx, plan, { source = 'memory card', onProgress, pollMs = 400, signal, options = {} } = {}) {
  const { store, host } = ctx;
  const prefs = { ...getPhotoPrefs(store), ...options };
  const st = await requireReachable(ctx);
  for (const pj of plan.perJob) await ensureJobFolders(ctx, store.get('jobs', pj.jobId), { status: st });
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
      let job = store.get('jobs', pj.jobId);
      const client = store.get('clients', job.client_id);
      store.save('photo_imports', { job_id: job.id, at: nowIso(), source, files: copied + skipped, copied, skipped, errors: bad, bytes, dest: pj.raws });
      if (copied + skipped > 0) {
        job = store.patch('jobs', job.id, { imported_at: job.imported_at || nowIso() });
        if (copied > 0) logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Imported ${copied} file${copied === 1 ? '' : 's'} (${gb(bytes)}) from ${source}${skipped ? `, ${skipped} already there` : ''}${bad ? `, ${bad} failed` : ''}` });
        if (prefs.editingStage && ['booked', 'shot'].includes(job.stage)) job = setStage(store, job, 'editing', { auto: true });
        syncJob(store, job.id);
      }
      summary.jobs.push({ jobId: job.id, name: client ? client.name : 'Client', copied, skipped, errors: bad, raws: pj.raws, edits: pj.edits });
    }
  });
  summary.safeToFormat = !summary.cancelled && errors.length === 0 && plan.excluded === 0 && (s.results || []).length === plan.items.length;
  for (const j of summary.jobs) await refreshCounts(ctx, store.get('jobs', j.jobId)).catch(() => {});
  return summary;
}

export const gb = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(0.1, bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB`);

// Raws and edits on disk for a job; kept on the job so lists don't have to look at the disk.
export async function refreshCounts(ctx, job) {
  const p = jobPaths(ctx, job);
  if (!p || !job.photos_dir && job.photos_dir !== '') return null;
  const [raws, edits] = await Promise.all([p.raws, p.edits].map((d) => ctx.host.photos.scan(d).catch(() => [])));
  const count = (list) => list.filter((f) => f.kind !== 'sidecar').length;
  const out = { raws: count(raws), rawBytes: raws.reduce((n, f) => n + f.size, 0), edits: count(edits) };
  if (job.raw_count !== out.raws || job.edit_count !== out.edits) ctx.store.patch('jobs', job.id, { raw_count: out.raws, edit_count: out.edits });
  return out;
}

export function photoTaskTitle(clientName) {
  return `Import & back up ${firstName(clientName) || 'the'}'s photos`;
}
