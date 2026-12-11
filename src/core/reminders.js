// Desktop reminders for shoots: 2 days before (confirm with the client), the night before
// (charge batteries, format cards) and the morning of (agenda + weather). Each is sent once,
// on whichever computer has the app open at the time.
import { getPrefs } from './seed.js';
import { addDays, ymd, fmtTime12, firstName } from './util.js';
import { typeLabel } from './schema.js';

export function dueReminders(store, now = new Date()) {
  const prefs = getPrefs(store).reminders;
  const today = ymd(now);
  const hour = now.getHours();
  const out = [];
  const jobs = store.all(`SELECT * FROM jobs WHERE shoot_date >= ? AND shoot_date <= ? AND stage NOT IN ('lost','inquiry','quoted')`, [today, addDays(today, 2)]);
  for (const j of jobs) {
    const client = store.get('clients', j.client_id) || {};
    const name = client.name || 'Client';
    const what = `${name} · ${j.title || typeLabel(j.type)}`;
    const at = j.start_time ? ` at ${fmtTime12(j.start_time)}` : '';
    const where = j.location_name ? `, ${j.location_name}` : '';
    if (prefs.twoDaysBefore && j.shoot_date === addDays(today, 2) && hour >= 9) {
      out.push({ id: `rem:2d:${j.id}:${j.shoot_date}`, title: `In 2 days: ${what}`, body: `Confirm the time and spot with ${firstName(name)}${at}${where}.`, jobId: j.id });
    }
    if (prefs.nightBefore && j.shoot_date === addDays(today, 1) && hour >= prefs.nightHour) {
      out.push({ id: `rem:night:${j.id}:${j.shoot_date}`, title: `Tomorrow: ${what}${at}`, body: 'Charge batteries, format cards, pack the gear list.', jobId: j.id });
    }
    if (prefs.morningOf && j.shoot_date === today && hour >= prefs.morningHour && (!j.start_time || Number(j.start_time.slice(0, 2)) > hour)) {
      out.push({ id: `rem:morning:${j.id}:${j.shoot_date}`, title: `Today: ${what}${at}`, body: `${j.location_name || 'Location TBD'}. Open KBSP Studio for weather and sunset.`, jobId: j.id });
    }
  }
  return out.filter((r) => !store.get('notifications_sent', r.id));
}

export async function sendDueReminders(host, store, now = new Date()) {
  const due = dueReminders(store, now);
  for (const r of due) {
    await host.notify(r.title, r.body);
    store.save('notifications_sent', { id: r.id, at: now.toISOString() }, { silent: true });
  }
  return due;
}
