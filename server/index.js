// Start KBSP Sync. Settings come from the environment (see server/compose.yml).
import path from 'node:path';
import { createRequire } from 'node:module';
import { createSyncServer } from './app.js';

const require = createRequire(import.meta.url);
// Only the services worker needs sql.js: it is loaded when the worker starts, so a broken one
// leaves plain sync running (the failure is logged).
async function loadSql() {
  const initSqlJs = require('sql.js');
  const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'));
  return initSqlJs({ locateFile: (f) => path.join(wasmDir, f) });
}

const srv = createSyncServer({
  dbPath: process.env.KBSP_SYNC_DB || '/data/sync.db',
  adminPassword: process.env.KBSP_SYNC_PASSWORD,
  worker: { loadSql },
});
const port = Number(process.env.PORT || 8787);
srv.listen(port, process.env.HOST || '0.0.0.0').then(() => console.log(`KBSP Sync listening on port ${port}`)).catch((e) => { console.error('KBSP Sync could not start:', e && e.message); process.exit(1); });
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => srv.close().then(() => process.exit(0)));
