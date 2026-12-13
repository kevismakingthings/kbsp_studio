import React, { useEffect, useRef, useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Check, Empty, Field, Input, Pill, Select, Tabs, AutoGrow, useUi, useCopy } from '../components/ui.jsx';
import { TemplateEditor } from './Contracts.jsx';
import { PhotoSettings } from './Photos.jsx';
import { SyncSettings } from './SyncSettings.jsx';
import { GuideLink } from './Help.jsx';
import { UpdatesCard } from './Updates.jsx';
import { useCsvExport } from './Payments.jsx';
import { SHOOT_TYPES, typeLabel } from '../core/schema.js';
import { getBusiness, getPrefs, DEFAULT_PREFS } from '../core/seed.js';
import { DEFAULT_BUSINESS } from '../contract/templates.js';
import { listBackups, backupNow } from '../core/datafolder.js';
import { importEditorBackup } from '../core/importEditor.js';
import { googleStatus, saveGoogleClient, connectGoogle, disconnectGoogle } from '../core/integrations/google.js';
import { instagramStatus, connectInstagram, disconnectInstagram, chooseInstagramAccount } from '../core/integrations/instagram.js';
import { reviewsStatus, saveReviewsConfig, findPlace } from '../core/integrations/places.js';
import { ESIGN_PROVIDERS, esignProvider, setEsignProvider } from '../core/integrations/esign.js';
import { DOCUSEAL_SERVERS } from '../core/integrations/docuseal.js';
import { DOCUMENSO_CLOUD } from '../core/integrations/documenso.js';
import { haStatus, saveHaConfig, testHa, listHaTodoLists, disconnectHa } from '../core/integrations/homeassistant.js';
import { geocode } from '../core/integrations/weather.js';
import { trackerStatus, saveTrackerKey, testTracker, disconnectTracker, trackerApi } from '../core/integrations/tracker.js';
import { getIntegration } from '../core/integrations/context.js';
import { bytesToB64, bytesToText, fmtAgo, fmtDay } from '../core/util.js';

const TABS = [['business', 'Business'], ['packages', 'Packages'], ['templates', 'Contract templates'], ['snippets', 'Saved replies'], ['defaults', 'Defaults'], ['connections', 'Connections'], ['photos', 'Photos'], ['sync', 'Sync'], ['data', 'Data & backups'], ['updates', 'Updates']];

export function Settings({ tab: initial }) {
  const [tab, setTab] = useState(initial || 'business');
  useEffect(() => { if (initial) setTab(initial); }, [initial]);
  return (
    <div className="page">
      <header className="page-head"><h1>Settings</h1></header>
      <Tabs tabs={TABS} value={tab} onChange={setTab} />
      {tab === 'business' && <Business />}
      {tab === 'packages' && <Packages />}
      {tab === 'templates' && <TemplateEditor />}
      {tab === 'snippets' && <Snippets />}
      {tab === 'defaults' && <Defaults />}
      {tab === 'connections' && <Connections />}
      {tab === 'photos' && <PhotoSettings />}
      {tab === 'sync' && <SyncSettings />}
      {tab === 'data' && <Data />}
      {tab === 'updates' && <UpdatesCard />}
    </div>
  );
}

// ---------------------------------------------------------------- business
function Business() {
  const store = useStore(['settings']);
  const biz = getBusiness(store);
  const save = (patch) => store.setSetting('business', { ...biz, ...patch });
  const f = (k, label, hint) => <Field label={label} hint={hint}><Input value={biz[k] || ''} onCommit={(v) => save({ [k]: v })} /></Field>;
  return (
    <>
      <Card title="Letterhead" actions={<span className="muted small">Printed at the top of every contract and receipt</span>}>
        <div className="form">
          {f('businessName', 'Business name')}
          {f('ownerName', 'Your name', 'Printed under the photographer signature line')}
          {f('addressLine', 'Address & phone line')}
          {f('email', 'Email')}
          {f('website', 'Website')}
          {f('filePrefix', 'File name prefix', 'KBSP_CONTRACT_CLIENT_TYPE.pdf')}
        </div>
      </Card>
      <Card title="Payment methods" actions={<span className="muted small">One per line. Shown as checkboxes on contracts.</span>}>
        <Input multiline rows={4} value={(biz.paymentMethods || []).join('\n')} onCommit={(v) => save({ paymentMethods: v.split('\n').map((s) => s.trim()).filter(Boolean) })} />
      </Card>
      <SignatureCard biz={biz} save={save} />
    </>
  );
}

