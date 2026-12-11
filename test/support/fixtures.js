import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from './node-host.js';

export async function openSession(opts = {}) {
  const SQL = await loadSql();
  const host = nodeHost({ hostname: opts.hostname || 'test-box' });
  if (opts.config) await host.configSet(opts.config);
  const s = new Session(host, SQL);
  await s.start();
  const dir = opts.dir || tmpDir();
  await s.setup({ dataDir: dir, deviceName: 'Test' });
  return { session: s, store: s.store, host, dir };
}
