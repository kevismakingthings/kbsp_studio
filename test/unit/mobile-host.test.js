import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHost } from '../../src/host/host.js';

// The phone's adapter: no photo library, no folder picker, no self-updater; it can scan a QR code.
function phoneAdapter() {
  const calls = [];
  return {
    calls,
    adapter: {
      kind: 'tauri-mobile',
      mobile: true,
      invoke: async (cmd, args) => { calls.push([cmd, args]); return null; },
      pickFile: async () => null,
      pickSave: async () => null,
      notify: async () => {},
      onCloseRequested: () => () => {},
      closeWindow: async () => {},
      scanQr: async () => 'kbsp-sync:https://studio.kev-bot.me#ABCD2345',
    },
  };
}

test('phone host has no photo library, folder picker or updater, and can scan and share', async () => {
  const { adapter, calls } = phoneAdapter();
  const host = makeHost(adapter);
  assert.equal(host.kind, 'tauri-mobile');
  assert.equal(host.mobile, true);
  assert.equal(host.photos, null);
  assert.equal(host.pickFolder, null);
  assert.equal(host.updates, null);
  assert.equal(await host.scanQr(), 'kbsp-sync:https://studio.kev-bot.me#ABCD2345');
  await host.share({ path: 'Clients/Nathan Park/contract.pdf', title: 'Contract' });
  assert.deepEqual(calls.at(-1), ['open_path', { rel: 'Clients/Nathan Park/contract.pdf' }]);
  await host.openUrl('tel:+15555550100');
  assert.deepEqual(calls.at(-1), ['open_url', { url: 'tel:+15555550100' }]);
});

test('computer host keeps the photo library and folder picker, and has no QR scanner', () => {
  const host = makeHost({ kind: 'tauri', invoke: async () => null, pickFolder: async () => '/x' });
  assert.equal(host.mobile, false);
  assert.equal(typeof host.photos.scan, 'function');
  assert.equal(typeof host.pickFolder, 'function');
  assert.equal(host.scanQr, null);
});
