// A new inquiry: finds the client by name (or makes one), adds an inquiry job, notes how they reached
// you. Shared by the computer's "New inquiry" dialog and the phone's New inquiry screen.
import { logActivity, syncJob } from './automation.js';
import { today } from './util.js';

// fields: { name, source, type, date, time, contact, notes }. Returns { client, job }.
export function createInquiry(store, fields) {
  const f = { source: '', type: 'proposal', date: '', time: '', contact: '', notes: '', ...fields };
  const name = String(f.name || '').trim();
  if (!name) throw new Error('Add a name.');
  const match = store.list('clients').find((c) => c.name.trim().toLowerCase() === name.toLowerCase());
  let client;
  const job = store.batch(() => {
    const contact = String(f.contact || '').trim();
    const extra = {};
    if (contact) {
      if (/^@[a-z0-9._]+$/i.test(contact)) extra.instagram = contact.slice(1); // @handle, even with a dot
      else if (/@.+\./.test(contact)) extra.email = contact;
      else if (/^@|^[a-z0-9._]+$/i.test(contact) && !/^\+?[\d\s()-]{7,}$/.test(contact)) extra.instagram = contact.replace(/^@/, '');
      else extra.phone = contact;
    }
    client = match ? store.patch('clients', match.id, Object.fromEntries(Object.entries(extra).filter(([k]) => !match[k])))
      : store.save('clients', { name, source: f.source || null, ...extra });
    const j = store.save('jobs', { client_id: client.id, type: f.type || 'proposal', stage: 'inquiry', inquiry_date: today(), shoot_date: f.date || null, start_time: f.time || null, tentative: 1 });
    const notes = String(f.notes || '').trim();
    logActivity(store, { client_id: client.id, job_id: j.id, kind: 'note', body: `Inquiry${f.source ? ' via ' + f.source : ''}${notes ? ': ' + notes : ''}` });
    syncJob(store, j.id);
    return j;
  });
  return { client, job: store.get('jobs', job.id) };
}
