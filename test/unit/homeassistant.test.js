import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { startMockApis, haLocalIso } from '../support/mock-apis.js';
import {
  saveHaConfig, testHa, listHaTodoLists, syncHomeAssistant, haStatus, haSummary, haDueToDate, dateToHaDatetime, plainText, GRACE_MS, haBase,
} from '../../src/core/integrations/homeassistant.js';
import { syncJob } from '../../src/core/automation.js';
import { addDays, today } from '../../src/core/util.js';

let mock;
test.before(async () => { mock = await startMockApis(); });
test.after(async () => { await mock.close(); });

let n = 0;
async function setup({ features = 103, lag = false, hideCompleted = false, items = [] } = {}) {
  const SQL = await loadSql();
  const host = nodeHost();
  await host.configSet({ endpoints: mock.endpoints });
  const session = new Session(host, SQL);
  await session.start();
  await session.setup({ dataDir: tmpDir() });
  const ctx = { host, store: session.store, config: session.config };
  const entity = `todo.shots_${++n}`;
  const list = mock.state.ha.addList(entity, "KEV_BOT'S SHOTS!", { features, lag, hideCompleted, items });
  mock.state.ha.addList(`todo.groceries_${n}`, 'Groceries', { features: 127 });
  await saveHaConfig(ctx, { url: mock.haBase + '/', token: mock.state.ha.token });
  await saveHaConfig(ctx, { entity });
  const st = ctx.store;
  const titles = () => st.list('tasks').map((t) => t.title).sort();
  const item = (summary) => list.items.find((i) => i.summary === summary);
  const task = (title) => st.list('tasks').find((t) => t.title === title);
  return { ctx, st, list, entity, titles, item, task };
}

test('Home Assistant: helpers', () => {
  assert.equal(haBase('http://homeassistant.local:8123/api/'), 'http://homeassistant.local:8123');
  assert.equal(haDueToDate('2026-12-15'), '2026-12-15');
  assert.equal(haDueToDate('2026-12-15T09:00:00-08:00'), '2026-12-15');
  assert.equal(haDueToDate('0001-01-01T00:00:00+00:00'), null);
  assert.equal(haDueToDate(undefined), null);
  assert.equal(dateToHaDatetime('2026-12-15'), '2026-12-15 09:00:00');
  assert.equal(haLocalIso(dateToHaDatetime('2026-07-04')), '2026-07-04T09:00:00-07:00');
  assert.equal(haDueToDate(haLocalIso(dateToHaDatetime('2026-12-15'))), '2026-12-15');
  assert.equal(haLocalIso('2026-12-20T01:00:00Z'), '2026-12-19T17:00:00-08:00');
  assert.equal(plainText('<p>Bring the <b>ring</b> box</p><p>Gate code 1234</p>'), 'Bring the ring box\nGate code 1234');
});

