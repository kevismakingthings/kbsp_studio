// Photo library: settings, importing from a memory card, and the photo folders on job/client pages.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FolderOpen, HardDriveDownload, X } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Check, Empty, Field, Modal, Pill, Select, cx, useUi } from '../components/ui.jsx';
import { GuideLink } from './Help.jsx';
import { QuickInquiry } from './QuickInquiry.jsx';
import { typeLabel } from '../core/schema.js';
import { fmtAgo, fmtDay, today } from '../core/util.js';
import {
  library, saveLibrary, forgetLibrary, guessSubfolders, libraryStatus, getPhotoPrefs, setPhotoPrefs, backfillClientFolders,
  findCards, scanSource, jobsForDay, buildPlan, runImport, jobPaths, clientPaths, ensureJobFolders, ensureClientFolders,
  refreshCounts, gb, joinPath,
} from '../core/photos.js';

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const shortPath = (lib, p) => (lib && p && p.startsWith(lib.root + '/') ? p.slice(lib.root.length + 1) : p);

// ---------------------------------------------------------------- settings
export function PhotoSettings() {
  const store = useStore(['settings', 'clients']);
  const { ctx, host } = useApp();
  const { run, toast } = useUi();
  const [lib, setLib] = useState(() => library(ctx));
  const [form, setForm] = useState(() => ({ root: '', raws: 'Raws', edits: 'Edits', backup: '', ...(library(ctx) || {}) }));
  const [dirs, setDirs] = useState([]);
  const [status, setStatus] = useState(null);
  const prefs = getPhotoPrefs(store);
  const setPref = (k) => (v) => setPhotoPrefs(store, { [k]: v });
  const refresh = () => libraryStatus(ctx).then(setStatus).catch(() => setStatus(null));
  useEffect(() => { refresh(); if (form.root) guessSubfolders(ctx, form.root).then((g) => setDirs(g.dirs)).catch(() => {}); }, []); // eslint-disable-line

  const choose = () => run(async () => {
    const root = await host.pickFolder({ title: 'Your photo library (the Syncthing folder with your raws and edits)' });
    if (!root) return null;
    await saveLibrary(ctx, { ...form, root }, { create: false });
    const g = await guessSubfolders(ctx, root);
    setDirs(g.dirs);
    setForm((f) => ({ ...f, root, raws: g.raws, edits: g.edits }));
    return null;
  });
  const chooseBackup = () => run(async () => {
    const b = await host.pickFolder({ title: 'Backup copy (another drive)' });
    if (b) setForm((f) => ({ ...f, backup: b }));
  });
  const save = () => run(async () => {
    const l = await saveLibrary(ctx, form);
    setLib(l);
    await refresh();
  }, 'Photo library saved');
  const unclaimed = store.list('clients').filter((c) => !c.photos_dir && !c.archived_at).length;
  const dirty = !lib || ['root', 'raws', 'edits'].some((k) => (form[k] || '') !== (lib[k] || '')) || (form.backup || '') !== (lib.backup || '');

  return (
    <>
      <Card title={<>Photo library {status ? status.reachable ? <Pill tone="good">Found</Pill> : status.configured ? <Pill tone="bad">Not found</Pill> : <Pill tone="muted">Not set up</Pill> : null}</>}>
        <div className="stack">
          <p>Pick the folder Syncthing keeps in step between your Mac and your PC: the one with your raws and edits folders in it. Each computer has its own copy, so set this up on both. Folder names are shared, so a client's folder is the same everywhere. <GuideLink anchor="photo-library">How it works</GuideLink></p>
          <Field label="Library folder (this computer)" wide>
            <div className="row"><input value={form.root} readOnly placeholder="Choose a folder…" /><Button onClick={choose}><FolderOpen size={15} aria-hidden /> Choose…</Button></div>
          </Field>
          {form.root && (
            <div className="grid2">
              <Field label="Raws folder" hint="Inside the library. Imports go here.">
                <input list="photo-dirs" value={form.raws} onChange={(e) => setForm((f) => ({ ...f, raws: e.target.value }))} />
              </Field>
              <Field label="Edits folder" hint="Export your edits here.">
                <input list="photo-dirs" value={form.edits} onChange={(e) => setForm((f) => ({ ...f, edits: e.target.value }))} />
              </Field>
              <datalist id="photo-dirs">{dirs.map((d) => <option key={d} value={d} />)}</datalist>
            </div>
          )}
          <Field label="Backup copy (optional)" hint="A second copy of every import, ideally on another drive. Leave empty to skip." wide>
            <div className="row">
              <input value={form.backup || ''} readOnly placeholder="No backup copy" />
              <Button onClick={chooseBackup}>Choose…</Button>
              {form.backup && <Button kind="ghost" onClick={() => setForm((f) => ({ ...f, backup: '' }))}>Clear</Button>}
            </div>
          </Field>
          <div className="row">
            <Button kind="primary" disabled={!form.root || !dirty} onClick={save}>Save</Button>
            {lib && <Button kind="ghost" onClick={() => host.photos.open(lib.root).catch((e) => toast(e.message, { error: true }))}>Open library</Button>}
            {lib && <Button kind="ghost-danger" onClick={() => run(async () => { await forgetLibrary(ctx); setLib(null); setForm({ root: '', raws: 'Raws', edits: 'Edits', backup: '' }); await refresh(); }, 'Photo library removed from this computer (no files touched)')}>Forget on this computer</Button>}
          </div>
          {status?.configured && !status.reachable && <div className="banner banner-danger">The library isn't there right now ({status.lib.root}). Is the drive connected? Nothing is created until it's back.</div>}
          {status?.reachable && status.disk && <p className="hint">{gb(status.disk.freeBytes)} free on that drive · {plural(status.clientDirs.length, 'client folder')}</p>}
        </div>
      </Card>

      {lib && (
        <Card title="Client folders">
          <div className="stack">
            <Check checked={prefs.clientFolders} onChange={setPref('clientFolders')}>Make a raws and an edits folder for each new client</Check>
            <Check checked={prefs.shootFolders} onChange={setPref('shootFolders')}>A folder for each shoot inside the client's folder</Check>
            {prefs.shootFolders && (
              <Field label="Shoot folder name" hint="{date}, {type}, {year}, {month}. Example: 2026-12-17 Proposal">
                <input value={prefs.shootFolderName} onChange={(e) => setPref('shootFolderName')(e.target.value)} />
              </Field>
            )}
            {unclaimed > 0 && (
              <div className="row">
                <Button onClick={() => run(async () => { const r = await backfillClientFolders(ctx); return r; }, (r) => `Linked ${r.linked} existing folder${r.linked === 1 ? '' : 's'}, made ${r.created}`)}>
                  Make folders for {plural(unclaimed, 'existing client')}
                </Button>
                <span className="hint">Folders that already have the client's name are used as they are.</span>
              </div>
            )}
          </div>
        </Card>
      )}

      {lib && (
        <Card title="Importing">
          <div className="stack">
            <Check checked={prefs.cardPrompt} onChange={setPref('cardPrompt')}>Offer to import when a memory card is connected</Check>
            <Check checked={prefs.verify} onChange={setPref('verify')}>Check every copy against the card (slower, catches bad readers and cables)</Check>
            <Check checked={prefs.ejectWhenDone} onChange={setPref('ejectWhenDone')}>Eject the card when everything on it is safely imported</Check>
            <Check checked={prefs.editingStage} onChange={setPref('editingStage')}>Move the job to Editing after its photos are imported</Check>
            <Check checked={prefs.skipJpegWithRaw} onChange={setPref('skipJpegWithRaw')}>Shooting RAW+JPEG: leave the JPEGs on the card</Check>
            <Check checked={prefs.videos} onChange={setPref('videos')}>Import videos</Check>
            <Check checked={prefs.rename} onChange={setPref('rename')}>Rename files on import</Check>
            {prefs.rename && (
              <Field label="File name" hint="{date}, {client}, {first}, {type}, {original} (the camera's name, which keeps names unique). Example: 2026-12-17_NathanPark_IMG_0412">
                <input value={prefs.renamePattern} onChange={(e) => setPref('renamePattern')(e.target.value)} />
              </Field>
            )}
          </div>
        </Card>
      )}
    </>
  );
}

