// First run: connect this phone to KBSP Sync with a code from a computer (Settings → Sync → Add a phone).
import React, { useState } from 'react';
import { ScanLine } from 'lucide-react';
import { useApp } from '../context.js';
import { Button, Field, useUi } from '../components/ui.jsx';
import { DEFAULT_SYNC_URL } from '../views/SyncSettings.jsx';

// "kbsp-sync:https://studio.kev-bot.me#ABCD2345" (the QR code) -> { url, code }
export function parsePairingQr(text) {
  const m = /^kbsp-sync:(https?:\/\/[^#\s]+)#([a-z0-9 ]{8,9})$/i.exec(String(text || '').trim());
  return m ? { url: m[1], code: m[2] } : null;
}
export const cleanCode = (c) => String(c || '').replace(/[\s-]/g, '').toUpperCase();

export function Pair({ onPaired }) {
  const { host, sync } = useApp();
  const { run, toast } = useUi();
  const [f, setF] = useState({ url: DEFAULT_SYNC_URL, code: '', name: 'Phone' });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  const connect = async (url, code) => {
    setBusy(true);
    const ok = await run(async () => {
      await sync.pair({ url: url.trim(), code: cleanCode(code), deviceName: f.name.trim() || 'Phone' });
      return true;
    }, 'Connected');
    setBusy(false);
    if (ok) onPaired();
  };
  const scan = async () => {
    const text = await run(() => host.scanQr());
    if (text == null) return;
    const p = parsePairingQr(text);
    if (!p) return toast("That isn't a KBSP Studio pairing code.", { error: true });
    setF((x) => ({ ...x, url: p.url, code: p.code }));
    connect(p.url, p.code);
  };

  return (
    <div className="m-pair">
      <h1>KBSP Studio</h1>
      <p>Connect this phone to your studio. On your computer, open <b>Settings → Sync</b> and choose <b>Add a phone</b>.</p>
      {host.scanQr && <Button kind="primary" className="m-wide" disabled={busy} onClick={scan}><ScanLine size={18} aria-hidden /> Scan code</Button>}
      <div className="m-card stack">
        {host.scanQr && <p className="hint">Or type it in:</p>}
        <Field label="Server address"><input type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" value={f.url} onChange={set('url')} /></Field>
        <Field label="Pairing code" hint="8 letters and numbers, shown on the computer."><input autoCapitalize="characters" autoCorrect="off" autoComplete="off" value={f.code} onChange={set('code')} /></Field>
        <Field label="Name for this phone"><input value={f.name} onChange={set('name')} /></Field>
        <Button kind="primary" disabled={busy || !f.url.trim() || cleanCode(f.code).length !== 8} onClick={() => connect(f.url, f.code)}>{busy ? 'Connecting…' : 'Connect'}</Button>
      </div>
    </div>
  );
}
