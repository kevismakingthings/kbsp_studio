// Bring in everything from the standalone Contract Editor (its "Download backup" JSON file).
import { BUILTIN_TEMPLATES } from '../contract/templates.js';
import { syncJob, logActivity } from './automation.js';
import { localDate } from './util.js';

const STATUS = { draft: 'draft', sent: 'sent', signed: 'signed', completed: 'signed', cancelled: 'void' };
const STAGE = { draft: 'quoted', sent: 'contract_sent', signed: 'booked', completed: 'delivered', cancelled: 'lost' };
const KNOWN_TYPES = new Set(BUILTIN_TEMPLATES.map((t) => t.id));

export function importEditorBackup(store, data) {
  if (!data || data.app !== 'kbsp-contract-editor' || !Array.isArray(data.contracts)) {
    throw new Error('This is not a Contract Editor backup file.');
  }
  const done = new Set(store.getSetting('imported_editor_ids') || []);
  const result = { clients: 0, jobs: 0, contracts: 0, templates: 0, skipped: 0 };
  store.batch(() => {
    if (data.settings) {
      const cur = store.getSetting('business') || {};
      const { retainerPct, ...biz } = data.settings;
      store.setSetting('business', { ...cur, ...biz });
    }
    for (const t of data.templates || []) {
      const existing = store.get('templates', t.id);
      const body = { ...t };
      delete body.builtin;
      if (!existing) { store.save('templates', { id: t.id, name: t.name, body, builtin: 0, sort: 100 + result.templates }); result.templates++; }
      else if (JSON.stringify(existing.body) !== JSON.stringify(body) && !t.builtin) { store.save('templates', { ...existing, name: t.name, body }); result.templates++; }
    }
    const clientsByName = new Map(store.list('clients').map((c) => [String(c.name).trim().toLowerCase(), c]));
    for (const c of data.contracts) {
      if (done.has(c.id)) { result.skipped++; continue; }
      const f = c.fields || {};
      const name = String(f.client_name || '').trim() || 'Unnamed client';
      let client = clientsByName.get(name.toLowerCase());
      if (!client) {
        client = store.save('clients', { name, partner_name: f.partner_name || null, notes: c.notes || null, source: null, created_at: c.createdAt });
        clientsByName.set(name.toLowerCase(), client);
        result.clients++;
      }
      const type = KNOWN_TYPES.has(c.templateId) ? c.templateId : 'other';
      const job = store.save('jobs', {
        client_id: client.id, type, title: c.template && c.template.name !== type ? c.template.name : null,
        stage: STAGE[c.status] || 'quoted', shoot_date: /^\d{4}-\d{2}-\d{2}$/.test(f.shoot_date || '') ? f.shoot_date : null,
        start_time: /^\d{1,2}:\d{2}/.test(f.shoot_time || '') ? f.shoot_time : null, location_name: f.location || null,
        created_at: c.createdAt, inquiry_date: localDate(c.createdAt),
      });
      result.jobs++;
      const { id, status, createdAt, updatedAt, exportedAt, ...rest } = c;
      store.save('contracts', {
        job_id: job.id, template_id: c.templateId, data: rest, status: STATUS[status] || 'draft',
        sent_at: exportedAt || null, created_at: createdAt,
      });
      logActivity(store, { client_id: client.id, job_id: job.id, kind: 'system', body: 'Imported from the Contract Editor', at: createdAt });
      result.contracts++;
      done.add(c.id);
    }
    store.setSetting('imported_editor_ids', [...done]);
  });
  for (const j of store.list('jobs')) syncJob(store, j.id);
  return result;
}