test('Home Assistant: connect, test the token, list the to-do lists', async () => {
  const { ctx, entity } = await setup();
  await assert.rejects(saveHaConfig(ctx, { url: 'homeassistant' }), /Home Assistant address/);
  assert.equal(await testHa(ctx), true);
  const lists = await listHaTodoLists(ctx);
  assert.ok(lists.some((l) => l.id === entity && l.name === "KEV_BOT'S SHOTS!" && l.features === 103));
  assert.ok(lists.every((l) => l.id.startsWith('todo.')));
  await saveHaConfig(ctx, { token: 'WRONG' });
  await assert.rejects(testHa(ctx), /didn't accept the access token/);
  await saveHaConfig(ctx, { token: mock.state.ha.token });
  assert.equal((await haStatus(ctx)).connected, true);
});

test('Home Assistant: one list, both ways (Vikunja-like list: date-times only, no MOVE)', async () => {
  const { ctx, st, list, entity, titles, item, task } = await setup({
    items: [{ summary: 'Arrange call w/ Nathan' }, { summary: 'Finish editing S + R wedding', due: '2026-12-20T12:00:00-08:00', description: '<p>Color pass first</p>' }, { summary: 'Old thing', status: 'completed' }],
  });
  const client = st.save('clients', { name: 'Maya Lopez', email: 'm@example.com' });
  const job = st.save('jobs', { client_id: client.id, type: 'family', stage: 'booked', shoot_date: addDays(today(), 3), start_time: '16:00', coverage_minutes: 60 });
  syncJob(st, job.id); // automatic to-dos: "Confirm time & spot with Maya", "Deliver gallery to Maya"
  st.save('tasks', { title: 'Order prints', job_id: job.id, due_on: '2026-12-18', notes: 'Two 8x10s' });
  st.save('tasks', { title: 'Back up the SD cards' });
  st.save('tasks', { title: 'Already done', done_at: '2026-12-01T00:00:00Z' });

  const s1 = await syncHomeAssistant(ctx);
  assert.equal(s1.imported, 2);
  assert.equal(s1.added, 4);
  // HA now has everything open, in one list
  const summaries = list.items.map((i) => i.summary).sort();
  assert.deepEqual(summaries, ['Arrange call w/ Nathan', 'Back up the SD cards', 'Confirm time & spot with Maya', 'Deliver gallery to Maya', 'Finish editing S + R wedding', 'Old thing', 'Order prints (Maya Lopez)']);
  // the date went as 9:00 (this list takes date-times only) and the notes as the description
  const prints = item('Order prints (Maya Lopez)');
  assert.equal(haDueToDate(prints.due), '2026-12-18');
  assert.equal(prints.description, 'Two 8x10s');
  assert.ok(!mock.state.ha.calls.some((c) => 'due_date' in c.data), 'never sends due_date to a list that has no SET_DUE_DATE');
  // and the app has HA's open items
  assert.deepEqual(titles(), ['Already done', 'Arrange call w/ Nathan', 'Back up the SD cards', 'Confirm time & spot with Maya', 'Deliver gallery to Maya', 'Finish editing S + R wedding', 'Order prints']);
  const fin = task('Finish editing S + R wedding');
  assert.equal(fin.due_on, '2026-12-20');
  assert.equal(fin.notes, 'Color pass first');
  assert.equal(fin.job_id, null);

  // nothing changed: nothing sent
  const calls = mock.state.ha.calls.length;
  const s2 = await syncHomeAssistant(ctx);
  assert.deepEqual([s2.sent, s2.added, s2.imported, s2.received], [0, 0, 0, 0]);
  assert.equal(mock.state.ha.calls.filter((c, i) => i >= calls && c.svc !== 'get_items').length, 0);

  // changes in the app go to HA
  st.patch('tasks', task('Back up the SD cards').id, { done_at: new Date().toISOString() });
  st.patch('tasks', task('Order prints').id, { title: 'Order canvas prints', due_on: '2026-12-19' });
  st.patch('tasks', fin.id, { notes: 'Color pass first\nThen export' });
  assert.equal((await syncHomeAssistant(ctx)).sent, 3);
  assert.equal(item('Back up the SD cards').status, 'completed');
  const canvas = item('Order canvas prints (Maya Lopez)');
  assert.equal(haDueToDate(canvas.due), '2026-12-19');
  assert.equal(item('Finish editing S + R wedding').description, 'Color pass first\nThen export');
  // the time set in Vikunja was kept: the date didn't change in the app
  assert.equal(item('Finish editing S + R wedding').due, '2026-12-20T12:00:00-08:00');

  // changes in HA (Vikunja) come to the app
  mock.state.ha.edit(entity, item('Arrange call w/ Nathan').uid, { summary: 'Arrange call w/ Nathan + Jess', due: '2026-12-12T10:00:00-08:00' });
  mock.state.ha.edit(entity, canvas.uid, { status: 'completed', completed: '2026-12-10T18:00:00+00:00' });
  mock.state.ha.edit(entity, item('Confirm time & spot with Maya').uid, { description: 'She prefers texts' });
  mock.state.ha.add(entity, { summary: 'Buy a new 85mm' });
  const s3 = await syncHomeAssistant(ctx);
  assert.deepEqual([s3.received, s3.imported, s3.sent], [3, 1, 0]);
  assert.equal(task('Arrange call w/ Nathan + Jess').due_on, '2026-12-12');
  assert.equal(task('Order canvas prints').done_at, '2026-12-10T18:00:00+00:00');
  assert.equal(task('Confirm time & spot with Maya').notes, 'She prefers texts');
  assert.ok(task('Buy a new 85mm'));

  // deleted in the app -> removed from HA; deleted in HA -> done in the app (never deleted)
  st.remove('tasks', task('Buy a new 85mm').id);
  mock.state.ha.remove(entity, item('Arrange call w/ Nathan + Jess').uid);
  const s4 = await syncHomeAssistant(ctx);
  assert.deepEqual([s4.removed, s4.completed], [1, 1]);
  assert.equal(item('Buy a new 85mm'), undefined);
  assert.ok(task('Arrange call w/ Nathan + Jess').done_at);

  // both changed the same to-do: each side's field wins where only it changed
  const conf = task('Confirm time & spot with Maya');
  st.patch('tasks', conf.id, { due_on: '2026-12-14' });
  mock.state.ha.edit(entity, item('Confirm time & spot with Maya').uid, { description: 'Texts only' });
  await syncHomeAssistant(ctx);
  assert.equal(task('Confirm time & spot with Maya').notes, 'Texts only');
  assert.equal(haDueToDate(item('Confirm time & spot with Maya').due), '2026-12-14');
  assert.equal(item('Confirm time & spot with Maya').description, 'Texts only');

  // a job's automatic to-dos that stop applying (job lost) are taken out of HA
  st.patch('jobs', job.id, { stage: 'lost' });
  syncJob(st, job.id);
  assert.equal(task('Deliver gallery to Maya'), undefined);
  assert.equal((await syncHomeAssistant(ctx)).removed, 2);
  assert.equal(item('Deliver gallery to Maya'), undefined);
  assert.equal(item('Confirm time & spot with Maya'), undefined);
  assert.equal((await haStatus(ctx)).lastError, null);
  assert.ok((await haStatus(ctx)).lastSync);
});

test('Home Assistant: a list that shows changes late (Vikunja polling) is not fought with', async () => {
  const { ctx, st, list, entity, item, task } = await setup({ lag: true, hideCompleted: true, items: [{ summary: 'Pack the reflector' }] });
  let now = Date.now();
  await syncHomeAssistant(ctx, { now });
  mock.state.ha.refresh(entity);
  assert.ok(task('Pack the reflector'));

  st.save('tasks', { title: 'Charge batteries' });
  assert.equal((await syncHomeAssistant(ctx, { now })).added, 1);
  // HA hasn't shown it yet: not added twice, not imported back as a new to-do
  now += 60_000;
  const s = await syncHomeAssistant(ctx, { now });
  assert.deepEqual([s.added, s.imported], [0, 0]);
  assert.equal(list.items.filter((i) => i.summary === 'Charge batteries').length, 1);
  mock.state.ha.refresh(entity);
  now += 60_000;
  await syncHomeAssistant(ctx, { now });
  assert.equal(st.list('tasks').filter((t) => t.title === 'Charge batteries').length, 1);

  // an edit in the app, while HA still shows the old text, isn't undone
  st.patch('tasks', task('Pack the reflector').id, { title: 'Pack the big reflector' });
  await syncHomeAssistant(ctx, { now });
  now += 60_000;
  await syncHomeAssistant(ctx, { now }); // HA still shows "Pack the reflector"
  assert.ok(task('Pack the big reflector'));
  mock.state.ha.refresh(entity);
  await syncHomeAssistant(ctx, { now: now + 60_000 });
  assert.ok(task('Pack the big reflector'));
  assert.ok(item('Pack the big reflector'));

  // checked off in the app: Vikunja then hides it; the to-do stays done, nothing re-added
  st.patch('tasks', task('Charge batteries').id, { done_at: new Date().toISOString() });
  await syncHomeAssistant(ctx, { now: now + 120_000 });
  mock.state.ha.refresh(entity);
  const s2 = await syncHomeAssistant(ctx, { now: now + 180_000 });
  assert.equal(s2.added, 0);
  assert.ok(task('Charge batteries').done_at);
  assert.equal(item('Charge batteries').status, 'completed');

  // a to-do deleted before HA showed it is taken back out once it shows up
  const t = st.save('tasks', { title: 'Typo to-do' });
  await syncHomeAssistant(ctx, { now: now + 240_000 });
  st.remove('tasks', t.id);
  mock.state.ha.refresh(entity);
  const s3 = await syncHomeAssistant(ctx, { now: now + 300_000 });
  assert.equal(s3.removed, 1);
  assert.equal(item('Typo to-do'), undefined);
  assert.equal(task('Typo to-do'), undefined);
  // after the wait, a to-do HA still doesn't show is sent again
  const t2 = st.save('tasks', { title: 'Lost in transit' });
  await syncHomeAssistant(ctx, { now: now + 400_000 });
  mock.state.ha.remove(entity, item('Lost in transit').uid);
  assert.equal((await syncHomeAssistant(ctx, { now: now + 400_000 + GRACE_MS + 1 })).added, 1);
  assert.ok(st.get('tasks', t2.id));
});

test('Home Assistant: Local To-do list with dates (SET_DUE_DATE)', async () => {
  const { ctx, st, item } = await setup({ features: 127 });
  st.save('tasks', { title: 'Renew insurance', due_on: '2027-01-05' });
  await syncHomeAssistant(ctx);
  assert.equal(item('Renew insurance').due, '2027-01-05');
  assert.ok(!mock.state.ha.calls.some((c) => c.data.entity_id?.startsWith('todo.shots') && 'due_datetime' in c.data && c.data.item === 'Renew insurance'));
});

test('Home Assistant: switching lists starts fresh; errors are clear', async () => {
  const { ctx, st, entity } = await setup();
  st.save('tasks', { title: 'Call venue' });
  await syncHomeAssistant(ctx);
  await saveHaConfig(ctx, { entity: 'todo.nope' });
  await assert.rejects(syncHomeAssistant(ctx), /wasn't found/);
  await saveHaConfig(ctx, { entity });
  const s = await syncHomeAssistant(ctx);
  assert.equal(s.added, 0, 'matched to the item already there by its text');
  assert.equal(mock.state.ha.lists.get(entity).items.filter((i) => i.summary === 'Call venue').length, 1);
  assert.equal(haSummary(st, { title: 'Call venue' }), 'Call venue');
});
