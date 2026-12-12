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
  library, saveLibrary, forgetLibrary, suggestRoot, libraryStatus, getPhotoPrefs, setPhotoPrefs, backfillJobFolders, unlinkedJobs,
  findCards, scanSource, jobsForDay, matchSessions, buildPlan, runImport, jobFolders, ensureJobFolders, linkFolder, suggestedRename, renameJobFolder,
  refreshCounts, gb, fillPath, personalDir, PERSONAL, PHOTO_DEFAULTS,
} from '../core/photos.js';

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const plural = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const shortPath = (lib, p) => {
  if (!lib || !p) return p;
  for (const r of [lib.root, lib.personal, lib.backup]) if (r && p.startsWith(r + '/')) return p.slice(r.length + 1);
  return p;
};
const SAMPLE = { yyyy: '2026', yy: '26', mm: '11', m: '11', dd: '21', d: '21', date: '2026-11-21', names: 'Rodrigo + Shoko', NAMES: 'RODRIGO + SHOKO', client: 'Rodrigo Alves', CLIENT: 'RODRIGO ALVES', type: 'Wedding', TYPE: 'WEDDING', title: 'Wedding', n: 5 };

// ---------------------------------------------------------------- settings
export function PhotoSettings() {
  const store = useStore(['settings', 'jobs']);
  const { ctx, host } = useApp();
  const { run, toast } = useUi();
  const [lib, setLib] = useState(() => library(ctx));
  const empty = { root: '', backup: '', personal: '' };
  const [form, setForm] = useState(() => ({ ...empty, ...(library(ctx) || {}) }));
  const [status, setStatus] = useState(null);
  const prefs = getPhotoPrefs(store);
  const setPref = (k) => (v) => setPhotoPrefs(store, { [k]: v });
  const refresh = () => libraryStatus(ctx).then(setStatus).catch(() => setStatus(null));
  useEffect(() => { refresh(); }, []); // eslint-disable-line

  const choose = () => run(async () => {
    const picked = await host.pickFolder({ title: 'Your clients folder (synced with Syncthing)' });
    if (!picked) return null;
    await saveLibrary(ctx, { ...form, root: picked }, { create: false });
    const root = await suggestRoot(ctx, picked);
    if (root !== picked) toast(`Using the ${root.split('/').pop()} folder inside it.`);
    setForm((f) => ({ ...f, root }));
    return null;
  });
  const chooseOther = (key, title) => () => run(async () => {
    const b = await host.pickFolder({ title });
    if (b) setForm((f) => ({ ...f, [key]: b }));
  });
  const save = () => run(async () => {
    const l = await saveLibrary(ctx, form);
    setLib(l);
    await refresh();
  }, 'Photo library saved');
  const unlinked = unlinkedJobs(store).length;
  const dirty = !lib || ['root', 'backup', 'personal'].some((k) => (form[k] || '') !== (lib[k] || ''));
  const example = fillPath(prefs.folderPattern, SAMPLE);
  const sub = prefs.subfolders;

  return (
    <>
      <Card title={<>Photo library {status ? status.reachable ? <Pill tone="good">Found</Pill> : status.configured ? <Pill tone="bad">Not found</Pill> : <Pill tone="muted">Not set up</Pill> : null}</>}>
        <div className="stack">
          <p>Pick your clients folder, the one Syncthing keeps in step between your Mac and your PC. Each computer has its own copy, so set this up on both. Folder names are shared, so a shoot's folder is the same everywhere. <GuideLink anchor="photo-library">How it works</GuideLink></p>
          <Field label="Clients folder (this computer)" wide>
            <div className="row"><input value={form.root} readOnly placeholder="Choose a folder…" /><Button onClick={choose}><FolderOpen size={15} aria-hidden /> Choose…</Button></div>
          </Field>
          <Field label="Personal photos (optional)" hint="Where personal photos from your cards go when you choose “Personal photos”. Leave empty to always leave them on the card." wide>
            <div className="row">
              <input value={form.personal || ''} readOnly placeholder="Leave personal photos on the card" />
              <Button onClick={chooseOther('personal', 'Folder for your personal photos')}>Choose…</Button>
              {form.personal && <Button kind="ghost" onClick={() => setForm((f) => ({ ...f, personal: '' }))}>Clear</Button>}
            </div>
          </Field>
          <Field label="Backup copy (optional)" hint="A second copy of every client import, ideally on another drive. Leave empty to skip." wide>
            <div className="row">
              <input value={form.backup || ''} readOnly placeholder="No backup copy" />
              <Button onClick={chooseOther('backup', 'Backup copy (another drive)')}>Choose…</Button>
              {form.backup && <Button kind="ghost" onClick={() => setForm((f) => ({ ...f, backup: '' }))}>Clear</Button>}
            </div>
          </Field>
          <div className="row">
            <Button kind="primary" disabled={!form.root || !dirty} onClick={save}>Save</Button>
            {lib && <Button kind="ghost" onClick={() => host.photos.open(lib.root).catch((e) => toast(e.message, { error: true }))}>Open folder</Button>}
            {lib && <Button kind="ghost-danger" onClick={() => run(async () => { await forgetLibrary(ctx); setLib(null); setForm(empty); await refresh(); }, 'Photo library removed from this computer (no files touched)')}>Forget on this computer</Button>}
          </div>
          {status?.configured && !status.reachable && <div className="banner banner-danger">The library isn't there right now ({status.lib.root}). Is the drive connected? Nothing is created until it's back.</div>}
          {status?.reachable && status.disk && <p className="hint">{gb(status.disk.freeBytes)} free on that drive · {plural(status.linked, 'shoot')} linked to a folder</p>}
        </div>
      </Card>

      {lib && (
        <Card title="Shoot folders">
          <div className="stack">
            <div className="row wrap">
              <Check checked={prefs.autoFolders} onChange={setPref('autoFolders')}>Make folders for each new shoot</Check>
              {prefs.autoFolders && <Select value={prefs.createWhen} onChange={(v) => setPref('createWhen')(v || 'booked')} aria-label="When" style={{ width: 'auto' }}
                options={[['booked', 'once it’s booked'], ['dated', 'as soon as it has a shoot date']]} />}
            </div>
            <Field label="Folder name" hint={<>{'{n}'} the next number in its folder, {'{NAMES}'} first names (“RODRIGO + SHOKO”), {'{TYPE}'}, {'{yyyy}'} {'{yy}'} {'{mm}'} {'{m}'} {'{dd}'} {'{d}'}; lowercase {'{names}'} {'{type}'} keep their capitals; “/” makes a folder. Example: <code>{example}</code></>} wide>
              <div className="row">
                <input value={prefs.folderPattern} onChange={(e) => setPref('folderPattern')(e.target.value)} />
                {prefs.folderPattern !== PHOTO_DEFAULTS.folderPattern && <Button kind="ghost" onClick={() => setPref('folderPattern')(PHOTO_DEFAULTS.folderPattern)}>Reset</Button>}
              </div>
            </Field>
            <div className="grid3">
              {[['raws', 'Raws go in'], ['edits', 'Edits'], ['deliver', 'Ready to deliver']].map(([k, label]) => (
                <Field key={k} label={label}>
                  <input value={sub[k]} onChange={(e) => setPhotoPrefs(store, { subfolders: { ...sub, [k]: e.target.value } })} onBlur={(e) => !e.target.value.trim() && setPhotoPrefs(store, { subfolders: { ...sub, [k]: PHOTO_DEFAULTS.subfolders[k] } })} />
                </Field>
              ))}
            </div>
            {lib.personal && (
              <Field label="Personal photos folder name" hint={`{yyyy} {mm} {dd}… Example: ${fillPath(prefs.personalPattern, SAMPLE)}`}>
                <input value={prefs.personalPattern} onChange={(e) => setPref('personalPattern')(e.target.value)} />
              </Field>
            )}
            {unlinked > 0 && (
              <div className="row">
                <Button onClick={() => run(() => backfillJobFolders(ctx), (r) => `Found ${r.linked} existing folder${r.linked === 1 ? '' : 's'}, made ${r.created}`)}>
                  Find folders for {plural(unlinked, 'existing shoot')}
                </Button>
                <span className="hint">Links folders that are already there (same date and name). Makes new ones only for booked shoots still to come.</span>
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
  const [scan, setScan] = useState(null); // { sessions } | { error }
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
    scanSource(ctx, source.path).then(({ sessions }) => {
      // sessions that aren't a shoot (personal photos) stay on the card unless you pick something
      const match = matchSessions(store, sessions);
      for (const d of sessions) {
        d.jobId = match.get(d.key) || (jobId && store.get('jobs', jobId) && sessions.length === 1 ? jobId : null);
        d.subfolder = '';
      }
      setScan({ sessions });
    }).catch((e) => setScan({ error: e.message }));
  }, [source]); // eslint-disable-line

  // the plan, whenever an assignment or option changes
  const key = scan && scan.sessions ? JSON.stringify([scan.sessions.map((d) => [d.jobId, d.subfolder]), opts]) : '';
  useEffect(() => {
    if (!scan || !scan.sessions) return;
    let live = true;
    buildPlan(ctx, scan.sessions, opts).then((p) => live && setPlan(p)).catch((e) => live && setPlan({ error: e.message }));
    if (lib) host.photos.disk(lib.root).then((d) => live && setDisk(d)).catch(() => {});
    return () => { live = false; };
  }, [key]); // eslint-disable-line

  const setDay = (i, patch) => setScan((s) => ({ sessions: s.sessions.map((d, j) => (j === i ? { ...d, ...patch } : d)) }));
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
      ...(lib && lib.personal ? [[PERSONAL, 'Personal photos → personal folder']] : []),
      ['__new', '+ New client…'],
    ];
  };

  if (!lib) {
    return (
      <Modal title="Import photos" onClose={onClose} footer={<Button onClick={onClose}>Close</Button>}>
        <p>Choose your photo library first: the clients folder that Syncthing keeps in step.</p>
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
          {scan && scan.sessions && scan.sessions.length === 0 && <Empty>No photos or videos on {source.name}.</Empty>}
          {scan && scan.sessions && scan.sessions.length > 0 && (
            <>
              <p className="hint">Photos are grouped by when they were taken (after midnight counts as the night before; a break of 2 hours or more starts a new group). Pick the shoot each group belongs to. Personal photos: leave them on the card{lib.personal ? ', or send them to your personal folder' : ''}.</p>
              <ol className="import-days">
                {scan.sessions.map((d, i) => {
                  const items = plan && plan.items ? plan.items.filter((it) => it.day === d.key) : [];
                  const already = items.filter((it) => it.already).length;
                  const dest = items[0] && items[0].dir;
                  return (
                    <li key={d.key} className={cx('import-day', !d.jobId && 'skip', d.jobId === PERSONAL && 'personal')}>
                      <div className="import-day-head">
                        <b>{fmtDay(d.date)}</b>
                        <span className="muted">{fmtTime(d.first)}–{fmtTime(d.last)}</span>
                        <span>{plural(d.photos, 'photo')}{d.counts.video ? ` · ${plural(d.counts.video, 'video')}` : ''} · {gb(d.bytes)}</span>
                        {already > 0 && <Pill tone={already === items.length ? 'good' : 'muted'}>{already === items.length ? 'Already imported' : `${already} already imported`}</Pill>}
                      </div>
                      <div className="import-day-body">
                        <Select value={d.jobId || ''} placeholder="Don't import (leave on the card)" aria-label={`Shoot for ${d.date} ${fmtTime(d.first)}`} options={optionsFor(d)}
                          onChange={(v) => (v === '__new' ? setNewClientFor(i) : setDay(i, { jobId: v || null }))} />
                        <input className="subfolder" placeholder="Subfolder (optional), e.g. Second shooter" value={d.subfolder} onChange={(e) => setDay(i, { subfolder: e.target.value })} aria-label="Subfolder" disabled={!d.jobId} />
                      </div>
                      {dest && <div className="import-dest">→ {shortPath(lib, dest)}{lib.backup && d.jobId !== PERSONAL ? ' (+ backup copy)' : ''}</div>}
                      {!d.jobId && <div className="import-dest muted">Stays on the card</div>}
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
              {plan && !plan.error && plan.items.length === 0 && <p className="import-summary">Nothing to import: pick a shoot for at least one group.</p>}
              {plan && !plan.error && plan.items.length > 0 && (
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
            : <div className="banner">Don't format {source.name} yet: {result.errors.length ? `${plural(result.errors.length, 'file')} didn't copy` : result.cancelled ? 'the import was stopped' : 'some files were left on it (personal photos, skipped groups or JPEG twins)'}.</div>}
          {result.errors.length > 0 && (
            <details open><summary>Problems</summary><ul className="import-errors">{result.errors.slice(0, 50).map((e) => <li key={e.file + e.dest}><code>{e.file.split('/').pop()}</code>: {e.error}</li>)}</ul></details>
          )}
          {result.jobs.map((j) => (j.personal ? (
            <div key={j.jobId} className="row import-job">
              <b>{j.name}</b><span className="muted">{plural(j.copied + j.skipped, 'file')}</span>
              <Button small onClick={() => host.photos.open(j.dir).catch((e) => toast(e.message, { error: true }))}>Open folder</Button>
            </div>
          ) : (
            <div key={j.jobId} className="row import-job">
              <b>{j.name}</b><span className="muted">{plural(j.copied + j.skipped, 'file')}</span>
              <Button small onClick={() => host.photos.open(j.raws).catch((e) => toast(e.message, { error: true }))}>Open raws</Button>
              <Button small kind="ghost" onClick={() => host.photos.open(j.folder).catch((e) => toast(e.message, { error: true }))}>Open shoot folder</Button>
              <Button small kind="ghost" onClick={() => { onClose(); navigate('job', j.jobId); }}>Go to job</Button>
            </div>
          )))}
        </div>
      )}

      {newClientFor != null && scan && scan.sessions[newClientFor] && (
        <QuickInquiry
          initial={{ date: scan.sessions[newClientFor].date, source: 'Other' }}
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
  const [rename, setRename] = useState(null);
  const client = store.get('clients', job.client_id);
  useEffect(() => {
    let live = true;
    setCounts(null);
    if (lib && job.photo_folder) {
      refreshCounts(ctx, job).then((c) => live && setCounts(c)).catch(() => {});
      suggestedRename(ctx, job).then((r) => live && setRename(r)).catch(() => {});
    } else setRename(null);
    return () => { live = false; };
  }, [job.id, job.photo_folder, job.photo_folder_keep, job.imported_at, job.shoot_date, job.type, client && client.name, client && client.partner_name]); // eslint-disable-line
  if (!lib) {
    if (!getPhotoPrefs(store).enabledAt) return null;
    return <Card title="Photos"><p className="hint">The photo library isn't set up on this computer. <Button small kind="ghost" onClick={() => navigate('settings', null, { tab: 'photos' })}>Set it up</Button></p></Card>;
  }
  const sub = getPhotoPrefs(store).subfolders;
  const p = jobFolders(ctx, job);
  const last = store.list('photo_imports', { where: { job_id: job.id }, order: 'at desc', limit: 1 })[0];
  const open = (which) => run(async () => { const f = await ensureJobFolders(ctx, store.get('jobs', job.id)); await host.photos.open(f[which]); });
  const link = () => run(async () => {
    const picked = await host.photos.pickSource();
    if (picked) await linkFolder(ctx, store.get('jobs', job.id), picked);
  }, null);
  const shotNotImported = job.shoot_date && job.shoot_date <= today() && !job.imported_at && !['lost', 'inquiry', 'quoted'].includes(job.stage);
  const n = (v, stored) => (v != null ? v.toLocaleString() : stored ?? '-');
  return (
    <Card title="Photos" actions={<Button small kind={shotNotImported ? 'primary' : undefined} onClick={() => openImport({ jobId: job.id })}><HardDriveDownload size={14} aria-hidden /> Import…</Button>}>
      <div className="stack">
        {p ? (
          <>
            <div className="photo-counts">
              <div><b>{n(counts && counts.raws, job.raw_count)}</b><span>raws{counts && counts.rawBytes ? ` · ${gb(counts.rawBytes)}` : ''}</span></div>
              <div><b>{n(counts && counts.edits, job.edit_count)}</b><span>edits</span></div>
              <div><b>{n(counts && counts.deliver, job.deliver_count)}</b><span>to deliver</span></div>
            </div>
            <p className="hint mono-path" title={p.abs}>{p.rel}</p>
            {rename && (
              <div className="banner photo-rename">
                <span>The folder name is out of date. Rename it to <b>{rename.split('/').pop()}</b>?</span>
                <Button small onClick={() => run(async () => { await renameJobFolder(ctx, store.get('jobs', job.id), rename); }, 'Folder renamed')}>Rename</Button>
                <Button small kind="ghost" onClick={() => store.patch('jobs', job.id, { photo_folder_keep: rename })}>Keep it</Button>
              </div>
            )}
          </>
        ) : (
          <p className="hint">No folder yet. {job.shoot_date ? 'It’s made when the job is booked, or now:' : 'Add a shoot date first, or link a folder:'}</p>
        )}
        {last ? <p className="hint">Last import {fmtAgo(last.at)} from {last.source}: {plural(last.copied, 'file')}{last.errors ? `, ${last.errors} failed` : ''}.</p>
          : shotNotImported ? <p className="hint warn-text">Not imported yet.</p> : null}
        <div className="row wrap">
          {p ? (
            <>
              <Button small onClick={() => open('raws')}><FolderOpen size={14} aria-hidden /> {sub.raws}</Button>
              <Button small onClick={() => open('edits')}><FolderOpen size={14} aria-hidden /> {sub.edits}</Button>
              <Button small onClick={() => open('deliver')}><FolderOpen size={14} aria-hidden /> {sub.deliver}</Button>
              {counts && <Button small kind="ghost" onClick={() => refreshCounts(ctx, store.get('jobs', job.id)).then(setCounts).catch((e) => toast(e.message, { error: true }))}>Recount</Button>}
            </>
          ) : job.shoot_date && <Button small onClick={() => open('abs')}><FolderOpen size={14} aria-hidden /> Make folders</Button>}
          <Button small kind="ghost" onClick={link}>{p ? 'Use another folder…' : 'Link a folder…'}</Button>
        </div>
      </div>
    </Card>
  );
}

// The latest shoot's folder, from the client page.
export function ClientPhotoButtons({ client }) {
  const store = useStore(['jobs']);
  const { ctx, host } = useApp();
  const { toast } = useUi();
  if (!library(ctx)) return null;
  const jobs = store.list('jobs', { where: { client_id: client.id } }).filter((j) => j.photo_folder).sort((a, b) => (b.shoot_date || '').localeCompare(a.shoot_date || ''));
  if (!jobs.length) return null;
  const p = jobFolders(ctx, jobs[0]);
  return <Button small kind="ghost" onClick={() => host.photos.open(p.abs).catch((e) => toast(e.message, { error: true }))} title={p.rel}><FolderOpen size={14} aria-hidden /> Photos</Button>;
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
