import { makeHost } from './host.js';

export async function createHost() {
  if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__ && window.__KBSP_MOBILE__) {
    const { mobileAdapter } = await import('./tauri-mobile.js');
    return makeHost(mobileAdapter);
  }
  if (typeof window !== 'undefined' && window.__TAURI_INTERNALS__) {
    const { tauriAdapter } = await import('./tauri.js');
    return makeHost(tauriAdapter);
  }
  const { bridgeAdapter } = await import('./bridge.js');
  return makeHost(bridgeAdapter);
}
