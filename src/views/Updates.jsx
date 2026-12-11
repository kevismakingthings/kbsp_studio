import React, { useEffect, useState } from 'react';
import { useApp } from '../context.js';
import { Button, Card, Check, useUi } from '../components/ui.jsx';
import { RELEASES_URL } from '../core/updates.js';
import { fmtAgo } from '../core/util.js';

export function useUpdater(updater) {
  const [state, setState] = useState(updater ? updater.state : null);
  useEffect(() => (updater ? updater.subscribe(setState) : undefined), [updater]);
  return state;
}

const pct = (p) => (p == null ? '' : ` ${Math.round(p * 100)}%`);

// Sidebar: only shows up while there's something to say about an update.
export function UpdateBadge({ onOpen }) {
  const { updater, session } = useApp();
  const { run } = useUi();
  const s = useUpdater(updater);
  if (!s) return null;
  if (s.status === 'downloading') return <div className="update-badge muted">Downloading update…{pct(s.progress)}</div>;
  if (s.status === 'ready') {
    return (
      <div className="update-badge">
        <Button kind="primary" small className="btn-block" onClick={() => run(() => updater.restart(session))}>Restart to update</Button>
        <span className="muted">Version {s.version} is installed.</span>
      </div>
    );
  }
  if (s.status === 'available') return <button className="link update-badge small" onClick={onOpen}>Version {s.version} is available</button>;
  return null;
}

// Settings → Updates
export function UpdatesCard() {
  const { updater, session, host } = useApp();
  const { run } = useUi();
  const s = useUpdater(updater);
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);
  if (!s) return null;
  const busy = s.status === 'checking' || s.status === 'downloading';
  const notesUrl = s.version ? `${RELEASES_URL}/tag/v${s.version}` : RELEASES_URL;

  if (s.status === 'unsupported') {
    return (
      <Card title="Updates">
        <p>You're on version {s.current}. Updates install themselves in the installed app; this copy runs from source or in the browser preview.</p>
        <Button kind="ghost" onClick={() => host.openUrl(RELEASES_URL)}>See all versions on GitHub</Button>
      </Card>
    );
  }

  return (
    <Card title="Updates" actions={<Button small onClick={() => run(() => updater.check())} disabled={busy || s.status === 'ready'}>{s.status === 'checking' ? 'Checking…' : 'Check now'}</Button>}>
      <div className="stack">
        <p>You're on version <b>{s.current}</b>. New versions come from GitHub, where each one is checked against the app's signing key before it's installed.</p>
        {s.error && <div className="banner banner-danger">{s.error}</div>}
        {s.status === 'checking' && <p className="muted">Checking GitHub…</p>}
        {s.status === 'none' && <p>You have the latest version.{s.lastCheck && <span className="muted"> Checked {fmtAgo(new Date(s.lastCheck).toISOString())}.</span>}</p>}
        {(s.status === 'available' || s.status === 'downloading' || s.status === 'ready') && (
          <div className="update-box">
            <div className="row between wrap">
              <b>Version {s.version}</b>
              <Button kind="ghost" small onClick={() => host.openUrl(notesUrl)}>What's new</Button>
            </div>
            {s.notes && <div className="update-notes">{s.notes}</div>}
            {s.status === 'available' && (
              <div className="row">
                <Button kind="primary" onClick={() => run(() => updater.install(), 'Update installed. Restart to finish.')}>{updater.needsPassword ? 'Install (asks for your password)' : 'Install now'}</Button>
              </div>
            )}
            {s.status === 'downloading' && (
              <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((s.progress || 0) * 100)}>
                <span style={{ width: `${Math.round((s.progress || 0) * 100)}%` }} />
              </div>
            )}
            {s.status === 'ready' && (
              <div className="row wrap">
                <span>Installed. Restart KBSP Studio to start using it; your work is saved first.</span>
                <Button kind="primary" onClick={() => run(() => updater.restart(session))}>Restart now</Button>
              </div>
            )}
          </div>
        )}
        <Check checked={updater.auto} onChange={(v) => { updater.setAuto(v); tick((n) => n + 1); }}>Download and install updates automatically</Check>
        <p className="hint">
          {updater.needsPassword
            ? 'This copy was installed from the .deb file, so installing an update asks for your password. The app checks every few hours and tells you when one is ready, but waits for you to press Install. The AppImage version updates fully on its own.'
            : 'The app checks every few hours while it\'s open. An update downloads and installs in the background, and starts the next time you open the app (or when you press Restart).'}
        </p>
      </div>
    </Card>
  );
}
