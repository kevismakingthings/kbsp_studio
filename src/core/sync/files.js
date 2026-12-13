// Files the sync server keeps for the computers. A contract the server's worker sent (from the
// phone) has its exact PDF waiting there: a computer saves it in the job folder, under the same
// name the computer would have used, and clears the flag so the server can let its copy go.
import { jobFolder, writeDoc } from '../datafolder.js';

// Never throws: a copy that can't be fetched or saved now is tried again next time.
export async function fetchSentCopies(ctx, sync) {
  const { store, host } = ctx;
  let saved = 0;
  for (const c of store.list('contracts').filter((x) => x.sent_copy_on_server)) {
    try {
      const file = await sync.fetchFile(`/files/contracts/${encodeURIComponent(c.id)}`);
      if (!file) continue; // not on the server (yet): the flag stays
      const cur = store.get('contracts', c.id);
      if (!cur || !cur.sent_copy_on_server) continue; // another computer got there first
      const job = store.get('jobs', cur.job_id);
      const client = job && store.get('clients', job.client_id);
      const rel = await writeDoc(host, jobFolder(client, job), file.fileName || 'CONTRACT.pdf', file.bytes);
      store.patch('contracts', c.id, { pdf_path: rel, sent_copy_on_server: 0 });
      saved++;
    } catch (e) {
      console.warn('Saving the sent contract from the server failed:', c.id, e && e.message);
    }
  }
  return saved;
}
