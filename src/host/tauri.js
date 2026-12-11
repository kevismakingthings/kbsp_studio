import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';

let notifyAllowed = null;
let pendingUpdate = null; // the Update object from the last check

export const tauriAdapter = {
  kind: 'tauri',
  invoke: (cmd, args) => invoke(cmd, args),
  async pickFolder({ title, defaultPath } = {}) {
    const r = await open({ directory: true, multiple: false, title, defaultPath });
    return typeof r === 'string' ? r : null;
  },
  async pickFile({ title, filters, defaultPath } = {}) {
    const r = await open({ directory: false, multiple: false, title, filters, defaultPath });
    return typeof r === 'string' ? r : null;
  },
  async pickSave({ title, filters, defaultPath } = {}) {
    return (await save({ title, filters, defaultPath })) || null;
  },
  async notify(title, body) {
    if (notifyAllowed === null) {
      notifyAllowed = await isPermissionGranted();
      if (!notifyAllowed) notifyAllowed = (await requestPermission()) === 'granted';
    }
    if (notifyAllowed) sendNotification({ title, body });
  },
  onCloseRequested(fn) {
    // Tauri waits for the handler to finish, then closes the window.
    return getCurrentWindow().onCloseRequested(async () => { await fn(); });
  },
  closeWindow: () => getCurrentWindow().close(),
  updates: {
    // Asks GitHub (latest.json on the newest release) whether there's a newer version for this computer.
    async check() {
      if (pendingUpdate) { try { await pendingUpdate.close(); } catch { /* already released */ } }
      pendingUpdate = await check({ timeout: 30000 });
      return pendingUpdate ? { version: pendingUpdate.version, date: pendingUpdate.date || null, notes: pendingUpdate.body || '' } : null;
    },
    // Downloads the update, checks its signature, and installs it. It takes effect on the next start.
    async install(onProgress) {
      if (!pendingUpdate) throw new Error('No update to install. Check for updates first.');
      let total = 0;
      let got = 0;
      await pendingUpdate.downloadAndInstall((e) => {
        if (e.event === 'Started') total = e.data.contentLength || 0;
        else if (e.event === 'Progress') { got += e.data.chunkLength; onProgress?.(total ? Math.min(1, got / total) : null); }
        else if (e.event === 'Finished') onProgress?.(1);
      });
    },
    relaunch: () => relaunch(),
  },
};
