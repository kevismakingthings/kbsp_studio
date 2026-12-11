// Keeps KBSP Studio up to date from the GitHub releases of kevismakingthings/kbsp_studio.
// The Tauri updater plugin does the work (download, signature check, install); this decides when.
//
// Status: idle → checking → none | available → downloading → ready (restart to finish), or error.
// Updates install by themselves when "auto" is on, except where installing needs your password
// (the Ubuntu .deb): there the app asks first.
export const RELEASES_URL = 'https://github.com/kevismakingthings/kbsp_studio/releases';
export const FIRST_CHECK_MS = 20 * 1000;
export const CHECK_EVERY_MS = 4 * 60 * 60 * 1000;

export class Updater {
  constructor({ host, store, info = {}, now = () => Date.now() }) {
    this.host = host;
    this.store = store;
    this.now = now;
    this.bundleType = info.bundleType || null;
    this.listeners = new Set();
    this.timers = [];
    this.state = {
      status: host.updates ? 'idle' : 'unsupported',
      current: info.version || '',
      version: null,
      notes: '',
      progress: null,
      error: null,
      lastCheck: null,
    };
  }

  get supported() { return !!this.host.updates; }
  // A .deb update is installed with dpkg, which asks for your password, so it never starts on its own.
  get needsPassword() { return this.bundleType === 'deb'; }
  get auto() { return (this.store.getSetting('updates') || {}).auto !== false; }
  setAuto(on) {
    this.store.setSetting('updates', { ...(this.store.getSetting('updates') || {}), auto: !!on });
    this.emit();
    if (on && this.state.status === 'available' && !this.needsPassword) this.install().catch(() => {});
  }

  subscribe(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit() { for (const fn of this.listeners) fn(this.state); }
  set(patch) { this.state = { ...this.state, ...patch }; this.emit(); }

  // quiet: a background check (no error shown in the sidebar; may install by itself).
  async check({ quiet = false } = {}) {
    if (!this.supported) return null;
    const busy = ['checking', 'downloading', 'ready'];
    if (busy.includes(this.state.status)) return this.state;
    const before = this.state.status;
    this.set({ status: 'checking', error: null });
    let found;
    try {
      found = await this.host.updates.check();
    } catch (e) {
      this.set({ status: quiet && before !== 'idle' ? before : 'error', error: friendly(e), lastCheck: this.now() });
      return this.state;
    }
    if (!found) {
      this.set({ status: 'none', version: null, notes: '', lastCheck: this.now() });
      return this.state;
    }
    this.set({ status: 'available', version: found.version, notes: found.notes || '', lastCheck: this.now() });
    if (quiet && this.auto && !this.needsPassword) await this.install().catch(() => {});
    return this.state;
  }

  async install() {
    if (this.state.status !== 'available') return this.state;
    this.set({ status: 'downloading', progress: 0, error: null });
    try {
      await this.host.updates.install((p) => this.set({ progress: p }));
    } catch (e) {
      this.set({ status: 'available', progress: null, error: friendly(e) });
      throw e;
    }
    this.set({ status: 'ready', progress: 1 });
    return this.state;
  }

  // Saves and closes the data folder (releasing the lock), then starts the new version.
  async restart(session) {
    if (session) await session.close();
    await this.host.updates.relaunch();
  }

  start() {
    if (!this.supported || this.timers.length) return;
    this.timers.push(setTimeout(() => this.check({ quiet: true }), FIRST_CHECK_MS));
    this.timers.push(setInterval(() => this.check({ quiet: true }), CHECK_EVERY_MS));
  }
  stop() {
    for (const t of this.timers) { clearTimeout(t); clearInterval(t); }
    this.timers = [];
  }
}

function friendly(e) {
  const m = String((e && e.message) || e || '');
  if (/signature/i.test(m)) return "The downloaded update didn't pass the signature check, so it wasn't installed.";
  if (/network|connect|dns|timed? ?out|error sending request|offline/i.test(m)) return "Couldn't reach GitHub to check for updates. Check the internet connection.";
  if (/pkexec|authenticat|dismissed|not authorized|permission/i.test(m)) return 'The update needs your password to install, and it wasn\'t entered.';
  return m || 'Something went wrong with the update.';
}
