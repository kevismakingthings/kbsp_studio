// Runs the app in an ordinary browser tab against test/bridge-server.js, which implements the
// same commands as the Rust side in node. Used for automated UI tests and quick previews.
export const bridgeAdapter = {
  kind: 'bridge',
  async invoke(cmd, args) {
    const r = await fetch('/__host/invoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cmd, args }),
    });
    const out = await r.json();
    if (!out.ok) throw new Error(out.error);
    return out.value;
  },
  pickFolder(opts) { return this.invoke('dialog_pick', { kind: 'folder', ...opts }); },
  pickFile(opts) { return this.invoke('dialog_pick', { kind: 'file', ...opts }); },
  pickSave(opts) { return this.invoke('dialog_pick', { kind: 'save', ...opts }); },
  notify(title, body) { return this.invoke('notify', { title, body }); },
  onCloseRequested(fn) {
    window.addEventListener('beforeunload', () => { fn(); });
    return () => {};
  },
  closeWindow() { window.close(); },
  updates: {
    check() { return bridgeAdapter.invoke('update_check', {}); },
    async install(onProgress) { onProgress?.(0.5); await bridgeAdapter.invoke('update_install', {}); onProgress?.(1); },
    relaunch() { return bridgeAdapter.invoke('app_relaunch', {}); },
  },
};
