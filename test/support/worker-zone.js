// Run by worker.test.js in a child process started with TZ=UTC (like the server's container):
// the worker takes the time zone a computer hands over. Prints what it saw as JSON.
import { loadSql, tmpDir } from './node-host.js';
import { startMockApis } from './mock-apis.js';
import { createWorker } from '../../server/worker.js';
import { documenso } from '../../src/core/integrations/documenso.js';
import { localDate } from '../../src/core/util.js';

const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
// 6 pm on Dec 13 in California, already Dec 14 in UTC
const EVENING = '2026-12-14T02:00:00.000Z';
const out = { start: { tz: process.env.TZ || null, zone: zone(), date: localDate(EVENING) } };
const mock = await startMockApis();
const SQL = await loadSql();
const dir = tmpDir('kbsp-worker-zone-');
try {
  const w = await createWorker({ dir, SQL, endpoints: mock.endpoints });
  // a zone that isn't real is ignored
  await w.setService('instagram', { secrets: { instagram_token: '{"access_token":"IGx","kind":"instagram"}' }, settings: { timeZone: 'Mars/Olympus_Mons' } });
  out.bogus = { tz: process.env.TZ || null, zone: zone() };
  await w.setService('esign', { secrets: { documenso_api_token: mock.state.documenso.token }, settings: { provider: 'documenso', baseUrl: mock.documensoBase, timeZone: 'America/Los_Angeles' } });
  out.handed = { tz: process.env.TZ || null, zone: zone(), date: localDate(EVENING) };
  const anchor = { page: 1, x: 50, y: 600, w: 200, h: 30 };
  await documenso.create(w.ctx, {
    title: 'Zone check', fileName: 'ZONE.pdf', bytes: new TextEncoder().encode('%PDF-1.7 zone'), sendEmail: false,
    signers: [{ role: 'Client', name: 'Nathan', email: 'nathan@example.com', sendEmail: false, signature: anchor, date: anchor }],
  });
  out.documensoZone = mock.state.documenso.lastPayload.meta.timezone;
  await w.stop();
  // a restart in a UTC container: the stored zone is applied again
  process.env.TZ = 'UTC';
  const again = await createWorker({ dir, SQL, endpoints: mock.endpoints });
  out.restart = { tz: process.env.TZ || null, zone: zone(), date: localDate(EVENING) };
  await again.stop();
} finally {
  await mock.close();
}
console.log(JSON.stringify(out));
