// The phone app updates from GitHub releases: each release has latest-android.json
// ({ version, url, notes }) next to the signed APK. Android installs an APK the person opens.
export const ANDROID_LATEST_URL = 'https://github.com/kevismakingthings/kbsp_studio/releases/latest/download/latest-android.json';
const APK_PREFIX = 'https://github.com/kevismakingthings/kbsp_studio/releases/download/';

const parts = (v) => String(v || '').replace(/^v/, '').split(/[.-]/).slice(0, 3).map((n) => parseInt(n, 10) || 0);
export function isNewer(a, b) {
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

// -> { version, url, notes } when a newer version is out, else null (also when offline).
export async function checkAndroidUpdate(host, current) {
  try {
    const r = await host.http({ url: ANDROID_LATEST_URL, timeoutMs: 20000 });
    if (r.status !== 200) return null;
    const j = r.json();
    if (!j || typeof j.version !== 'string' || typeof j.url !== 'string' || !j.url.startsWith(APK_PREFIX)) return null;
    return isNewer(j.version, current) ? { version: j.version, url: j.url, notes: j.notes || '' } : null;
  } catch {
    return null;
  }
}
