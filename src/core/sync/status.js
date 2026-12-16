// Lightweight sync status helpers shared by both the computer and phone apps.
// Kept separate from SyncSettings.jsx so mobile doesn't pull in QRCode, Help/README, or desktop integrations.
import { useEffect, useState } from 'react';
import { fmtAgo } from '../util.js';

export const DEFAULT_SYNC_URL = 'https://shots.kev-bot.me';

export function useSyncStatus(sync) {
  const [s, setS] = useState(sync ? sync.status : { state: 'off' });
  useEffect(() => {
    if (!sync) return undefined;
    setS(sync.status);
    const off = sync.on('status', (x) => setS({ ...x }));
    const refresh = () => {
      if (typeof document === 'undefined' || document.visibilityState !== 'hidden') setS((x) => ({ ...x }));
    };
    const t = setInterval(refresh, 30000);
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', refresh);
    return () => {
      off();
      clearInterval(t);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', refresh);
    };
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
