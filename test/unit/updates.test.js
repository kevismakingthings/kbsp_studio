import test from 'node:test';
import assert from 'node:assert/strict';
import { Updater } from '../../src/core/updates.js';

function fakeStore() {
  const settings = new Map();
  return { getSetting: (k) => settings.get(k) ?? null, setSetting: (k, v) => settings.set(k, v) };
}
function fakeHost({ available = null, failCheck = null, failInstall = null } = {}) {
  const calls = { check: 0, install: 0, relaunch: 0 };
  const h = {
    calls,
    available,
    updates: {
      async check() { calls.check++; if (failCheck) throw new Error(failCheck); return h.available; },
      async install(onProgress) { calls.install++; onProgress(0.4); if (failInstall) throw new Error(failInstall); onProgress(1); },
      async relaunch() { calls.relaunch++; },
    },
  };
  return h;
}

test('updates: a background check installs a new version by itself, then waits for a restart', async () => {
  const host = fakeHost({ available: { version: '1.3.0', notes: 'Faster calendar' } });
  const u = new Updater({ host, store: fakeStore(), info: { version: '1.2.0', bundleType: 'appimage' } });
  const seen = [];
  u.subscribe((s) => seen.push(s.status));
  await u.check({ quiet: true });
  assert.equal(u.state.status, 'ready');
  assert.equal(u.state.version, '1.3.0');
  assert.equal(u.state.notes, 'Faster calendar');
  assert.deepEqual([...new Set(seen)], ['checking', 'available', 'downloading', 'ready']);
  assert.equal(host.calls.install, 1);
  // once it's installed, later checks don't download it again
  await u.check({ quiet: true });
  assert.equal(host.calls.check, 1);
  let closed = false;
  await u.restart({ close: async () => { closed = true; } });
  assert.ok(closed, 'saves and closes the data folder first');
  assert.equal(host.calls.relaunch, 1);
});

test('updates: nothing new, auto off, and the .deb (needs a password) wait for you', async () => {
  const none = new Updater({ host: fakeHost(), store: fakeStore(), info: { version: '1.2.0' } });
  await none.check();
  assert.equal(none.state.status, 'none');
  assert.ok(none.state.lastCheck);

  const store = fakeStore();
  const host = fakeHost({ available: { version: '1.3.0' } });
  const off = new Updater({ host, store, info: { version: '1.2.0', bundleType: 'app' } });
  off.setAuto(false);
  assert.equal(off.auto, false);
  await off.check({ quiet: true });
  assert.equal(off.state.status, 'available');
  assert.equal(host.calls.install, 0);
  off.setAuto(true); // turning it back on installs what's waiting
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(off.state.status, 'ready');

  const debHost = fakeHost({ available: { version: '1.3.0' } });
  const deb = new Updater({ host: debHost, store: fakeStore(), info: { version: '1.2.0', bundleType: 'deb' } });
  assert.ok(deb.needsPassword);
  await deb.check({ quiet: true });
  assert.equal(deb.state.status, 'available');
  assert.equal(debHost.calls.install, 0, "the .deb never asks for a password out of the blue");
  await deb.install();
  assert.equal(deb.state.status, 'ready');
});

test('updates: errors are explained, and a failed install can be retried', async () => {
  const off = new Updater({ host: fakeHost({ failCheck: 'error sending request for url' }), store: fakeStore(), info: { version: '1.2.0' } });
  await off.check();
  assert.equal(off.state.status, 'error');
  assert.match(off.state.error, /Couldn't reach GitHub/);

  const host = fakeHost({ available: { version: '1.3.0' }, failInstall: 'signature verification failed' });
  const u = new Updater({ host, store: fakeStore(), info: { version: '1.2.0', bundleType: 'appimage' } });
  await u.check({ quiet: true });
  assert.equal(u.state.status, 'available', 'back to "available" so you can try again');
  assert.match(u.state.error, /signature check/);

  const plain = new Updater({ host: { updates: null }, store: fakeStore(), info: { version: '1.2.0' } });
  assert.equal(plain.state.status, 'unsupported');
  assert.equal(await plain.check(), null);
});

test('android update check: a newer version is offered, the same one or a bad file is not', async () => {
  const { checkAndroidUpdate, ANDROID_LATEST_URL } = await import('../../src/mobile/updates.js');
  const asked = [];
  const host = (status, text) => ({ http: async (req) => { asked.push(req.url); return { status, ok: status === 200, text, json: () => { try { return JSON.parse(text); } catch { return null; } } }; } });
  const latest = JSON.stringify({ version: '1.6.1', url: 'https://github.com/kevismakingthings/kbsp_studio/releases/download/v1.6.1/KBSP.Studio_1.6.1.apk', notes: 'Faster sync' });
  assert.deepEqual(await checkAndroidUpdate(host(200, latest), '1.6.0'), { version: '1.6.1', url: 'https://github.com/kevismakingthings/kbsp_studio/releases/download/v1.6.1/KBSP.Studio_1.6.1.apk', notes: 'Faster sync' });
  assert.equal(asked[0], ANDROID_LATEST_URL);
  assert.equal(await checkAndroidUpdate(host(200, latest), '1.6.1'), null);
  assert.equal(await checkAndroidUpdate(host(200, latest), '1.10.0'), null, 'compares numbers, not text');
  assert.equal(await checkAndroidUpdate(host(200, '<html>not json'), '1.6.0'), null);
  assert.equal(await checkAndroidUpdate(host(200, JSON.stringify({ version: '9.0.0', url: 'http://evil.example/x.apk' })), '1.6.0'), null, 'only GitHub release downloads');
  assert.equal(await checkAndroidUpdate(host(404, ''), '1.6.0'), null);
  assert.equal(await checkAndroidUpdate({ http: async () => { throw new Error('offline'); } }, '1.6.0'), null);
});
