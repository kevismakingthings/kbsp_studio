// Start KBSP Sync. Settings come from the environment (see server/compose.yml).
import { createSyncServer } from './app.js';

const srv = createSyncServer({
  dbPath: process.env.KBSP_SYNC_DB || '/data/sync.db',
  adminPassword: process.env.KBSP_SYNC_PASSWORD,
});
const port = Number(process.env.PORT || 8787);
srv.listen(port, process.env.HOST || '0.0.0.0').then(() => console.log(`KBSP Sync listening on port ${port}`));
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => srv.close().then(() => process.exit(0)));