function SignatureCard({ biz, save }) {
  const { host } = useApp();
  const { run } = useUi();
  const canvas = useRef(null);
  const drawing = useRef(false);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const c = canvas.current;
    const ctx = c.getContext('2d');
    const ratio = window.devicePixelRatio || 1;
    c.width = c.clientWidth * ratio; c.height = c.clientHeight * ratio;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111';
  }, []);
  const pos = (e) => { const r = canvas.current.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  const down = (e) => { drawing.current = true; canvas.current.setPointerCapture(e.pointerId); const ctx = canvas.current.getContext('2d'); ctx.beginPath(); ctx.moveTo(...pos(e)); };
  const move = (e) => { if (!drawing.current) return; const ctx = canvas.current.getContext('2d'); ctx.lineTo(...pos(e)); ctx.stroke(); setDrawn(true); };
  const up = () => { drawing.current = false; };
  const clear = () => { const c = canvas.current; c.getContext('2d').clearRect(0, 0, c.width, c.height); setDrawn(false); };
  // Crop to the ink so it scales well on the signature line.
  const keep = () => {
    const c = canvas.current;
    const ctx = c.getContext('2d');
    const { data, width, height } = ctx.getImageData(0, 0, c.width, c.height);
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (data[(y * width + x) * 4 + 3] > 10) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    if (x1 <= x0) return;
    const out = document.createElement('canvas');
    out.width = x1 - x0 + 8; out.height = y1 - y0 + 8;
    out.getContext('2d').drawImage(c, x0 - 4, y0 - 4, out.width, out.height, 0, 0, out.width, out.height);
    save({ signatureImage: out.toDataURL('image/png') });
    clear();
  };
  const upload = () => run(async () => {
    const path = await host.pickFile({ title: 'Choose a signature image (PNG with a transparent background works best)', filters: [{ name: 'Image', extensions: ['png', 'jpg', 'jpeg'] }] });
    if (!path) return null;
    const bytes = await host.readPicked(path);
    const mime = /\.png$/i.test(path) ? 'image/png' : 'image/jpeg';
    save({ signatureImage: `data:${mime};base64,${bytesToB64(bytes)}` });
    return true;
  }, (r) => (r ? 'Signature saved' : null));
  return (
    <Card title="Your signature" actions={<span className="muted small">Stamped on the photographer line of contracts you save or send</span>}>
      <div className="sig-row">
        <div>
          <canvas ref={canvas} className="sig-pad" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Signature pad" />
          <div className="row"><Button small onClick={clear} disabled={!drawn}>Clear</Button><Button small kind="primary" onClick={keep} disabled={!drawn}>Use this signature</Button><Button small kind="ghost" onClick={upload}>Upload image…</Button></div>
        </div>
        <div className="sig-current">
          <span className="field-label">Current</span>
          {biz.signatureImage ? <><img src={biz.signatureImage} alt="Saved signature" /><Button small kind="ghost-danger" onClick={() => save({ signatureImage: null })}>Remove</Button></> : <p className="muted">None. Contracts print a blank line for you to sign by hand.</p>}
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- packages
function Packages() {
  const store = useStore(['packages']);
  const { ask } = useUi();
  const pkgs = store.list('packages', { order: 'sort' });
  const patch = (id, p) => store.patch('packages', id, p);
  return (
    <Card title="Packages & prices" actions={<Button small kind="primary" onClick={() => store.save('packages', { name: 'New package', type: 'other', active: 1, sort: pkgs.length })}>+ Add package</Button>}>
      <p className="hint">Picking a package on a job fills the contract's first line (description, amount, price). Packages without a price print a blank $____ for you to fill in.</p>
      <table className="table edit-table">
        <thead><tr><th>Name</th><th>Type</th><th>Contract description</th><th>Amount</th><th className="num">Price</th><th>Active</th><th /></tr></thead>
        <tbody>{pkgs.map((p) => (
          <tr key={p.id} className={p.active ? '' : 'inactive'}>
            <td><Input value={p.name} onCommit={(v) => patch(p.id, { name: v })} /></td>
            <td><Select value={p.type} onChange={(v) => patch(p.id, { type: v })} options={SHOOT_TYPES.map((t) => [t.id, t.label])} /></td>
            <td><Input multiline rows={1} value={p.description || ''} onCommit={(v) => patch(p.id, { description: v })} /></td>
            <td><Input value={p.amount_text || ''} onCommit={(v) => patch(p.id, { amount_text: v })} placeholder="Up to 1 hr" /></td>
            <td className="num"><Input value={p.price ?? ''} placeholder="$" onCommit={(v) => { const t = v.replace(/[$,\s]/g, ''); patch(p.id, { price: t === '' ? null : Number(t) }); }} /></td>
            <td><Check checked={!!p.active} onChange={(v) => patch(p.id, { active: v ? 1 : 0 })} /></td>
            <td><button className="icon danger" aria-label="Delete" onClick={async () => { if (await ask(`Delete the “${p.name}” package? Jobs that use it keep their prices.`, { danger: true, ok: 'Delete' })) store.remove('packages', p.id); }}>✕</button></td>
          </tr>
        ))}</tbody>
      </table>
    </Card>
  );
}

// ---------------------------------------------------------------- snippets
function Snippets() {
  const store = useStore(['snippets']);
  const { ask } = useUi();
  const list = store.list('snippets', { order: 'sort' });
  return (
    <Card title="Saved replies" actions={<Button small kind="primary" onClick={() => store.save('snippets', { title: 'New reply', body: '', sort: list.length })}>+ Add reply</Button>}>
      <p className="hint">Copy these from a job or client page. Fill-ins: {'{first_name} {type} {date} {time} {location} {sunset} {package_price} {package_amount} {retainer} {retainer_pct} {balance} {balance_due} {gallery_url} {review_link}'}</p>
      {list.map((s) => (
        <div key={s.id} className="snippet-edit">
          <div className="row"><Input value={s.title} onCommit={(v) => store.patch('snippets', s.id, { title: v })} /><button className="icon danger" aria-label="Delete" onClick={async () => { if (await ask(`Delete “${s.title}”?`, { danger: true, ok: 'Delete' })) store.remove('snippets', s.id); }}>✕</button></div>
          <Input multiline rows={2} value={s.body} onCommit={(v) => store.patch('snippets', s.id, { body: v })} />
        </div>
      ))}
    </Card>
  );
}

// ---------------------------------------------------------------- defaults
function Defaults() {
  const store = useStore(['settings']);
  const { ctx } = useApp();
  const { run } = useUi();
  const prefs = getPrefs(store);
  const save = (patch) => store.setSetting('prefs', { ...prefs, ...patch });
  const num = (k, label, hint) => <Field label={label} hint={hint}><Input type="number" value={prefs[k]} onCommit={(v) => save({ [k]: Number(v) || DEFAULT_PREFS[k] })} /></Field>;
  const [place, setPlace] = useState(null);
  return (
    <>
      <Card title="Booking & follow-ups">
        <div className="form">
          {num('retainerPct', 'Retainer %', 'For new contracts')}
          {num('inquiryNagHours', 'Remind me to reply to an inquiry after (hours)')}
          {num('unsignedNagDays', 'Nudge about an unsigned contract after (days)')}
          {num('reviewAskAfterDays', 'Ask for a review after delivery (days)')}
          {num('closeAfterDays', 'Close a paid, delivered job after (days)')}
          {num('socialLogEveryDays', 'Remind me to log follower count every (days)', 'Only when Instagram is not connected')}
        </div>
      </Card>
      <Card title="Per shoot type">
        <table className="table edit-table">
          <thead><tr><th>Type</th><th>Gallery delivered within (days)</th><th>Posting</th><th>Sneak peeks</th></tr></thead>
          <tbody>{SHOOT_TYPES.map((t) => (
            <tr key={t.id}>
              <td>{t.label}</td>
              <td><Input type="number" value={prefs.deliveryDays[t.id] ?? ''} onCommit={(v) => save({ deliveryDays: { ...prefs.deliveryDays, [t.id]: Number(v) || 14 } })} /></td>
              <td><Select value={prefs.postingDefault[t.id] || 'yes'} onChange={(v) => save({ postingDefault: { ...prefs.postingDefault, [t.id]: v } })} options={[['yes', 'OK to post'], ['hold', 'Hold until announced'], ['no', 'Ask first']]} /></td>
              <td><Check checked={prefs.sneakPeekTypes.includes(t.id)} onChange={(v) => save({ sneakPeekTypes: v ? [...prefs.sneakPeekTypes, t.id] : prefs.sneakPeekTypes.filter((x) => x !== t.id) })}>2 days after</Check></td>
            </tr>
          ))}</tbody>
        </table>
        <p className="hint">When a contract states the delivery time, that wins over these.</p>
      </Card>
      <Card title="Shoot reminders (desktop notifications)">
        <div className="form">
          <Check checked={prefs.reminders.twoDaysBefore} onChange={(v) => save({ reminders: { ...prefs.reminders, twoDaysBefore: v } })}>2 days before: confirm with the client</Check>
          <Check checked={prefs.reminders.nightBefore} onChange={(v) => save({ reminders: { ...prefs.reminders, nightBefore: v } })}>Night before: charge batteries, check the gear list</Check>
          <Field label="Night-before time"><Select value={String(prefs.reminders.nightHour)} onChange={(v) => save({ reminders: { ...prefs.reminders, nightHour: Number(v) } })} options={[17, 18, 19, 20, 21, 22].map((h) => [String(h), `${h - 12} PM`])} /></Field>
          <Check checked={prefs.reminders.morningOf} onChange={(v) => save({ reminders: { ...prefs.reminders, morningOf: v } })}>Morning of: time, place, weather</Check>
          <Field label="Morning time"><Select value={String(prefs.reminders.morningHour)} onChange={(v) => save({ reminders: { ...prefs.reminders, morningHour: Number(v) } })} options={[5, 6, 7, 8, 9].map((h) => [String(h), `${h} AM`])} /></Field>
        </div>
      </Card>
      <Card title="Home base" actions={<span className="muted small">For golden-hour times on the calendar when a shoot isn't pinned</span>}>
        <div className="row">
          <Input value={prefs.homeLocation.name} onCommit={(v) => v && run(async () => { const r = await geocode(ctx, v); if (!r.length) throw new Error('Place not found'); setPlace(r); })} />
          <span className="muted small">{prefs.homeLocation.lat?.toFixed(3)}, {prefs.homeLocation.lng?.toFixed(3)}</span>
        </div>
        {place && <div className="place-results">{place.map((p) => <button key={p.name} onClick={() => { save({ homeLocation: { name: p.name, lat: p.lat, lng: p.lng } }); setPlace(null); }}>{p.name}</button>)}</div>}
      </Card>
    </>
  );
}

// ---------------------------------------------------------------- connections
function useStatus(fn) {
  const { ctx } = useApp();
  const [s, setS] = useState(null);
  const refresh = () => fn(ctx).then(setS).catch((e) => setS({ error: e.message }));
  useEffect(() => { refresh(); }, []); // eslint-disable-line
  return [s, refresh];
}


function Connections() {
  const { host } = useApp();
  const [backend, setBackend] = useState(null);
  useEffect(() => { host.secretsBackend().then(setBackend).catch(() => {}); }, [host]);
  return (
    <>
      <p className="hint">Keys and sign-ins are kept in this computer's {backend === 'keyring' ? 'keychain' : backend === 'file' ? 'private settings file' : 'keychain'}, not in the synced folder, so set them up once on each computer. Everything else (calendar ID, place ID) is shared.</p>
      <GoogleConn />
      <InstagramConn />
      <ReviewsConn />
      <HaConn />
      <TrackerConn />
      <EsignConn />
    </>
  );
}

function ConnHead({ title, s, extra }) {
  return <>{title} {s == null ? null : s.connected ? <Pill tone="good">Connected</Pill> : <Pill tone="muted">Not connected</Pill>} {extra}</>;
}

function GoogleConn() {
  const { ctx, store, host, syncIntegrations } = useApp();
  const { run, ask } = useUi();
  const copy = useCopy();
  const [s, refresh] = useStatus(googleStatus);
  const cfg = getIntegration(store, 'google');
  const [id, setId] = useState(cfg.clientId || '');
  const [secret, setSecret] = useState('');
  const [waiting, setWaiting] = useState(null);
  const connect = () => run(async () => {
    await saveGoogleClient(ctx, { clientId: id, clientSecret: secret || null });
    try { await connectGoogle(ctx, { onUrl: (url) => setWaiting(url) }); } finally { setWaiting(null); }
    await refresh();
    await syncIntegrations({ force: true, only: 'google' });
  }, 'Google Calendar connected. Your shoots now appear in the “KBSP Shoots” calendar.');
  return (
    <Card title={<ConnHead title="Google Calendar" s={s} />}>
      {s?.connected ? (
        <div className="stack">
          <p>Shoots, consults and gallery dates sync both ways with the <b>KBSP Shoots</b> calendar. Moving a shoot on your phone moves it here. {cfg.lastSync && <span className="muted">Last sync {fmtAgo(cfg.lastSync)}.</span>}</p>
          {cfg.lastError && <div className="banner banner-danger">{cfg.lastError}</div>}
          <div className="row">
            <Button onClick={() => run(() => syncIntegrations({ force: true, only: 'google' }), 'Synced')}>Sync now</Button>
            <Button kind="ghost-danger" onClick={async () => { if (await ask('Disconnect Google Calendar on this computer? The KBSP Shoots calendar stays in your Google account.')) { await disconnectGoogle(ctx); refresh(); } }}>Disconnect</Button>
          </div>
        </div>
      ) : (
        <div className="stack">
          <p>See every shoot on your phone, and check your personal calendar for conflicts when someone asks about a date.</p>
          <GuideLink anchor="google-calendar">How to set this up</GuideLink>
          <div className="form">
            <Field label="OAuth client ID" wide><input value={id} onChange={(e) => setId(e.target.value)} placeholder="1234…apps.googleusercontent.com" /></Field>
            <Field label="Client secret" hint={s?.configured ? 'Leave blank to keep the saved one' : 'For desktop apps Google calls this a secret, but it isn\'t really one; it is still kept in the keychain.'} wide><input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} /></Field>
          </div>
          <div className="row">
            <Button kind="primary" disabled={!id.trim() || !!waiting} onClick={connect}>{waiting ? 'Waiting for Google sign-in in your browser…' : 'Connect'}</Button>
            {waiting && <><Button kind="ghost" onClick={() => copy(waiting, 'Sign-in link copied')}>Copy sign-in link</Button></>}
          </div>
        </div>
      )}
    </Card>
  );
}

function InstagramConn() {
  const { ctx, store, syncIntegrations } = useApp();
  const { run, ask } = useUi();
  const [s, refresh] = useStatus(instagramStatus);
  const [token, setToken] = useState('');
  const cfg = getIntegration(store, 'instagram');
  const connect = () => run(async () => {
    await connectInstagram(ctx, token);
    setToken('');
    await refresh();
    await syncIntegrations({ force: true, only: 'instagram' });
    await syncIntegrations({ force: true, only: 'igmessages', quiet: true });
    await refresh();
  }, 'Instagram connected');
  const dm = getIntegration(store, 'igmessages');
  return (
    <Card title={<ConnHead title="Instagram" s={s} extra={s?.username ? <span className="muted">@{s.username}</span> : null} />}>
      {s?.connected ? (
        <div className="stack">
          <p>Followers, reach and post stats update every few hours.{' '}
            {s.kind === 'unified'
              ? 'The token doesn’t expire; if it ever stops working, generate a new one and connect again.'
              : `The token renews itself while the app is used at least once every 60 days${s.expiresAt ? ` (current one expires ${fmtDay(new Date(s.expiresAt).toISOString().slice(0, 10), { year: true })})` : ''}.`}</p>
          {s.accounts.length > 1 && (
            <Field label="Instagram account">
              <Select value={s.accountId} options={s.accounts.map((a) => [a.id, a.username ? `@${a.username}` : a.id])} aria-label="Instagram account"
                onChange={(v) => v && run(async () => { await chooseInstagramAccount(ctx, v); await refresh(); await syncIntegrations({ force: true, only: 'instagram' }); await refresh(); }, 'Switched account')} />
            </Field>
          )}
          {s.insightsError && <div className="banner">{s.insightsError}</div>}
          {cfg.lastError && <div className="banner banner-danger">{cfg.lastError}</div>}
          {s.skipped?.length > 0 && <p className="hint">Not available from Instagram for this account: {s.skipped.join(', ')}.</p>}
          {dm.lastError
            ? <div className="banner">Direct messages: {dm.lastError} <GuideLink anchor="instagram-messages">Help</GuideLink></div>
            : dm.lastSync ? <p className="hint">Direct messages are checked every 2 minutes while the app is open (last {fmtAgo(dm.lastSync)}). They're on the Messages page.</p> : null}
          <div className="row">
            <Button onClick={() => run(async () => { await syncIntegrations({ force: true, only: 'instagram' }); await syncIntegrations({ force: true, only: 'igmessages', quiet: true }); await refresh(); }, 'Instagram updated')}>Update now</Button>
            <Button kind="ghost-danger" onClick={async () => { if (await ask('Disconnect Instagram on this computer? Stats already saved are kept.')) { await disconnectInstagram(ctx); refresh(); } }}>Disconnect</Button>
          </div>
          <Field label="Replace the token" hint="Paste a new token here if the old one stopped working." wide>
            <div className="row"><input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA…" /><Button disabled={!token.trim()} onClick={connect}>Connect</Button></div>
          </Field>
        </div>
      ) : (
        <div className="stack">
          <p>Your account must be an Instagram Business or Creator account. No Facebook Page needed. You'll make a free Meta business portfolio and a Meta app, then paste the access token it gives you.</p>
          <GuideLink anchor="instagram-business-account">How to set this up</GuideLink>
          <Field label="Access token" hint="The system-user access token from your Meta app (API setup with Unified login). It starts with EAA." wide><input type="password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="EAA…" /></Field>
          <div className="row"><Button kind="primary" disabled={!token.trim()} onClick={connect}>Connect</Button></div>
          <p className="hint">Not ready for this? You can import CSV exports from Meta Business Suite or log follower counts by hand on the Socials page.</p>
        </div>
      )}
    </Card>
  );
}

function ReviewsConn() {
  const { ctx, store, syncIntegrations } = useApp();
  const { run, ask } = useUi();
  const [s, refresh] = useStatus(reviewsStatus);
  const cfg = getIntegration(store, 'places');
  const [key, setKey] = useState('');
  const [q, setQ] = useState(getBusiness(store).businessName.replace(/[’']s shots!.*/i, "'s shots photography"));
  const [found, setFound] = useState(null);
  return (
    <Card title={<ConnHead title="Google reviews" s={s} extra={cfg.name ? <span className="muted">{cfg.name}</span> : null} />}>
      <div className="stack">
        <p>Your rating, review count and newest reviews, plus your “write a review” link for gallery messages. Reviews that match a client's name mark their job as reviewed.</p>
        {cfg.lastError && <div className="banner banner-danger">{cfg.lastError}</div>}
        {!s?.connected && (
          <GuideLink anchor="google-reviews">How to set this up</GuideLink>
        )}
        <div className="form">
          <Field label="API key" hint={s?.connected ? 'Saved. Paste a new one to replace it.' : ''} wide><input type="password" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
        </div>
        <div className="row">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Your business name, or its Place ID" />
          <Button onClick={() => run(async () => { if (key.trim()) await saveReviewsConfig(ctx, { apiKey: key }); setFound(await findPlace(ctx, q)); })} disabled={!q.trim()}>Find my business</Button>
        </div>
        {found && (found.length === 0 ? <p className="muted">Nothing found. Try the name exactly as it shows on Google Maps, without the city. Or paste your Place ID (it starts with ChIJ) from Google's Place ID Finder; see <GuideLink anchor="google-reviews">the guide</GuideLink>.</p> : (
          <div className="place-results">{found.map((p) => (
            <button key={p.id} onClick={() => run(async () => { await saveReviewsConfig(ctx, { apiKey: key || null, placeId: p.id }); setKey(''); setFound(null); await syncIntegrations({ force: true, only: 'places' }); await refresh(); }, 'Google reviews connected')}>
              <b>{p.name}</b> <span className="muted">{p.address}</span></button>
          ))}</div>
        ))}
        {s?.connected && (
          <div className="row">
            <Button onClick={() => run(() => syncIntegrations({ force: true, only: 'places' }), 'Reviews updated')}>Update now</Button>
            {cfg.lastSync && <span className="muted small">Last update {fmtAgo(cfg.lastSync)}</span>}
            <Button kind="ghost-danger" onClick={async () => { if (await ask('Remove the Places API key from this computer?')) { await ctx.host.secretDelete('google_places_key'); refresh(); } }}>Disconnect</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function HaConn() {
  const { ctx, syncIntegrations, navigate } = useApp();
  const { run, ask } = useUi();
  const [s, refresh] = useStatus(haStatus);
  const [url, setUrl] = useState(null);
  const [token, setToken] = useState('');
  const [lists, setLists] = useState(null);
  const address = url ?? (s?.url || '');
  const loadLists = async () => {
    const l = await listHaTodoLists(ctx);
    setLists(l);
    return l;
  };
  useEffect(() => { if (s?.hasToken && s?.url && !lists) loadLists().catch(() => {}); }, [s?.hasToken, s?.url]); // eslint-disable-line
  const saveTest = () => run(async () => {
    await saveHaConfig(ctx, { url: address, token: token || null });
    await testHa(ctx);
    setToken(''); setUrl(null);
    const l = await loadLists();
    // first time: pick the shoots list if there is one
    if (!s?.entity) {
      const pick = l.find((x) => /shot/i.test(x.name)) || (l.length === 1 ? l[0] : null);
      if (pick) { await saveHaConfig(ctx, { entity: pick.id }); await syncIntegrations({ force: true, only: 'homeassistant' }); }
    }
    await refresh();
    return l;
  }, (l) => (l ? `Home Assistant works. ${l.length} to-do list${l.length === 1 ? '' : 's'} found.` : null));
  const choose = (entity) => run(async () => {
    if (s?.entity && entity !== s.entity && !(await ask('Sync with this list instead? To-dos already in the old list stay there; the app adds its open to-dos to the new one.', { title: 'Change list' }))) return null;
    await saveHaConfig(ctx, { entity });
    await refresh();
    if (entity) await syncIntegrations({ force: true, only: 'homeassistant' });
    await refresh();
    return entity;
  }, (e) => (e ? 'Synced' : null));
  return (
    <Card title={<ConnHead title="Home Assistant to-do list" s={s} extra={s?.listName ? <span className="muted">{s.listName}</span> : null} />}>
      <div className="stack">
        <p>Keeps the <button className="link" onClick={() => navigate('todo')}>To-do</button> list in sync, both ways, with one of your Home Assistant to-do lists, including one backed by Vikunja. The app's automatic to-dos for each job go there too.</p>
        {!s?.connected && <GuideLink anchor="to-do-list-home-assistant">How to set this up</GuideLink>}
        <div className="form">
          <Field label="Home Assistant address" hint="The address you open it with, e.g. http://homeassistant.local:8123" wide><input value={address} placeholder="http://homeassistant.local:8123" onChange={(e) => setUrl(e.target.value)} /></Field>
          <Field label="Long-lived access token" hint={s?.hasToken ? 'Saved on this computer. Paste a new one to replace it.' : 'Your profile in Home Assistant → Security → Long-lived access tokens'} wide><input type="password" value={token} onChange={(e) => setToken(e.target.value)} /></Field>
        </div>
        <div className="row">
          <Button kind="primary" disabled={!address.trim() || (!token.trim() && !s?.hasToken)} onClick={saveTest}>Save &amp; test</Button>
        </div>
        {lists && (
          <Field label="List to sync with">
            <Select value={s?.entity || ''} onChange={(v) => v && choose(v)} placeholder="Pick a list…"
              options={lists.map((l) => [l.id, `${l.name} (${l.open} open)`])} aria-label="Home Assistant list" />
          </Field>
        )}
        {s?.lastError && <div className="banner banner-danger">{s.lastError}</div>}
        {s?.connected && (
          <div className="row">
            <Button onClick={() => run(async () => { await syncIntegrations({ force: true, only: 'homeassistant' }); await refresh(); }, 'Synced')}>Sync now</Button>
            {s.lastSync && <span className="muted small">Last sync {fmtAgo(s.lastSync)}</span>}
            <Button kind="ghost-danger" onClick={async () => { if (await ask('Remove the Home Assistant token from this computer? Your to-dos stay in both places; they just stop syncing here.')) { await disconnectHa(ctx); setLists(null); refresh(); } }}>Disconnect</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function TrackerConn() {
  const { ctx, syncIntegrations } = useApp();
  const { run, ask } = useUi();
  const [s, refresh] = useStatus(trackerStatus);
  const [key, setKey] = useState('');
  const saveTest = () => run(async () => {
    await saveTrackerKey(ctx, key);
    const n = await testTracker(ctx);
    setKey('');
    await syncIntegrations({ force: true, only: 'tracker' });
    await refresh();
    return n;
  }, (n) => `The shoot tracker works (${n} page${n === 1 ? '' : 's'} online).`);
  return (
    <Card title={<ConnHead title="Client tracker (kev-bot.me)" s={s} extra={s?.count ? <span className="muted">{s.count} page{s.count === 1 ? '' : 's'}</span> : null} />}>
      <div className="stack">
        <p>Each job can have a private page at kev-bot.me/track/… that shows the client where their shoot is at. Make one from the job's "Client tracker" card; it updates on its own as the job moves along.</p>
        {!s?.connected && <GuideLink anchor="client-tracker">How it works</GuideLink>}
        <div className="form">
          <Field label="Tracker key" hint={s?.hasKey ? 'Saved on this computer. Paste a new one to replace it.' : `The write key of the tracker API (${trackerApi(ctx)})`} wide>
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="off" />
          </Field>
        </div>
        <div className="row">
          <Button kind="primary" disabled={!key.trim()} onClick={saveTest}>Save &amp; test</Button>
        </div>
        {s?.lastError && <div className="banner banner-danger">{s.lastError}</div>}
        {s?.connected && (
          <div className="row">
            <Button onClick={() => run(async () => { await syncIntegrations({ force: true, only: 'tracker' }); await refresh(); }, 'Synced')}>Sync now</Button>
            {s.lastSync && <span className="muted small">Last sync {fmtAgo(s.lastSync)}</span>}
            <Button kind="ghost-danger" onClick={async () => { if (await ask('Remove the tracker key from this computer? The pages stay online; they just stop updating from here.')) { await disconnectTracker(ctx); refresh(); } }}>Disconnect</Button>
          </div>
        )}
      </div>
    </Card>
  );
}

function EsignConn() {
  const { store } = useApp();
  const [id, setId] = useState(() => esignProvider(store).id);
  const provider = ESIGN_PROVIDERS.find((p) => p.id === id);
  return (
    <Card title={<>E-signature <span className="muted">· {provider.label}</span></>}>
      <div className="stack">
        <p>Send the contract for signing from the job page. The client signs on their phone; the signed PDF and audit trail are saved to their folder automatically.</p>
        <Field label="Service">
          <Select value={provider.id} onChange={(v) => { if (v) { setEsignProvider(store, v); setId(v); } }}
            options={ESIGN_PROVIDERS.map((p) => [p.id, p.id === 'documenso' ? 'Documenso (open source, self-host for free)' : 'DocuSeal (needs a Pro plan or license)'])} />
        </Field>
        {provider.id === 'documenso' ? <DocumensoForm key="documenso" /> : <DocusealForm key="docuseal" />}
      </div>
    </Card>
  );
}

function useEsign(id) {
  const { ctx } = useApp();
  const p = ESIGN_PROVIDERS.find((x) => x.id === id);
  const [s, setS] = useState(null);
  const refresh = () => p.status(ctx).then(setS).catch((e) => setS({ error: e.message }));
  useEffect(() => { refresh(); }, []); // eslint-disable-line
  return [p, s, refresh];
}

function EsignActions({ p, s, refresh, canSave, save }) {
  const { ctx } = useApp();
  const { run, ask } = useUi();
  return (
    <div className="row">
      {s == null ? null : s.connected ? <Pill tone="good">Connected</Pill> : <Pill tone="muted">Not connected</Pill>}
      <Button kind="primary" disabled={!canSave} onClick={() => run(async () => { await save(); await p.test(ctx); await refresh(); }, `${p.label} works`)}>Save &amp; test</Button>
      {s?.connected && <Button onClick={() => run(async () => { await p.test(ctx); await refresh(); }, `${p.label} works`)}>Test</Button>}
      {s?.connected && <Button kind="ghost-danger" onClick={async () => { if (await ask(`Remove the ${p.label} key from this computer? Contracts already sent keep their status.`)) { await p.disconnect(ctx); refresh(); } }}>Disconnect</Button>}
    </div>
  );
}

function DocumensoForm() {
  const { ctx } = useApp();
  const [p, s, refresh] = useEsign('documenso');
  const [key, setKey] = useState('');
  const [where, setWhere] = useState(null); // 'self' | 'cloud'
  const [url, setUrl] = useState(null);
  const saved = s?.baseUrl || '';
  const mode = where || (saved && saved === DOCUMENSO_CLOUD ? 'cloud' : 'self');
  const address = mode === 'cloud' ? DOCUMENSO_CLOUD : (url ?? (saved === DOCUMENSO_CLOUD ? '' : saved));
  const changed = address !== saved;
  return (
    <>
      {!s?.connected && (
        <GuideLink anchor="e-signature-documenso">How to set this up</GuideLink>
      )}
      <div className="form">
        <Field label="Server">
          <Select value={mode} onChange={(v) => setWhere(v)} options={[['self', 'My own server (self-hosted)'], ['cloud', 'documenso.com (cloud)']]} />
        </Field>
        {mode === 'self' && <Field label="Server address" hint="The address clients open to sign, e.g. https://sign.kev-bot.me" wide><input value={address} placeholder="https://sign.kev-bot.me" onChange={(e) => setUrl(e.target.value)} /></Field>}
        <Field label="API token" hint={s?.connected ? 'Saved. Paste a new one to replace it.' : 'Starts with api_'} wide><input type="password" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
      </div>
      {s?.lastError && <div className="banner banner-danger">{s.lastError}</div>}
      <EsignActions p={p} s={s} refresh={refresh} canSave={!!address.trim() && (!!key.trim() || (s?.connected && changed))}
        save={async () => { await p.saveConfig(ctx, { apiKey: key || null, baseUrl: address }); setKey(''); setUrl(null); setWhere(null); }} />
    </>
  );
}

function DocusealForm() {
  const { ctx } = useApp();
  const [p, s, refresh] = useEsign('docuseal');
  const [key, setKey] = useState('');
  const [server, setServer] = useState(null);
  const base = server || s?.baseUrl || DOCUSEAL_SERVERS[0].id;
  const custom = !DOCUSEAL_SERVERS.some((x) => x.id === base);
  return (
    <>
      {!s?.connected && (
        <GuideLink anchor="using-docuseal-instead">How to set this up</GuideLink>
      )}
      <div className="form">
        <Field label="Server">
          <Select value={custom ? 'custom' : base} onChange={(v) => setServer(v === 'custom' ? 'https://' : v)} options={[...DOCUSEAL_SERVERS.map((x) => [x.id, x.label]), ['custom', 'Self-hosted…']]} />
        </Field>
        {custom && <Field label="Self-hosted API URL" hint="e.g. https://sign.example.com/api"><input value={base} onChange={(e) => setServer(e.target.value)} /></Field>}
        <Field label="API key" hint={s?.connected ? 'Saved. Paste a new one to replace it.' : ''} wide><input type="password" value={key} onChange={(e) => setKey(e.target.value)} /></Field>
      </div>
      <EsignActions p={p} s={s} refresh={refresh} canSave={!!key.trim() || !!(s?.connected && server)}
        save={async () => { await p.saveConfig(ctx, { apiKey: key || null, baseUrl: base }); setKey(''); }} />
    </>
  );
}

// ---------------------------------------------------------------- data
function Data() {
  const { host, session, store } = useApp();
  const { run, ask, toast } = useUi();
  const exportCsv = useCsvExport();
  const [backups, setBackups] = useState(null);
  const [conflicts, setConflicts] = useState(session.conflicts || []);
  const [device, setDevice] = useState(session.config.deviceName || '');
  const loadBackups = () => listBackups(host).then(setBackups).catch(() => setBackups([]));
  useEffect(() => { loadBackups(); session.refreshConflicts().then(setConflicts).catch(() => {}); }, []); // eslint-disable-line

  const changeFolder = () => run(async () => {
    const p = await host.pickFolder({ title: 'Choose the data folder' });
    if (!p) return;
    if (!(await ask(`Switch to ${p}? If that folder already has KBSP Studio data, it opens that data; otherwise it starts empty there. Your current folder is left as is.`))) return;
    await session.close();
    await host.configSet({ ...session.config, dataDir: p });
    window.location.reload();
  });
  const restore = (b) => run(async () => {
    if (!(await ask(`Replace the current data with the backup from ${b.name.replace(/^studio-|\.db$/g, '')}? The current data is backed up first.`, { danger: true, ok: 'Restore' }))) return;
    await session.restore(b.path);
    loadBackups();
    return true;
  }, (r) => (r ? 'Restored' : null));
  const year = String(new Date().getFullYear());

  return (
    <>
      <Card title="Data folder">
        <p><code className="path">{session.config.dataDir}</code></p>
        <div className="row">
          <Button onClick={() => host.reveal('studio.db')}>Show in file manager</Button>
          <Button kind="ghost" onClick={changeFolder}>Use a different folder…</Button>
        </div>
        <p className="hint">Keep this folder in Dropbox, Google Drive or Syncthing and choose the same folder on your other computer. Quit the app before switching computers so the sync app has a moment to upload.</p>
        <Field label="Name of this computer"><div className="row"><input value={device} onChange={(e) => setDevice(e.target.value)} /><Button small disabled={!device.trim() || device === session.config.deviceName} onClick={() => run(async () => { session.config.deviceName = device.trim(); await host.configSet(session.config); }, 'Saved. Shown to the other computer from the next start.')}>Save</Button></div></Field>
      </Card>

      {conflicts.length > 0 && (
        <Card title="Conflict copies">
          <p>Your sync app made these because the database changed on both computers. Usually the main copy is right. Open the one you want to keep; the other is moved to Backups, never deleted.</p>
          <ul className="plain-list">{conflicts.map((c) => (
            <li key={c.name || c} className="row between">
              <span><code>{c.name || c}</code> {c.mtimeMs ? <span className="muted small">changed {fmtAgo(new Date(c.mtimeMs).toISOString())}</span> : null}</span>
              <span className="row">
                <Button small onClick={() => run(async () => { if (!(await ask('Use this copy as the main database? The current one is backed up first.', { danger: true, ok: 'Use this copy' }))) return; await session.useConflictCopy(c.name || c); setConflicts(session.conflicts); return true; }, (r) => (r ? 'Switched to the conflict copy' : null))}>Use this copy</Button>
                <Button small kind="ghost" onClick={() => run(async () => { await session.dismissConflictCopy(c.name || c); setConflicts(session.conflicts); }, 'Moved to Backups')}>Keep main, archive this</Button>
              </span>
            </li>
          ))}</ul>
        </Card>
      )}

      <Card title="Backups" actions={<Button small onClick={() => run(async () => { await store.flush(); await backupNow(host, 'manual'); loadBackups(); }, 'Backed up')}>Back up now</Button>}>
        <p className="hint">One automatic backup a day, the last 30 kept, in the Backups folder inside the data folder.</p>
        {backups == null ? <p className="muted">Loading…</p> : backups.length === 0 ? <Empty>No backups yet.</Empty> : (
          <table className="table compact">
            <thead><tr><th>Backup</th><th className="num">Size</th><th /></tr></thead>
            <tbody>{backups.slice(0, 40).map((b) => (
              <tr key={b.name}><td><code>{b.name}</code></td><td className="num">{Math.round(b.size / 1024)} KB</td><td className="right"><Button small kind="ghost" onClick={() => restore(b)}>Restore</Button></td></tr>
            ))}</tbody>
          </table>
        )}
      </Card>

      <Card title="Export for bookkeeping">
        <div className="row wrap">
          <Button onClick={() => exportCsv('payments', year)}>Payments received ({year})</Button>
          <Button onClick={() => exportCsv('income', year)}>Income by month ({year})</Button>
          <Button onClick={() => exportCsv('jobs', year)}>Jobs ({year})</Button>
          <Button onClick={() => exportCsv('clients')}>Clients</Button>
        </div>
        <p className="hint">Other years: Payments page → pick the year → Export CSV.</p>
      </Card>

      <Card title="Import from the Contract Editor">
        <p className="hint">In the standalone Contract Editor, use “Download backup”, then pick that file here. Each contract becomes a client, a job and a contract. Importing the same file again skips what's already here.</p>
        <Button onClick={() => run(async () => {
          const path = await host.pickFile({ title: 'Contract Editor backup', filters: [{ name: 'JSON', extensions: ['json'] }] });
          if (!path) return null;
          return importEditorBackup(store, JSON.parse(bytesToText(await host.readPicked(path))));
        }, (r) => (r ? `Imported ${r.contracts} contracts (${r.clients} new clients, ${r.templates} templates)${r.skipped ? `, ${r.skipped} already here` : ''}` : null))}>Import backup file…</Button>
      </Card>
    </>
  );
}
