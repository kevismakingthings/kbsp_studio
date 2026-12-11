// A host for node tests: same API as the app's host, backed by the node commands.
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { makeHost } from '../../src/host/host.js';
import { createCommands } from './commands.js';

const require = createRequire(import.meta.url);

export async function loadSql() {
  const initSqlJs = require('sql.js');
  const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));
  return initSqlJs({ locateFile: (f) => path.join(wasmDir, f) });
}

export function tmpDir(prefix = 'kbsp-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function nodeHost(opts = {}) {
  const configDir = opts.configDir || tmpDir('kbsp-config-');
  const commands = createCommands({ configDir, ...opts });
  const host = makeHost({
    kind: 'node',
    invoke: (cmd, args) => commands.invoke(cmd, args),
    pickFolder: (o) => commands.invoke('dialog_pick', { kind: 'folder', ...o }),
    pickFile: (o) => commands.invoke('dialog_pick', { kind: 'file', ...o }),
    pickSave: (o) => commands.invoke('dialog_pick', { kind: 'save', ...o }),
    notify: (title, body) => commands.invoke('notify', { title, body }),
    onCloseRequested: () => () => {},
    closeWindow: () => {},
  });
  host.commands = commands;
  return host;
}
