import React, { useState } from 'react';
import logo from '../assets/logo-128.png';
import { Button, Field } from '../components/ui.jsx';
import { fmtAgo } from '../core/util.js';

export function Setup({ host, session, onDone }) {
  const info = session.info || {};
  const [dir, setDir] = useState((session.config && session.config.dataDir) || info.defaultDataDir || '');
  const [device, setDevice] = useState((session.config && session.config.deviceName) || prettyHost(info.hostname, info.os));
  const pick = async () => {
    const p = await host.pickFolder({ title: 'Choose the KBSP Studio data folder', defaultPath: info.homeDir });
    if (p) setDir(p);
  };
  return (
    <div className="setup">
      <div className="setup-card">
        <div className="brand big"><img className="brand-mark" src={logo} alt="" /><div><b>KBSP Studio</b><small>kev_bot’s shots! photography</small></div></div>
        <h2>Where should your studio data live?</h2>
        <p>The database, contracts, receipts and backups all go in one folder. To use the app on both your Mac and your Ubuntu computer,
          pick a folder that Dropbox, Google Drive or Syncthing keeps in sync, and choose the same folder on the other computer.
          Use one computer at a time: the app warns you if the folder is already open on the other one.</p>
        <Field label="Data folder" wide>
          <div className="row"><input value={dir} onChange={(e) => setDir(e.target.value)} /><Button onClick={pick}>Choose…</Button></div>
        </Field>
        <Field label="Name for this computer" hint="Shown on the other computer if both try to open the data at once." wide>
          <input value={device} onChange={(e) => setDevice(e.target.value)} />
        </Field>
        <p className="hint">API keys and sign-ins (Google Calendar, Google reviews, Instagram, Home Assistant, Documenso, DocuSeal) are stored in this computer's keychain, never in the shared folder, so you connect them once on each computer.</p>
        <Button kind="primary" disabled={!dir.trim()} onClick={() => onDone(() => session.setup({ dataDir: dir.trim(), deviceName: device.trim() }))}>Open studio</Button>
      </div>
    </div>
  );
}

function prettyHost(h, os) {
  if (!h) return os === 'macos' ? 'Mac' : 'This computer';
  return h.replace(/\.local$/, '').replace(/-/g, ' ');
}

export function Locked({ lock, onOpen, onSwitch }) {
  return (
    <div className="setup">
      <div className="setup-card">
        <h2>KBSP Studio is open on {lock.device || lock.hostname}</h2>
        <p>It was opened {fmtAgo(lock.since)} and was last active {fmtAgo(lock.heartbeat)}. Using both computers at once makes your sync app
          create conflicting copies, and changes can be lost.</p>
        <p><b>Best:</b> quit KBSP Studio on {lock.device || 'the other computer'}, wait for your sync app to finish, then try again here.</p>
        <div className="row">
          <Button onClick={() => window.location.reload()}>Try again</Button>
          <Button kind="danger" onClick={onOpen}>Open anyway</Button>
          <Button kind="ghost" onClick={onSwitch}>Use a different folder</Button>
        </div>
        <p className="hint">“Open anyway” is safe if the other computer is off or asleep: when it wakes up it will notice and stop saving.</p>
      </div>
    </div>
  );
}
