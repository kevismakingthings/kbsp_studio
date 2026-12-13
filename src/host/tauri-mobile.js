// The Android app's native side: the same Rust commands as the computer app (src-tauri/src/lib.rs),
// minus the photo library, keychain and Google sign-in. Secrets are kept in a private file in the
// app's own folder. No folder picker (the studio lives in the app's folder) and no self-updater
// (the phone app checks GitHub itself; see src/mobile/updates.js).
import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open, save } from '@tauri-apps/plugin-dialog';
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification';
import { scan, Format, checkPermissions, requestPermissions } from '@tauri-apps/plugin-barcode-scanner';

let notifyAllowed = null;

export const mobileAdapter = {
  kind: 'tauri-mobile',
  mobile: true,
  invoke: (cmd, args) => invoke(cmd, args),
  async pickFile({ title, filters } = {}) {
    const r = await open({ directory: false, multiple: false, title, filters });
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
    return getCurrentWindow().onCloseRequested(async () => { await fn(); });
  },
  closeWindow: () => getCurrentWindow().close(),
  // Opens the camera full screen and returns the text of the first QR code it sees.
  async scanQr() {
    let p = await checkPermissions();
    if (p !== 'granted') p = await requestPermissions();
    if (p !== 'granted') throw new Error('KBSP Studio needs the camera to scan the code. Allow it in Android settings, or type the code instead.');
    const r = await scan({ formats: [Format.QRCode], windowed: false });
    return r?.content || '';
  },
};
