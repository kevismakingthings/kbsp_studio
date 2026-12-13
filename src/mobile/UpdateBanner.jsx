// "Version X is ready: Update": checks GitHub when the app opens and twice a day after. Tapping it
// opens the APK; Android's downloader then offers to install it over this version.
import React, { useEffect, useState } from 'react';
import { useApp } from '../context.js';
import { checkAndroidUpdate } from './updates.js';

const EVERY_MS = 12 * 3600 * 1000;

export function UpdateBanner() {
  const { host, session } = useApp();
  const [update, setUpdate] = useState(null);
  useEffect(() => {
    if (!host.mobile) return undefined; // only the installed phone app
    const current = session.info?.version;
    const check = () => checkAndroidUpdate(host, current).then(setUpdate);
    check();
    const t = setInterval(check, EVERY_MS);
    return () => clearInterval(t);
  }, [host, session]);
  if (!update) return null;
  return (
    <div className="m-banner info">
      <span>Version {update.version} is ready.</span>
      <button type="button" className="btn btn-small btn-primary" onClick={() => host.openUrl(update.url)}>Update</button>
    </div>
  );
}
