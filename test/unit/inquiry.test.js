import test from 'node:test';
import assert from 'node:assert/strict';
import { openSession } from '../support/fixtures.js';
import { createInquiry } from '../../src/core/inquiry.js';

test('new inquiry makes a client and an inquiry job, reading the contact as Instagram, email or phone', async () => {
  const { store } = await openSession();
  const { client, job } = createInquiry(store, { name: '  Ana Ruiz ', source: 'Instagram', type: 'portrait', date: '2027-01-09', contact: '@ana.ruiz', notes: 'Wants golden hour' });
  assert.equal(client.name, 'Ana Ruiz');
  assert.equal(client.instagram, 'ana.ruiz');
  assert.equal(job.client_id, client.id);
  assert.equal(job.stage, 'inquiry');
  assert.equal(job.shoot_date, '2027-01-09');
  assert.equal(job.tentative, 1);
  const notes = store.list('activities', { where: { job_id: job.id } }).map((a) => a.body);
  assert.ok(notes.some((b) => b === 'Inquiry via Instagram: Wants golden hour'), notes.join(' | '));
  assert.equal(createInquiry(store, { name: 'Bo', contact: 'bo@example.com' }).client.email, 'bo@example.com');
  assert.equal(createInquiry(store, { name: 'Cy', contact: '(555) 555-0100' }).client.phone, '(555) 555-0100');
});

test('an inquiry from an existing client adds a job to them and fills only missing contact details', async () => {
  const { store } = await openSession();
  const first = createInquiry(store, { name: 'Ana Ruiz', contact: 'ana@example.com' });
  const again = createInquiry(store, { name: 'ana ruiz', contact: 'other@example.com', type: 'proposal' });
  assert.equal(again.client.id, first.client.id);
  assert.equal(store.get('clients', first.client.id).email, 'ana@example.com');
  assert.equal(store.list('jobs', { where: { client_id: first.client.id } }).length, 2);
  assert.throws(() => createInquiry(store, { name: '  ' }), /Add a name/);
});
