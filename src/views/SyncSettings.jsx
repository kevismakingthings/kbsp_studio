// Settings → Sync: connect this computer to KBSP Sync, add a phone, remove devices.
import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { RefreshCw, Smartphone } from 'lucide-react';
import { useApp } from '../context.js';
import { Button, Card, Field, Pill, useUi } from '../components/ui.jsx';
import { GuideLink } from './Help.jsx';
import { fmtAgo } from '../core/util.js';
import { localState } from '../core/sync/local.js';
import { SyncClient } from '../core/sync/client.js';

export const DEFAULT_SYNC_URL = 'https://studio.kev-bot.me';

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
