import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { syncJob } from '../../src/core/automation.js';
import {
  saveLibrary, library, guessSubfolders, autoClientFolders, backfillClientFolders, scanSource, groupByDay, shootingDay,
  buildPlan, runImport, jobPaths, refreshCounts, getPhotoPrefs, setPhotoPrefs, libraryStatus,
} from '../../src/core/photos.js';
import { addDays, today } from '../../src/core/util.js';

// A memory card: DCIM/100CANON with RAW+JPEG pairs, shot on `day` (and one after midnight).
function makeCard(volumes, name, day, { n = 3, prefix = 'IMG_', extra = [] } = {}) {
  const dir = path.join(volumes, name, 'DCIM', '100CANON');
  fs.mkdirSync(dir, { recursive: true });
  const at = (h, m) => { const [y, mo, d] = day.split('-').map(Number); return new Date(y, mo - 1, d, h, m); };
  const files = [];
  for (let i = 1; i <= n; i++) {
    for (const ext of ['CR3', 'JPG']) {
      const f = path.join(dir, `${prefix}${String(i).padStart(4, '0')}.${ext}`);
      fs.writeFileSync(f, Buffer.alloc(ext === 'CR3' ? 3000 + i : 900 + i, i));
      fs.utimesSync(f, at(17, i), at(17, i));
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
  const root = path.join(tmpDir('kbsp-lib-'), 'Photos');
  fs.mkdirSync(path.join(root, 'RAW files'), { recursive: true });
  fs.mkdirSync(path.join(root, 'Edited'), { recursive: true });
  fs.mkdirSync(path.join(root, 'RAW files', 'Old Client'), { recursive: true });
  return { ctx, host, store: session.store, volumes, root };
}

test('shooting days: after midnight counts as the night before', () => {
  assert.equal(shootingDay(new Date(2026, 11, 18, 0, 40).getTime()), '2026-12-17');
  assert.equal(shootingDay(new Date(2026, 11, 18, 4, 0).getTime()), '2026-12-18');
  const days = groupByDay([
    { rel: 'a.CR3', kind: 'raw', size: 10, mtimeMs: new Date(2026, 11, 17, 18).getTime() },
    { rel: 'b.CR3', kind: 'raw', size: 10, mtimeMs: new Date(2026, 11, 18, 1).getTime() },
    { rel: 'c.MP4', kind: 'video', size: 50, mtimeMs: new Date(2026, 11, 20, 12).getTime() },
  ]);
  assert.deepEqual(days.map((d) => [d.date, d.files.length, d.photos, d.bytes]), [['2026-12-17', 2, 2, 20], ['2026-12-20', 1, 0, 50]]);
});

test('library: set up, client folders, import a card into the job, verified and idempotent', async () => {
  const { ctx, host, store, volumes, root } = await setup();

  // nothing can be written before a library is chosen
  await assert.rejects(() => host.photos.mkdir(path.join(root, 'x')), /Choose your photo library/);
  assert.equal(getPhotoPrefs(store).enabledAt, null);

  await saveLibrary(ctx, { root }, { create: false });
  assert.ok(!fs.existsSync(path.join(root, 'Raws')), 'choosing the folder alone makes nothing');
  const guess = await guessSubfolders(ctx, root);
  assert.deepEqual([guess.raws, guess.edits], ['RAW files', 'Edited']);
  const before = store.save('clients', { name: 'Old Client' });
  await saveLibrary(ctx, { root, raws: guess.raws, edits: guess.edits });
  assert.equal(library(ctx).raws, 'RAW files');
  assert.ok(getPhotoPrefs(store).enabledAt);
  assert.equal((await host.configGet()).photos.root, root, "kept in this computer's config");
  await assert.rejects(() => host.photos.mkdir('/tmp/elsewhere/x'), /only writes inside your photo library/);

  // a new client gets folders; one from before the library doesn't (until asked)
  const nathan = store.save('clients', { name: 'Nathan Park' });
  assert.equal(await autoClientFolders(ctx), 1);
  assert.ok(fs.existsSync(path.join(root, 'RAW files', 'Nathan Park')));
  assert.ok(fs.existsSync(path.join(root, 'Edited', 'Nathan Park')));
  assert.equal(store.get('clients', before.id).photos_dir, null);
  const bf = await backfillClientFolders(ctx);
  assert.deepEqual(bf, { linked: 1, created: 0 }, 'the existing "Old Client" folder is adopted');
  assert.ok(fs.existsSync(path.join(root, 'Edited', 'Old Client')));
  // a second client with the same name gets its own folder
  const twin = store.save('clients', { name: 'Nathan Park' });
  await autoClientFolders(ctx);
  assert.equal(store.get('clients', twin.id).photos_dir, 'Nathan Park (2)');

  // the shoot
  const shoot = addDays(today(), -1);
  const job = store.save('jobs', { client_id: nathan.id, type: 'proposal', stage: 'booked', shoot_date: shoot });
  syncJob(store, job.id);
  const task = store.list('tasks', { where: { auto_key: `import:${job.id}` } })[0];
  assert.equal(task.title, "Import & back up Nathan's photos");
  assert.equal(task.due_on, shoot);

  const late = new Date(addDays(shoot, 1) + 'T01:15:00'); // after midnight: same shoot
  const card = makeCard(volumes, 'EOS_DIGITAL', shoot, { extra: [{ name: 'MVI_0009.MP4', size: 7000, at: late }] });
  const vols = await host.photos.volumes();
  assert.deepEqual(vols.map((v) => [v.name, v.hasDcim]), [['EOS_DIGITAL', true]]);

  const { days } = await scanSource(ctx, card.path);
  assert.equal(days.length, 1, 'one shooting day, including the 1 am video');
  assert.equal(days[0].files.length, 7);
  days[0].jobId = job.id;

  // skip JPEG twins of raws, leave videos: 3 raws copied
  const plan = await buildPlan(ctx, days, { skipJpegWithRaw: true, videos: false });
  assert.deepEqual([plan.items.length, plan.excluded, plan.newFiles], [3, 4, 3]);
  const p = jobPaths(ctx, job);
  assert.equal(p.raws, path.join(root, 'RAW files', 'Nathan Park', `${shoot} Proposal`));
  const progress = [];
  const r1 = await runImport(ctx, plan, { source: 'EOS_DIGITAL', onProgress: (s) => progress.push(s.state), pollMs: 5, options: { skipJpegWithRaw: true, videos: false } });
  assert.deepEqual([r1.copied, r1.skipped, r1.errors.length, r1.safeToFormat], [3, 0, 0, false], 'not safe to format: JPEGs and the video stayed behind');
  assert.equal(progress.at(-1), 'done');
  const copied = fs.readdirSync(p.raws).sort();
  assert.deepEqual(copied, ['IMG_0001.CR3', 'IMG_0002.CR3', 'IMG_0003.CR3']);
  assert.equal(fs.statSync(path.join(p.raws, 'IMG_0001.CR3')).mtimeMs, fs.statSync(card.files[0]).mtimeMs, 'keeps capture times');
  assert.ok(fs.existsSync(p.edits), 'an edits folder is ready for exports');

  const j1 = store.get('jobs', job.id);
  assert.equal(j1.stage, 'editing');
  assert.ok(j1.imported_at);
  assert.equal(j1.raw_count, 3);
  assert.ok(store.get('tasks', task.id).done_at, 'the import to-do is ticked off');
  assert.ok(store.list('activities', { where: { job_id: job.id } }).some((a) => /Imported 3 files .* from EOS_DIGITAL/.test(a.body)));

  // everything now: the raws are already there (skipped), the rest is copied; safe to format
  const plan2 = await buildPlan(ctx, days);
  assert.deepEqual([plan2.items.length, plan2.newFiles, plan2.excluded], [7, 4, 0]);
  const r2 = await runImport(ctx, plan2, { source: 'EOS_DIGITAL', pollMs: 5 });
  assert.deepEqual([r2.copied, r2.skipped, r2.safeToFormat], [4, 3, true]);
  assert.equal(fs.readdirSync(p.raws).length, 7);

  // a second shooter's card with the same file names goes in a subfolder; a clash elsewhere gets "-2"
  const card2 = makeCard(volumes, 'SECOND', shoot, { n: 1 });
  const s2 = await scanSource(ctx, card2.path);
  s2.days[0].jobId = job.id;
  s2.days[0].subfolder = 'Second shooter';
  const r3 = await runImport(ctx, await buildPlan(ctx, s2.days), { pollMs: 5 });
  assert.equal(r3.copied, 2);
  assert.deepEqual(fs.readdirSync(path.join(p.raws, 'Second shooter')).sort(), ['IMG_0001.CR3', 'IMG_0001.JPG']);
  const t0 = fs.statSync(card2.files[0]).mtime;
  fs.writeFileSync(card2.files[0], Buffer.alloc(4321, 1)); // a different photo, same name
  fs.utimesSync(card2.files[0], t0, t0);
  s2.days[0].subfolder = '';
  const s3 = await scanSource(ctx, card2.path);
  s3.days[0].jobId = job.id;
  await runImport(ctx, await buildPlan(ctx, s3.days), { pollMs: 5 });
  assert.ok(fs.existsSync(path.join(p.raws, 'IMG_0001-2.CR3')), 'never overwrites a different photo');
  assert.equal(fs.statSync(path.join(p.raws, 'IMG_0001.CR3')).size, 3001);

  // edits exported into the edits folder are counted
  fs.writeFileSync(path.join(p.edits, 'Nathan-0001.jpg'), 'x');
  fs.writeFileSync(path.join(p.edits, 'Nathan-0002.jpg'), 'x');
  const counts = await refreshCounts(ctx, store.get('jobs', job.id));
  assert.equal(counts.edits, 2);
  assert.equal(store.get('jobs', job.id).edit_count, 2);

  // eject
  await host.photos.eject(card.path);
  assert.deepEqual((await host.photos.volumes()).map((v) => v.name), ['SECOND']);
});

test('library: renaming, backup copy, not enough space, library missing', async () => {
  const { ctx, host, store, volumes, root } = await setup();
  const backup = path.join(tmpDir('kbsp-backup-'), 'Backup');
  await saveLibrary(ctx, { root, raws: 'RAW files', edits: 'Edited', backup });
  const client = store.save('clients', { name: 'Maya Rivera' });
  const job = store.save('jobs', { client_id: client.id, type: 'family', stage: 'booked', shoot_date: '2026-12-05' });
  const card = makeCard(volumes, 'CARD', '2026-12-05', { n: 1 });
  const { days } = await scanSource(ctx, card.path);
  days[0].jobId = job.id;

  setPhotoPrefs(store, { rename: true, shootFolderName: '{date} {type}' });
  const plan = await buildPlan(ctx, days);
  assert.deepEqual(plan.items.map((i) => path.basename(i.dests[0])), ['2026-12-05_MayaRivera_IMG_0001.CR3', '2026-12-05_MayaRivera_IMG_0001.JPG']);
  assert.equal(plan.items[0].dests[1], path.join(backup, 'RAW files', 'Maya Rivera', '2026-12-05 Family', '2026-12-05_MayaRivera_IMG_0001.CR3'));

  host.commands.photo.freeBytes = 1000;
  await assert.rejects(() => runImport(ctx, plan, { pollMs: 5 }), /Not enough space/);
  host.commands.photo.freeBytes = null;
  const r = await runImport(ctx, plan, { pollMs: 5 });
  assert.equal(r.copied, 2);
  assert.ok(fs.existsSync(path.join(backup, 'RAW files', 'Maya Rivera', '2026-12-05 Family', '2026-12-05_MayaRivera_IMG_0001.JPG')));

  // the library's drive isn't there: nothing is created in its place
  fs.renameSync(root, root + '-away');
  assert.equal((await libraryStatus(ctx)).reachable, false);
  store.save('clients', { name: 'New Person' });
  assert.equal(await autoClientFolders(ctx), 0);
  await assert.rejects(() => runImport(ctx, plan, { pollMs: 5 }), /isn't reachable/);
  assert.ok(!fs.existsSync(root));
});
