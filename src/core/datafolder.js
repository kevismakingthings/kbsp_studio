// The data folder holds everything shared between computers:
//   studio.db      the database
//   studio.lock    which computer has the app open right now
//   Clients/...    contracts, signed PDFs, receipts, attachments
//   Backups/       daily database copies (last 30 kept)
// Point it at a Dropbox / Syncthing / Google Drive folder to use the app on the Mac and on
// Ubuntu, one at a time.
import { DB_FILE } from './store.js';
import { safeName, ymd, localDate } from './util.js';
import { typeLabel } from './schema.js';

export const LOCK_FILE = 'studio.lock';
export const LOCK_STALE_MS = 3 * 60 * 1000;
export const HEARTBEAT_MS = 60 * 1000;

// ---------- lock ----------
export async function readLock(host) {
  try { return JSON.parse(await host.readText(LOCK_FILE)); } catch { return null; }
}

// me = { hostname, device, session }
// Returns the other computer's lock if it looks active, else null.
export async function otherActiveLock(host, me, now = Date.now()) {
  const lock = await readLock(host);
  if (!lock) return null;
  if (lock.session === me.session) return null;
  // Same computer: only one copy of the app can run, so this is left over from a crash.
  if (lock.hostname === me.hostname) return null;
  const age = now - new Date(lock.heartbeat || 0).getTime();
  return age < LOCK_STALE_MS ? { ...lock, ageMs: age } : null;
}

export async function writeLock(host, me) {
  const t = new Date().toISOString();
  const lock = { hostname: me.hostname, device: me.device, session: me.session, since: t, heartbeat: t };
  await host.writeText(LOCK_FILE, JSON.stringify(lock, null, 2));
  return lock;
}

// Refresh our heartbeat. Returns the other lock if another computer took over the folder.
export async function touchLock(host, me) {
  const lock = await readLock(host);
  if (lock && lock.session !== me.session) return lock;
  const t = new Date().toISOString();
  const next = { hostname: me.hostname, device: me.device, session: me.session, since: (lock && lock.since) || t, heartbeat: t };
  await host.writeText(LOCK_FILE, JSON.stringify(next, null, 2));
  return null;
}

export async function releaseLock(host, me) {
  const lock = await readLock(host);
  if (lock && lock.session === me.session) await host.remove(LOCK_FILE).catch(() => {});
}

// ---------- copies made by sync apps when both computers changed the file ----------
export function isConflictName(n) {
  return n !== DB_FILE && /^studio/i.test(n) && /\.db$/i.test(n) &&
    /(conflict|conflicted|\(\d+\)|sync-conflict|copy)/i.test(n);
}

export async function findConflicts(host) {
  return (await host.list('')).filter((e) => !e.isDir && isConflictName(e.name)).map((e) => e.name);
}

// ---------- backups ----------
const BACKUP_RE = /^studio-\d{4}-\d{2}-\d{2}\.db$/;

export async function dailyBackup(host, keep = 30, day = ymd(new Date())) {
  if (!(await host.stat(DB_FILE)).exists) return null;
  const dest = `Backups/studio-${day}.db`;
  if (!(await host.stat(dest)).exists) await host.copy(DB_FILE, dest);
  const daily = (await host.list('Backups')).map((e) => e.name).filter((n) => BACKUP_RE.test(n)).sort();
  for (const old of daily.slice(0, Math.max(0, daily.length - keep))) await host.remove(`Backups/${old}`);
  return dest;
}

export async function backupNow(host, label = 'manual') {
  const stamp = new Date().toISOString().replace(/[:]/g, '-').slice(0, 19);
  const dest = `Backups/studio-${stamp}-${label}.db`;
  await host.copy(DB_FILE, dest);
  return dest;
}

export async function listBackups(host) {
  return (await host.list('Backups'))
    .filter((e) => !e.isDir && e.name.endsWith('.db'))
    .sort((a, b) => b.name.localeCompare(a.name))
    .map((e) => ({ name: e.name, size: e.size, path: `Backups/${e.name}`, mtimeMs: e.mtimeMs }));
}

// ---------- documents ----------
// Folder for one job: Clients/<Client>/<YYYY-MM-DD Type>
export function jobFolder(client, job) {
  const date = (job && job.shoot_date) || localDate(job && job.created_at) || 'undated';
  const kind = (job && (job.title || typeLabel(job.type))) || 'Shoot';
  return `Clients/${safeName(client && client.name, 'Client')}/${safeName(`${date} ${kind}`)}`;
}

export async function writeDoc(host, relDir, fileName, bytes) {
  const rel = `${relDir}/${safeName(fileName, 'document')}`;
  await host.write(rel, bytes, { atomic: true });
  return rel;
}

// Pick a name that doesn't exist yet: "signed.pdf", "signed (2).pdf", ...
export async function uniqueName(host, relDir, fileName) {
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  for (let i = 1; i < 1000; i++) {
    const name = i === 1 ? fileName : `${base} (${i})${ext}`;
    if (!(await host.stat(`${relDir}/${name}`)).exists) return name;
  }
  return `${base}-${Date.now()}${ext}`;
}
