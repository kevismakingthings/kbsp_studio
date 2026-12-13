// Settings → Sync: connect this computer to KBSP Sync, add a phone, remove devices.
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { RefreshCw, Smartphone } from 'lucide-react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Field, Pill, useUi } from '../components/ui.jsx';
import { GuideLink } from './Help.jsx';
import { fmtAgo } from '../core/util.js';
import { localState } from '../core/sync/local.js';
import { SyncClient } from '../core/sync/client.js';
import { SERVER_SERVICES, SERVICE_LABELS, serverServices } from '../core/services.js';
import { serviceSecrets, serverKeyStale } from '../core/serverkeys.js';

export const DEFAULT_SYNC_URL = 'https://shots.kev-bot.me';

export function useSyncStatus(sync) {
  const [s, setS] = useState(sync ? sync.status : { state: 'off' });
  useEffect(() => {
    if (!sync) return undefined;
    setS(sync.status);
    const off = sync.on('status', (x) => setS({ ...x }));
    const t = setInterval(() => setS((x) => ({ ...x })), 30000);
    return () => { off(); clearInterval(t); };
  }, [sync]);
  return s;
}

export function syncLabel(s) {
  if (s.state === 'syncing') return 'Syncing…';
  if (s.state === 'ok') return s.lastSyncAt ? `Synced ${fmtAgo(s.lastSyncAt)}` : 'Synced';
  if (s.state === 'offline') return 'Sync offline';
  if (s.state === 'disconnected') return 'Sync disconnected';
  return null;
}

