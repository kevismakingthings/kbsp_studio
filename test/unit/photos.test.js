import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { syncJob } from '../../src/core/automation.js';
import {
  saveLibrary, library, suggestRoot, autoJobFolders, backfillJobFolders, unlinkedJobs, scanSource, groupSessions, shootingDay,
  buildPlan, runImport, jobFolders, matchSessions, refreshCounts, getPhotoPrefs, setPhotoPrefs, libraryStatus, suggestedRename, renameJobFolder,
  linkFolder, nextFolder, PERSONAL,
} from '../../src/core/photos.js';
import { addDays, today } from '../../src/core/util.js';

// A memory card: DCIM/100CANON with RAW+JPEG pairs, shot on `day` (and one after midnight).
function makeCard(volumes, name, day, { n = 3, prefix = 'IMG_', extra = [], hour = 17 } = {}) {
  const dir = path.join(volumes, name, 'DCIM', '100CANON');
  fs.mkdirSync(dir, { recursive: true });
  const at = (h, m) => { const [y, mo, d] = day.split('-').map(Number); return new Date(y, mo - 1, d, h, m); };
  const files = [];
  for (let i = 1; i <= n; i++) {
    for (const ext of ['CR3', 'JPG']) {
      const f = path.join(dir, `${prefix}${String(i).padStart(4, '0')}.${ext}`);
      fs.writeFileSync(f, Buffer.alloc(ext === 'CR3' ? 3000 + i : 900 + i, i));
      fs.utimesSync(f, at(hour, i), at(hour, i));
      files.push(f);
    }
  }
  for (const e of extra) {
    const f = path.join(dir, e.name);
    fs.writeFileSync(f, Buffer.alloc(e.size || 500, 9));
    fs.utimesSync(f, e.at, e.at);
  }
  fs.writeFileSync(path.join(volumes, name, 'DCIM', '.Spotlight'), 'x');
  return { path: path.join(volumes, name), files };
}

async function setup() {
  const SQL = await loadSql();
  const volumes = tmpDir('kbsp-vols-');
  const host = nodeHost({ volumeDirs: [volumes] });
  const session = new Session(host, SQL);
  await session.start();
  await session.setup({ dataDir: tmpDir() });
  const ctx = { host, store: session.store, config: session.config };
  // the photographer's own layout: <...>/KEV_BOT'S SHOTS!/CLIENTS/2026/5. RODRIGO + SHOKO WEDDING (11.21.26)/RAWS
  const shots = path.join(tmpDir('kbsp-lib-'), 'KEV_BOT.dcim', "KEV_BOT'S SHOTS!");
  const root = path.join(shots, 'CLIENTS');
  fs.mkdirSync(path.join(root, '2026', '4. MAYA FAMILY PICS (12.05.26)', 'RAWS'), { recursive: true });
  fs.mkdirSync(path.join(root, '2026', '5. RODRIGO + SHOKO WEDDING (11.21.26)', 'RAWS'), { recursive: true });
  const personal = path.join(path.dirname(shots), 'PERSONAL');
  return { ctx, host, store: session.store, volumes, root, shots, personal };
}

test('sessions: after midnight counts as the night before; a long break starts a new session', () => {
  assert.equal(shootingDay(new Date(2026, 11, 18, 0, 40).getTime()), '2026-12-17');
  assert.equal(shootingDay(new Date(2026, 11, 18, 4, 0).getTime()), '2026-12-18');
  const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
  const sessions = groupSessions([
    { rel: 'p1.JPG', kind: 'jpeg', size: 5, mtimeMs: at(17, 9) }, // a personal walk in the morning
    { rel: 'p2.JPG', kind: 'jpeg', size: 5, mtimeMs: at(17, 9, 30) },
    { rel: 'a.CR3', kind: 'raw', size: 10, mtimeMs: at(17, 23, 30) }, // the evening shoot, past midnight
    { rel: 'b.CR3', kind: 'raw', size: 10, mtimeMs: at(18, 0, 40) },
    { rel: 'c.MP4', kind: 'video', size: 50, mtimeMs: at(20, 12) },
  ]);
  assert.deepEqual(sessions.map((d) => [d.key, d.files.length, d.photos, d.bytes]), [
    ['2026-12-17#1', 2, 2, 10], ['2026-12-17#2', 2, 2, 20], ['2026-12-20#1', 1, 0, 50],
  ]);
  assert.equal(sessions[0].ofDay, 2);
});