// ---------------------------------------------------------------- import dialog
const jobLabel = (store, j) => {
  const c = store.get('clients', j.client_id);
  return `${c ? c.name : 'Client'} · ${j.title || typeLabel(j.type)}${j.shoot_date ? ' · ' + fmtDay(j.shoot_date, { weekday: false }) : ''}`;
};

export function ImportPhotos({ onClose, source: initialSource, jobId }) {
  const store = useStore(['jobs', 'clients', 'settings']);
  const { ctx, host, navigate } = useApp();
  const { toast } = useUi();
  const lib = library(ctx);
  const prefs = getPhotoPrefs(store);
  const [cards, setCards] = useState(null);
  const [source, setSource] = useState(initialSource || null);
  const [scan, setScan] = useState(null); // { days } | { error }
  const [opts, setOpts] = useState({ skipJpegWithRaw: prefs.skipJpegWithRaw, videos: prefs.videos, rename: prefs.rename });
  const [plan, setPlan] = useState(null);
  const [disk, setDisk] = useState(null);
  const [phase, setPhase] = useState('pick'); // pick | review | copying | done
  const [progress, setProgress] = useState(null);
  const [result, setResult] = useState(null);
  const [ejected, setEjected] = useState(false);
  const [newClientFor, setNewClientFor] = useState(null);
  const signal = useRef({});
  const started = useRef(0);

  // cards
  useEffect(() => {
    if (source) return undefined;
    let live = true;
    const look = () => findCards(ctx).then((v) => {
      if (!live) return;
      setCards(v);
      const camera = v.filter((x) => x.hasDcim);
      if (camera.length === 1 && cards === null) setSource(camera[0]);
    });
    look();
    const t = setInterval(look, 3000);
    return () => { live = false; clearInterval(t); };
  }, [ctx, source]); // eslint-disable-line

  // scan the source, match days to jobs
  useEffect(() => {
    if (!source) return;
    setScan(null); setPlan(null); setPhase('review');
    scanSource(ctx, source.path).then(({ days }) => {
      for (const d of days) {
        const m = jobsForDay(store, d.date);
        d.jobId = (m.best && m.best.id) || (jobId && store.get('jobs', jobId) ? jobId : null);
        d.subfolder = '';
      }
      setScan({ days });
    }).catch((e) => setScan({ error: e.message }));
  }, [source]); // eslint-disable-line

  // the plan, whenever an assignment or option changes
  const key = scan && scan.days ? JSON.stringify([scan.days.map((d) => [d.jobId, d.subfolder]), opts]) : '';
  useEffect(() => {
    if (!scan || !scan.days) return;
    let live = true;
    buildPlan(ctx, scan.days, opts).then((p) => live && setPlan(p)).catch((e) => live && setPlan({ error: e.message }));
    if (lib) host.photos.disk(lib.root).then((d) => live && setDisk(d)).catch(() => {});
    return () => { live = false; };
  }, [key]); // eslint-disable-line

  const setDay = (i, patch) => setScan((s) => ({ days: s.days.map((d, j) => (j === i ? { ...d, ...patch } : d)) }));
  const isCard = !!(source && cards && cards.some((c) => c.path === source.path));

  const eject = async () => {
    try { await host.photos.eject(source.path); setEjected(true); toast(`${source.name} ejected. You can take the card out.`); }
    catch (e) { toast(e.message, { error: true }); }
  };

  const start = async () => {
    setPhase('copying');
    started.current = Date.now();
    try {
      const r = await runImport(ctx, plan, { source: source.name, onProgress: setProgress, signal: signal.current, options: opts });
      setResult(r);
      setPhase('done');
      const text = r.cancelled ? 'Import stopped.' : `${plural(r.copied, 'file')} imported${r.errors.length ? `, ${r.errors.length} failed` : ''}.${r.safeToFormat ? ' The card can be formatted.' : ''}`;
      if (!document.hasFocus()) host.notify('Photos imported', text).catch?.(() => {});
      if (r.safeToFormat && isCard && prefs.ejectWhenDone) await eject();
    } catch (e) {
      toast(e.message, { error: true });
      setPhase('review');
    }
  };

  const jobs = useMemo(() => store.list('jobs').filter((j) => j.stage !== 'lost').sort((a, b) => (b.shoot_date || '').localeCompare(a.shoot_date || '')), [store]);
  const optionsFor = (d) => {
    const m = jobsForDay(store, d.date);
    const first = [...m.exact, ...m.near];
    const rest = jobs.filter((j) => !first.includes(j) && j.stage !== 'closed').slice(0, 60);
    return [
      ...first.map((j) => [j.id, (m.exact.includes(j) ? '★ ' : '') + jobLabel(store, j)]),
      ...rest.map((j) => [j.id, jobLabel(store, j)]),
      ['__new', '+ New client…'],
    ];
  };

  if (!lib) {
    return (
      <Modal title="Import photos" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <p>Choose your photo library first: the Syncthing folder with your raws and edits.</p>
        <Button kind="primary" onClick={() => { onClose(); navigate('settings', null, { tab: 'photos' }); }}>Set up the photo library</Button>
      </Modal>
    );
  }

  const shortfall = plan && !plan.error && disk && plan.newBytes > disk.freeBytes;
  const footer = (() => {
    if (phase === 'copying') return <Button onClick={() => signal.current.onCancel && signal.current.onCancel()}>Stop</Button>;
    if (phase === 'done') return <>
      {isCard && !ejected && <Button onClick={eject}>Eject {source.name}</Button>}
      <Button kind="primary" onClick={onClose}>Done</Button>
    </>;
    return <>
      <Button onClick={onClose}>Cancel</Button>
      {source && plan && !plan.error && plan.newFiles === 0 && plan.items.length > 0 && isCard && <Button onClick={eject} disabled={ejected}>Eject card</Button>}
      <Button kind="primary" disabled={!plan || !!plan.error || plan.newFiles === 0 || shortfall} onClick={start}>
        <HardDriveDownload size={15} aria-hidden /> {plan && !plan.error && plan.newFiles ? `Import ${plural(plan.newFiles, 'file')}` : 'Import'}
      </Button>
    </>;
  })();

  return (
    <Modal title={source ? `Import from ${source.name}` : 'Import photos'} onClose={phase === 'copying' ? () => {} : onClose} footer={footer} wide>
      {phase !== 'copying' && phase !== 'done' && (
        <div className="import-source">
          {(cards || []).length > 0 && (
            <div className="row wrap">
              {cards.map((c) => (
                <button key={c.path} className={cx('chip', source && source.path === c.path && 'active')} onClick={() => setSource(c)}>
                  <HardDriveDownload size={14} aria-hidden /> {c.name}{c.hasDcim ? '' : ' (no DCIM)'}
                </button>
              ))}
              <Button small kind="ghost" onClick={async () => { const p = await host.photos.pickSource().catch((e) => { toast(e.message, { error: true }); return null; }); if (p) setSource({ path: p, name: p.split('/').pop() }); }}>Another folder…</Button>
            </div>
          )}
          {cards && cards.length === 0 && !source && (
            <Empty>
              Put the memory card in the reader. It shows up here as soon as your computer sees it.{' '}
              <Button small kind="ghost" onClick={async () => { const p = await host.photos.pickSource().catch((e) => { toast(e.message, { error: true }); return null; }); if (p) setSource({ path: p, name: p.split('/').pop() }); }}>Import from a folder instead…</Button>
            </Empty>
          )}
        </div>
      )}

      {phase === 'review' && source && (
        <>
          {!scan && <p className="muted">Reading {source.name}…</p>}
          {scan && scan.error && <div className="banner banner-danger">{scan.error}</div>}
          {scan && scan.days && scan.days.length === 0 && <Empty>No photos or videos on {source.name}.</Empty>}
          {scan && scan.days && scan.days.length > 0 && (
            <>
              <p className="hint">Photos are grouped by the day they were taken (after midnight counts as the night before). Pick the shoot each day belongs to.</p>
              <ol className="import-days">
                {scan.days.map((d, i) => {
                  const items = plan && plan.items ? plan.items.filter((it) => it.day === d.date) : [];
                  const already = items.filter((it) => it.already).length;
                  const job = d.jobId && store.get('jobs', d.jobId);
                  const p = job ? jobPaths(ctx, job) : null;
                  return (
                    <li key={d.date} className={cx('import-day', !d.jobId && 'skip')}>
                      <div className="import-day-head">
                        <b>{fmtDay(d.date)}</b>
                        <span className="muted">{fmtTime(d.first)}–{fmtTime(d.last)}</span>
                        <span>{plural(d.photos, 'photo')}{d.counts.video ? ` · ${plural(d.counts.video, 'video')}` : ''} · {gb(d.bytes)}</span>
                        {already > 0 && <Pill tone={already === items.length ? 'good' : 'muted'}>{already === items.length ? 'Already imported' : `${already} already imported`}</Pill>}
                      </div>
                      <div className="import-day-body">
                        <Select value={d.jobId || ''} placeholder="Don't import this day" aria-label={`Shoot for ${d.date}`} options={optionsFor(d)}
                          onChange={(v) => (v === '__new' ? setNewClientFor(i) : setDay(i, { jobId: v || null }))} />
                        <input className="subfolder" placeholder="Subfolder (optional), e.g. Second shooter" value={d.subfolder} onChange={(e) => setDay(i, { subfolder: e.target.value })} aria-label="Subfolder" />
                      </div>
                      {p && <div className="import-dest">→ {shortPath(lib, joinPath(p.raws, d.subfolder))}{lib.backup ? ' (+ backup copy)' : ''}</div>}
                    </li>
                  );
                })}
              </ol>
              <div className="row wrap import-opts">
                <Check checked={opts.skipJpegWithRaw} onChange={(v) => setOpts((o) => ({ ...o, skipJpegWithRaw: v }))}>Leave JPEG twins of raws on the card</Check>
                <Check checked={opts.videos} onChange={(v) => setOpts((o) => ({ ...o, videos: v }))}>Videos</Check>
                <Check checked={opts.rename} onChange={(v) => setOpts((o) => ({ ...o, rename: v }))}>Rename files</Check>
              </div>
              {plan && plan.error && <div className="banner banner-danger">{plan.error}</div>}
              {plan && !plan.error && (
                <p className={cx('import-summary', shortfall && 'bad')}>
                  {plan.newFiles === 0 && plan.items.length > 0
                    ? `Everything here is already in your library.${plan.excluded ? ` (${plural(plan.excluded, 'file')} left out.)` : ' The card can be formatted.'}`
                    : `${plural(plan.newFiles, 'new file')}, ${gb(plan.newBytes)}${plan.backup ? ' including the backup copy' : ''}${plan.items.length - plan.newFiles ? ` · ${plan.items.length - plan.newFiles} already there` : ''}${plan.excluded ? ` · ${plural(plan.excluded, 'file')} left on the card` : ''}${disk ? ` · ${gb(disk.freeBytes)} free` : ''}`}
                  {shortfall ? ' Not enough space in the library.' : ''}
                </p>
              )}
            </>
          )}
        </>
      )}

      {phase === 'copying' && <CopyProgress progress={progress} startedAt={started.current} />}

      {phase === 'done' && result && (
        <div className="stack">
          <p className="import-done">
            {result.cancelled ? 'Stopped. ' : '✓ '}
            {plural(result.copied, 'file')} copied ({gb(result.bytes)}){result.skipped ? `, ${result.skipped} already there` : ''} in {result.seconds < 90 ? `${result.seconds}s` : `${Math.round(result.seconds / 60)} min`}.
          </p>
          {result.safeToFormat
            ? <div className="banner banner-good">Everything on {source.name} is in your library{prefs.verify ? ' and checked' : ''}. {ejected ? 'The card is ejected; ' : ''}you can format it in the camera.</div>
            : <div className="banner">Don't format {source.name} yet: {result.errors.length ? `${plural(result.errors.length, 'file')} didn't copy` : result.cancelled ? 'the import was stopped' : 'some files were left on it'}.</div>}
          {result.errors.length > 0 && (
            <details open><summary>Problems</summary><ul className="import-errors">{result.errors.slice(0, 50).map((e) => <li key={e.file + e.dest}><code>{e.file.split('/').pop()}</code>: {e.error}</li>)}</ul></details>
          )}
          {result.jobs.map((j) => (
            <div key={j.jobId} className="row import-job">
              <b>{j.name}</b><span className="muted">{plural(j.copied + j.skipped, 'file')}</span>
              <Button small onClick={() => host.photos.open(j.raws).catch((e) => toast(e.message, { error: true }))}>Open raws</Button>
              <Button small kind="ghost" onClick={() => host.photos.open(j.edits).catch((e) => toast(e.message, { error: true }))}>Open edits</Button>
              <Button small kind="ghost" onClick={() => { onClose(); navigate('job', j.jobId); }}>Go to job</Button>
            </div>
          ))}
        </div>
      )}

      {newClientFor != null && scan && scan.days[newClientFor] && (
        <QuickInquiry
          initial={{ date: scan.days[newClientFor].date, source: 'Other' }}
          onClose={() => setNewClientFor(null)}
          onCreated={(c, j) => { store.patch('jobs', j.id, { stage: 'shot', tentative: 0 }); setDay(newClientFor, { jobId: j.id }); setNewClientFor(null); }}
        />
      )}
    </Modal>
  );
}

function CopyProgress({ progress, startedAt }) {
  if (!progress) return <p className="muted">Starting…</p>;
  const frac = progress.totalBytes ? progress.doneBytes / progress.totalBytes : 0;
  const secs = (Date.now() - startedAt) / 1000;
  const speed = secs > 1 ? progress.doneBytes / secs : 0;
  const left = speed > 0 ? (progress.totalBytes - progress.doneBytes) / speed : null;
  return (
    <div className="stack">
      <div className="progress" role="progressbar" aria-valuenow={Math.round(frac * 100)} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${Math.round(frac * 100)}%` }} /></div>
      <p className="import-stats">
        {progress.doneFiles.toLocaleString()} of {plural(progress.totalFiles, 'file')} · {gb(progress.doneBytes)} of {gb(progress.totalBytes)}
        {speed > 0 && ` · ${(speed / 1e6).toFixed(0)} MB/s`}{left != null && left > 5 ? ` · about ${left < 90 ? Math.round(left) + 's' : Math.round(left / 60) + ' min'} left` : ''}
      </p>
      {progress.current && <p className="muted small">{progress.current.split('/').slice(-2).join('/')}</p>}
      <p className="hint">You can keep working while this runs. Don't take the card out.</p>
    </div>
  );
}

// ---------------------------------------------------------------- job + client pages
export function JobPhotos({ job }) {
  const store = useStore(['jobs', 'clients', 'photo_imports', 'settings']);
  const { ctx, host, navigate, openImport } = useApp();
  const { run, toast } = useUi();
  const lib = library(ctx);
  const [counts, setCounts] = useState(null);
  useEffect(() => {
    let live = true;
    if (lib && job.photos_dir != null) refreshCounts(ctx, job).then((c) => live && setCounts(c)).catch(() => {});
    return () => { live = false; };
  }, [job.id, job.photos_dir, job.imported_at]); // eslint-disable-line
  if (!lib) {
    if (!getPhotoPrefs(store).enabledAt) return null;
    return <Card title="Photos"><p className="hint">The photo library isn't set up on this computer. <Button small kind="ghost" onClick={() => navigate('settings', null, { tab: 'photos' })}>Set it up</Button></p></Card>;
  }
  const p = jobPaths(ctx, job);
  const last = store.list('photo_imports', { where: { job_id: job.id }, order: 'at desc', limit: 1 })[0];
  const open = (which) => run(async () => { await ensureJobFolders(ctx, store.get('jobs', job.id)); await host.photos.open(jobPaths(ctx, store.get('jobs', job.id))[which]); });
  const shotNotImported = job.shoot_date && job.shoot_date <= today() && !job.imported_at && !['lost', 'inquiry', 'quoted'].includes(job.stage);
  return (
    <Card title="Photos" actions={<Button small kind={shotNotImported ? 'primary' : undefined} onClick={() => openImport({ jobId: job.id })}><HardDriveDownload size={14} aria-hidden /> Import…</Button>}>
      <div className="stack">
        <div className="photo-counts">
          <div><b>{counts ? counts.raws.toLocaleString() : job.raw_count ?? '-'}</b><span>raws{counts && counts.rawBytes ? ` · ${gb(counts.rawBytes)}` : ''}</span></div>
          <div><b>{counts ? counts.edits.toLocaleString() : job.edit_count ?? '-'}</b><span>edits</span></div>
        </div>
        <p className="hint mono-path" title={p.raws}>{shortPath(lib, p.raws)}</p>
        {last ? <p className="hint">Last import {fmtAgo(last.at)} from {last.source}: {plural(last.copied, 'file')}{last.errors ? `, ${last.errors} failed` : ''}.</p>
          : shotNotImported ? <p className="hint warn-text">Not imported yet.</p> : null}
        <div className="row">
          <Button small onClick={() => open('raws')}><FolderOpen size={14} aria-hidden /> Raws</Button>
          <Button small onClick={() => open('edits')}><FolderOpen size={14} aria-hidden /> Edits</Button>
          {counts && <Button small kind="ghost" onClick={() => refreshCounts(ctx, store.get('jobs', job.id)).then(setCounts).catch((e) => toast(e.message, { error: true }))}>Recount</Button>}
        </div>
      </div>
    </Card>
  );
}

export function ClientPhotoButtons({ client }) {
  const { ctx, host } = useApp();
  const { run } = useUi();
  if (!library(ctx)) return null;
  const open = (which) => run(async () => { await ensureClientFolders(ctx, client); await host.photos.open(clientPaths(ctx, client)[which]); });
  return (
    <>
      <Button small kind="ghost" onClick={() => open('raws')} title={clientPaths(ctx, client).raws}><FolderOpen size={14} aria-hidden /> Raws</Button>
      <Button small kind="ghost" onClick={() => open('edits')} title={clientPaths(ctx, client).edits}><FolderOpen size={14} aria-hidden /> Edits</Button>
    </>
  );
}

// ---------------------------------------------------------------- "a card was connected"
// (used by the app shell, outside the app context: pass ctx in)
export function useCardWatcher({ ctx, enabled, onCard }) {
  const host = ctx.host;
  const seen = useRef(null);
  useEffect(() => {
    if (!enabled || !host.photos) return undefined;
    let live = true;
    const look = async () => {
      const vols = await findCards(ctx).catch(() => []);
      if (!live) return;
      const now = new Set(vols.map((v) => v.path));
      const first = seen.current === null;
      const fresh = vols.filter((v) => v.hasDcim && (first || !seen.current.has(v.path)));
      seen.current = now;
      if (fresh.length) onCard(fresh[0], { atStart: first });
    };
    look();
    const t = setInterval(look, 4000);
    return () => { live = false; clearInterval(t); };
  }, [enabled]); // eslint-disable-line
}

export function CardBanner({ card, onImport, onDismiss }) {
  return (
    <div className="banner banner-card">
      <HardDriveDownload size={18} aria-hidden />
      <span>Memory card <b>{card.name}</b> connected.</span>
      <Button small kind="primary" onClick={onImport}>Import photos</Button>
      <button className="icon" aria-label="Not now" onClick={onDismiss}><X size={16} /></button>
    </div>
  );
}