export function SyncSettings() {
  const { ctx, sync, session } = useApp();
  const { run, ask } = useUi();
  const status = useSyncStatus(sync);
  const connected = SyncClient.configured(ctx);
  const [form, setForm] = useState({ url: DEFAULT_SYNC_URL, password: '', deviceName: session.config.deviceName || 'Computer' });
  const [devices, setDevices] = useState(null);
  const [code, setCode] = useState(null);
  const me = localState(ctx.store).deviceId;
  const loadDevices = () => sync.devices().then(setDevices).catch(() => setDevices(null));
  useEffect(() => { if (connected && status.state !== 'disconnected') loadDevices(); }, [connected, status.state]); // eslint-disable-line

  if (!connected || status.state === 'off') {
    const connect = () => run(async () => {
      await sync.connect(form);
      sync.start();
      setForm((f) => ({ ...f, password: '' }));
    }, 'Connected');
    return (
      <Card title="Sync with your phone">
        <div className="stack">
          <p>KBSP Sync runs on your server and keeps this computer, your other computer and your phone in step, even when they're used at the same time. <GuideLink anchor="phone-app-and-sync">How to set it up</GuideLink></p>
          <Field label="Server address" wide><input value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} /></Field>
          <div className="grid2">
            <Field label="Server password" hint="The KBSP_SYNC_PASSWORD you set on the server. Only needed once."><input type="password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Name for this computer"><input value={form.deviceName} onChange={(e) => setForm({ ...form, deviceName: e.target.value })} /></Field>
          </div>
          <div className="row"><Button kind="primary" disabled={!form.url || !form.password} onClick={connect}>Connect</Button></div>
        </div>
      </Card>
    );
  }

  const addPhone = () => run(async () => setCode(await sync.newPairingCode()));
  const remove = (d) => run(async () => {
    if (!(await ask(`Remove ${d.name} from sync? It stops getting changes until it's connected again.`, { ok: 'Remove', danger: true }))) return;
    await sync.revoke(d.deviceId);
    await loadDevices();
  }, `${d.name} removed`);
  const disconnect = () => run(async () => {
    if (!(await ask('Stop syncing this computer? Your data stays here; the phone and other computers keep syncing with each other.', { ok: 'Disconnect', danger: true }))) return;
    await sync.disconnect();
  });
  const tone = { ok: 'good', syncing: 'muted', offline: 'bad', disconnected: 'bad' }[status.state] || 'muted';
  return (
    <>
      <Card title={<>Sync <Pill tone={tone}>{syncLabel(status)}</Pill></>} actions={<Button small onClick={() => sync.syncOnce()} disabled={status.state === 'syncing' || status.state === 'disconnected'}><RefreshCw size={14} aria-hidden /> Sync now</Button>}>
        <div className="stack">
          <p className="hint">Connected to <b>{sync.url}</b>.</p>
          {status.error && status.state !== 'ok' && <div className="banner banner-danger">{status.error}</div>}
          {status.state === 'disconnected' && <div className="row"><Button kind="primary" onClick={() => run(() => sync.disconnect())}>Connect again</Button></div>}
          <div className="row"><Button kind="ghost-danger" onClick={disconnect}>Disconnect this computer</Button></div>
        </div>
      </Card>
      {status.state !== 'disconnected' && <ServerServices />}
      {status.state !== 'disconnected' && (
        <Card title="Devices" actions={<Button small kind="primary" onClick={addPhone}><Smartphone size={14} aria-hidden /> Add a phone</Button>}>
          <div className="stack">
            {code && <PairingCode url={sync.url} code={code} onDone={() => { setCode(null); loadDevices(); }} />}
            {devices === null ? <p className="muted">Can't reach the server right now.</p> : (
              <ul className="sync-devices">
                {devices.map((d) => (
                  <li key={d.deviceId} className="row">
                    <b>{d.name}</b>{d.deviceId === me && <Pill tone="muted">this computer</Pill>}
                    <span className="muted">last seen {d.lastSeen ? fmtAgo(d.lastSeen) : 'never'}</span>
                    {d.deviceId !== me && <Button small kind="ghost-danger" onClick={() => remove(d)}>Remove</Button>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      )}
    </>
  );
}

// The server's worker sends phone replies and contracts with keys handed over from this computer.
// Switching asks for the server password each time; it goes to the server and is not kept here.
function ServerServices() {
  const { ctx, sync } = useApp();
  const { run, ask } = useUi();
  const store = useStore(['settings']);
  const svc = serverServices(store);
  const [pending, setPending] = useState({}); // name -> on, until the server says so
  const [stale, setStale] = useState({});
  const fps = SERVER_SERVICES.map((n) => (svc[n] || {}).fingerprint || '').join('|');
  useEffect(() => {
    let live = true;
    Promise.all(SERVER_SERVICES.map((n) => serverKeyStale(ctx, n).catch(() => false)))
      .then((r) => { if (live) setStale(Object.fromEntries(SERVER_SERVICES.map((n, i) => [n, r[i]]))); });
    return () => { live = false; };
  }, [ctx, fps]);
  const ons = SERVER_SERVICES.map((n) => !!(svc[n] || {}).on).join('|');
  useEffect(() => { // the server caught up: show what it says from now on
    const left = Object.fromEntries(Object.entries(pending).filter(([n, on]) => !!(svc[n] || {}).on !== on));
    if (Object.keys(left).length !== Object.keys(pending).length) setPending(left);
  }, [ons, pending]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggle = (name, on) => run(async () => {
    const label = SERVICE_LABELS[name];
    const keys = on ? await serviceSecrets(ctx, name) : null; // "Connect … on this computer first."
    const password = await ask(on
      ? `The server password (KBSP_SYNC_PASSWORD) is needed to hand this computer's ${label} key to the server.`
      : `The server password (KBSP_SYNC_PASSWORD) is needed to remove the ${label} key from the server.`,
    { title: on ? `Turn on ${label}` : `Turn off ${label}`, ok: on ? 'Turn on' : 'Turn off', input: '', inputType: 'password' });
    if (!password) return null;
    if (on) await sync.setServerService(name, { password, ...keys });
    else await sync.removeServerService(name, password);
    setPending((p) => ({ ...p, [name]: on }));
    // the server publishes its state a moment later
    for (const ms of [1500, 4000]) setTimeout(() => sync.syncOnce(), ms);
    return on ? `${label}: on` : `${label}: off`;
  }, (m) => m);

  return (
    <Card title="Server services">
      <div className="stack">
        <p className="hint">Reply to Instagram DMs and send contracts from your phone with this computer closed: the server sends them with this computer's keys.</p>
        {SERVER_SERVICES.map((name) => {
          const s = svc[name] || {};
          const on = name in pending ? pending[name] : !!s.on;
          return (
            <div key={name} className="stack">
              <div className="row">
                <label className="check">
                  <input type="checkbox" role="switch" checked={on} onChange={(e) => toggle(name, e.target.checked)} /> {SERVICE_LABELS[name]}
                </label>
                {s.on && <Pill tone="good">Running on the server</Pill>}
              </div>
              {s.on && s.lastError && <div className="banner banner-danger">{s.lastError}</div>}
              {s.on && stale[name] && <div className="banner">The server has an older key. Turn the switch off and on to update it.</div>}
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function PairingCode({ url, code, onDone }) {
  const canvas = useRef(null);
  const [left, setLeft] = useState(() => Date.parse(code.expiresAt) - Date.now());
  useEffect(() => {
    if (canvas.current) QRCode.toCanvas(canvas.current, `kbsp-sync:${url}#${code.code}`, { width: 200, margin: 1 }).catch(() => {});
    const t = setInterval(() => setLeft(Date.parse(code.expiresAt) - Date.now()), 1000);
    return () => clearInterval(t);
  }, [url, code]);
  const mins = Math.max(0, Math.floor(left / 60000)), secs = Math.max(0, Math.floor((left % 60000) / 1000));
  return (
    <div className="pairing">
      <canvas ref={canvas} aria-label="Pairing QR code" />
      <div className="stack">
        <p>In KBSP Studio on your phone, choose <b>Scan code</b> and point it at this. Or type the server address and this code:</p>
        <p className="pairing-code">{code.code.replace(/^(.{4})/, '$1 ')}</p>
        <p className="hint">{left > 0 ? `Works once, for ${mins}:${String(secs).padStart(2, '0')} more.` : 'This code has expired. Make a new one.'}</p>
        <div className="row"><Button small onClick={onDone}>Done</Button></div>
      </div>
    </div>
  );
}