test('library: shoot folders with RAWS/EDITS/DELIVER, personal photos, import, rename', async () => {
  const { ctx, host, store, volumes, root, shots, personal } = await setup();

  // nothing can be written before a library is chosen
  await assert.rejects(() => host.photos.mkdir(path.join(root, 'x')), /Choose your photo library/);
  assert.equal(getPhotoPrefs(store).enabledAt, null);

  // picking the folder above CLIENTS is fine: its CLIENTS folder is used
  await saveLibrary(ctx, { root: shots }, { create: false });
  assert.equal(await suggestRoot(ctx, shots), root);
  // a shoot from before the library
  const rod = store.save('clients', { name: 'Rodrigo Alves', partner_name: 'Shoko Tanaka' });
  const wedding = store.save('jobs', { client_id: rod.id, type: 'wedding', stage: 'delivered', shoot_date: '2026-11-21' });
  await saveLibrary(ctx, { root, personal });
  assert.ok(getPhotoPrefs(store).enabledAt);
  assert.equal((await host.configGet()).photos.root, root, "kept in this computer's config");
  await assert.rejects(() => host.photos.mkdir('/tmp/elsewhere/x'), /only writes inside your photo library/);
  assert.equal(await autoJobFolders(ctx), 0, 'old shoots are left alone');

  // existing folders are found and linked
  assert.equal(unlinkedJobs(store).length, 1);
  assert.deepEqual(await backfillJobFolders(ctx), { linked: 1, created: 0 });
  assert.equal(store.get('jobs', wedding.id).photo_folder, '2026/5. RODRIGO + SHOKO WEDDING (11.21.26)');
  for (const d of ['RAWS', 'EDITS', 'DELIVER']) assert.ok(fs.existsSync(path.join(root, '2026', '5. RODRIGO + SHOKO WEDDING (11.21.26)', d)));

  // a new inquiry gets no folder until it's booked; then the next number in its year
  const shoot = addDays(today(), -1);
  const [yyyy, mm, dd] = shoot.split('-');
  const nathan = store.save('clients', { name: 'Nathan Park', partner_name: 'Emma Lee' });
  const job = store.save('jobs', { client_id: nathan.id, type: 'proposal', stage: 'inquiry', shoot_date: shoot });
  assert.equal(await autoJobFolders(ctx), 0);
  store.patch('jobs', job.id, { stage: 'booked' });
  assert.equal(await autoJobFolders(ctx), 1);
  const folder = `${yyyy}/${yyyy === '2026' ? 6 : 1}. NATHAN + EMMA PROPOSAL (${mm}.${dd}.${yyyy.slice(2)})`;
  assert.equal(store.get('jobs', job.id).photo_folder, folder);
  const p = jobFolders(ctx, store.get('jobs', job.id));
  assert.equal(p.raws, path.join(root, folder, 'RAWS'));
  assert.ok(fs.existsSync(p.edits) && fs.existsSync(p.deliver));
  // "as soon as it has a date"
  setPhotoPrefs(store, { createWhen: 'dated' });
  const lena = store.save('jobs', { client_id: store.save('clients', { name: 'Lena Ortiz' }).id, type: 'graduation', stage: 'inquiry', shoot_date: addDays(today(), 30) });
  assert.equal(await autoJobFolders(ctx), 1);
  assert.match(store.get('jobs', lena.id).photo_folder, /\d+\. LENA GRADUATION \(/);
  setPhotoPrefs(store, { createWhen: 'booked' });

  syncJob(store, job.id);
  const task = store.list('tasks', { where: { auto_key: `import:${job.id}` } })[0];
  assert.equal(task.title, "Import & back up Nathan's photos");

  // a card with a personal walk in the morning and the shoot in the evening
  const card = makeCard(volumes, 'EOS_DIGITAL', shoot, { extra: [
    { name: 'IMG_9001.JPG', size: 800, at: new Date(shoot + 'T09:10:00') },
    { name: 'IMG_9002.JPG', size: 801, at: new Date(shoot + 'T09:20:00') },
    { name: 'MVI_0009.MP4', size: 7000, at: new Date(shoot + 'T17:30:00') },
  ] });
  const vols = await host.photos.volumes();
  assert.deepEqual(vols.map((v) => [v.name, v.hasDcim]), [['EOS_DIGITAL', true]]);
  const { sessions } = await scanSource(ctx, card.path);
  assert.deepEqual(sessions.map((x) => x.files.length), [2, 7], 'the morning is its own session');
  const [walk, shootSession] = sessions;
  assert.deepEqual([...matchSessions(store, sessions)], [[shootSession.key, job.id]], 'the walk is not matched to the shoot');
  store.patch('jobs', job.id, { start_time: '09:00', coverage_minutes: 60 }); // with booked hours, the hours decide
  assert.deepEqual([...matchSessions(store, sessions)], [[walk.key, job.id]]);
  store.patch('jobs', job.id, { start_time: null });

  // personal photos stay on the card; shoot: leave JPEG twins and the video
  shootSession.jobId = job.id;
  const plan = await buildPlan(ctx, sessions, { skipJpegWithRaw: true, videos: false });
  assert.deepEqual([plan.items.length, plan.excluded, plan.newFiles], [3, 6, 3]);
  const progress = [];
  const r1 = await runImport(ctx, plan, { source: 'EOS_DIGITAL', onProgress: (s) => progress.push(s.state), pollMs: 5, options: { skipJpegWithRaw: true, videos: false } });
  assert.deepEqual([r1.copied, r1.skipped, r1.errors.length, r1.safeToFormat], [3, 0, 0, false], 'not safe to format: things stayed behind');
  assert.equal(progress.at(-1), 'done');
  assert.deepEqual(fs.readdirSync(p.raws).sort(), ['IMG_0001.CR3', 'IMG_0002.CR3', 'IMG_0003.CR3']);
  assert.equal(fs.statSync(path.join(p.raws, 'IMG_0001.CR3')).mtimeMs, fs.statSync(card.files[0]).mtimeMs, 'keeps capture times');
  assert.ok(!fs.existsSync(personal), 'nothing personal was copied');

  const j1 = store.get('jobs', job.id);
  assert.equal(j1.stage, 'editing');
  assert.equal(j1.raw_count, 3);
  assert.ok(store.get('tasks', task.id).done_at, 'the import to-do is ticked off');
  assert.ok(store.list('activities', { where: { job_id: job.id } }).some((a) => /Imported 3 files .* from EOS_DIGITAL/.test(a.body)));

  // everything now, the walk into the personal folder: safe to format
  walk.jobId = PERSONAL;
  const plan2 = await buildPlan(ctx, sessions);
  assert.deepEqual([plan2.items.length, plan2.newFiles, plan2.excluded], [9, 6, 0]);
  const r2 = await runImport(ctx, plan2, { source: 'EOS_DIGITAL', pollMs: 5 });
  assert.deepEqual([r2.copied, r2.skipped, r2.safeToFormat], [6, 3, true]);
  assert.equal(fs.readdirSync(p.raws).length, 7);
  const pdir = path.join(personal, yyyy, `${yyyy}-${mm}-${dd}`);
  assert.deepEqual(fs.readdirSync(pdir).sort(), ['IMG_9001.JPG', 'IMG_9002.JPG']);
  assert.ok(r2.jobs.some((x) => x.personal && x.dir === pdir));
  assert.equal(store.list('photo_imports').filter((x) => !x.job_id).length, 0, 'personal imports are not business records');

  // a second shooter's card with the same file names goes in a subfolder; a clash elsewhere gets "-2"
  const card2 = makeCard(volumes, 'SECOND', shoot, { n: 1 });
  const s2 = await scanSource(ctx, card2.path);
  s2.sessions[0].jobId = job.id;
  s2.sessions[0].subfolder = 'Second shooter';
  const r3 = await runImport(ctx, await buildPlan(ctx, s2.sessions), { pollMs: 5 });
  assert.equal(r3.copied, 2);
  assert.deepEqual(fs.readdirSync(path.join(p.raws, 'Second shooter')).sort(), ['IMG_0001.CR3', 'IMG_0001.JPG']);
  const t0 = fs.statSync(card2.files[0]).mtime;
  fs.writeFileSync(card2.files[0], Buffer.alloc(4321, 1)); // a different photo, same name
  fs.utimesSync(card2.files[0], t0, t0);
  const s3 = await scanSource(ctx, card2.path);
  s3.sessions[0].jobId = job.id;
  await runImport(ctx, await buildPlan(ctx, s3.sessions), { pollMs: 5 });
  assert.ok(fs.existsSync(path.join(p.raws, 'IMG_0001-2.CR3')), 'never overwrites a different photo');
  assert.equal(fs.statSync(path.join(p.raws, 'IMG_0001.CR3')).size, 3001);

  // edits and finished photos are counted
  fs.writeFileSync(path.join(p.edits, 'Nathan-0001.tif'), 'x');
  fs.writeFileSync(path.join(p.edits, 'Nathan-0002.tif'), 'x');
  fs.writeFileSync(path.join(p.deliver, 'Nathan-0001.jpg'), 'x');
  const counts = await refreshCounts(ctx, store.get('jobs', job.id));
  assert.deepEqual([counts.edits, counts.deliver], [2, 1]);
  assert.equal(store.get('jobs', job.id).deliver_count, 1);

  // the shoot moved: the folder can follow (same number), photos and all
  assert.equal(await suggestedRename(ctx, store.get('jobs', job.id)), null);
  const moved = addDays(shoot, 3);
  store.patch('jobs', job.id, { shoot_date: moved });
  const to = await suggestedRename(ctx, store.get('jobs', job.id));
  const [y2, m2, d2] = moved.split('-');
  if (y2 === yyyy) {
    assert.equal(to, folder.replace(`(${mm}.${dd}.${yyyy.slice(2)})`, `(${m2}.${d2}.${y2.slice(2)})`));
    await renameJobFolder(ctx, store.get('jobs', job.id), to);
    assert.equal(fs.readdirSync(path.join(root, to, 'RAWS')).length, 9);
    assert.ok(!fs.existsSync(path.join(root, folder)));
  }
  // "keep this name" stops the suggestion
  store.patch('jobs', job.id, { shoot_date: addDays(moved, 1) });
  const again = await suggestedRename(ctx, store.get('jobs', job.id));
  store.patch('jobs', job.id, { photo_folder_keep: again });
  assert.equal(await suggestedRename(ctx, store.get('jobs', job.id)), null);

  // linking a folder by hand: only inside the library
  await assert.rejects(() => linkFolder(ctx, store.get('jobs', lena.id), '/tmp/somewhere'), /inside your photo library/);
  await linkFolder(ctx, store.get('jobs', lena.id), path.join(root, '2026', '4. MAYA FAMILY PICS (12.05.26)'));
  assert.equal(store.get('jobs', lena.id).photo_folder, '2026/4. MAYA FAMILY PICS (12.05.26)');

  // eject
  await host.photos.eject(card.path);
  assert.deepEqual((await host.photos.volumes()).map((v) => v.name), ['SECOND']);
});

test('library: folder found by date and name, renaming files, backup copy, not enough space, library missing', async () => {
  const { ctx, host, store, volumes, root } = await setup();
  const backup = path.join(tmpDir('kbsp-backup-'), 'Backup');
  await saveLibrary(ctx, { root, backup });
  // relative to today: autoJobFolders skips shoots more than a week before the library was set up
  const shoot = addDays(today(), -3);
  const [yyyy, mm, dd] = shoot.split('-');
  const maya = `${yyyy}/4. MAYA FAMILY PICS (${mm}.${dd}.${yyyy.slice(2)})`;
  fs.rmSync(path.join(root, '2026', '4. MAYA FAMILY PICS (12.05.26)'), { recursive: true });
  fs.mkdirSync(path.join(root, maya, 'RAWS'), { recursive: true });
  const client = store.save('clients', { name: 'Maya Rivera' });
  const job = store.save('jobs', { client_id: client.id, type: 'family', stage: 'booked', shoot_date: shoot });
  // "4. MAYA FAMILY PICS (...)" isn't exactly the pattern, but it has her name and the date
  await autoJobFolders(ctx);
  assert.equal(store.get('jobs', job.id).photo_folder, maya);
  assert.equal(await nextFolder(ctx, { client_id: client.id, type: 'engagement', shoot_date: shoot }),
    `${yyyy}/${yyyy === '2026' ? 6 : 5}. MAYA ENGAGEMENT (${mm}.${dd}.${yyyy.slice(2)})`);
  const card = makeCard(volumes, 'CARD', shoot, { n: 1 });
  const { sessions } = await scanSource(ctx, card.path);
  sessions[0].jobId = job.id;
  sessions.push({ key: 'x', date: shoot, files: [], jobId: PERSONAL }); // no personal folder set: nothing happens

  setPhotoPrefs(store, { rename: true });
  const plan = await buildPlan(ctx, sessions);
  assert.deepEqual(plan.items.map((i) => path.basename(i.dests[0])), [`${shoot}_MayaRivera_IMG_0001.CR3`, `${shoot}_MayaRivera_IMG_0001.JPG`]);
  assert.equal(plan.items[0].dests[1], path.join(backup, maya, 'RAWS', `${shoot}_MayaRivera_IMG_0001.CR3`));

  host.commands.photo.freeBytes = 1000;
  await assert.rejects(() => runImport(ctx, plan, { pollMs: 5 }), /Not enough space/);
  host.commands.photo.freeBytes = null;
  const r = await runImport(ctx, plan, { pollMs: 5 });
  assert.equal(r.copied, 2);
  assert.ok(fs.existsSync(path.join(backup, maya, 'RAWS', `${shoot}_MayaRivera_IMG_0001.JPG`)));

  // the library's drive isn't there: nothing is created in its place
  fs.renameSync(root, root + '-away');
  assert.equal((await libraryStatus(ctx)).reachable, false);
  store.save('jobs', { client_id: client.id, type: 'family', stage: 'booked', shoot_date: addDays(today(), 10) });
  assert.equal(await autoJobFolders(ctx), 0);
  await assert.rejects(() => runImport(ctx, plan, { pollMs: 5 }), /isn't reachable/);
  assert.ok(!fs.existsSync(root));
});
