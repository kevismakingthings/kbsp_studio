// Google Calendar: sign in (desktop OAuth with a loopback redirect + PKCE), keep a dedicated
// "KBSP Shoots" calendar in two-way sync, and check free/busy on the main calendar.
//
// Scopes are deliberately narrow: the app can only see and change calendars it created itself,
// plus free/busy (not event details) on your other calendars.
import { endpoints, qs, apiError, IntegrationError, getIntegration, setIntegration } from './context.js';
import { b64url, textToBytes, stableHash, nowIso, addDays } from '../util.js';
import { syncJob, logActivity } from '../automation.js';
import { typeLabel } from '../schema.js';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/calendar.app.created',
  'https://www.googleapis.com/auth/calendar.freebusy',
];
const TOKENS = 'google_tokens';
const CLIENT_SECRET = 'google_client_secret';

const randomString = (n = 32) => b64url(globalThis.crypto.getRandomValues(new Uint8Array(n)));
async function sha256(text) {
  return new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', textToBytes(text)));
}

export async function googleStatus(ctx) {
  const tokens = await ctx.host.secretJSON(TOKENS);
  const cfg = getIntegration(ctx.store, 'google');
  return { configured: !!cfg.clientId, connected: !!(tokens && tokens.refresh_token), email: cfg.email, calendarId: cfg.calendarId, lastSync: cfg.lastSync, lastError: cfg.lastError };
}

export async function saveGoogleClient(ctx, { clientId, clientSecret }) {
  setIntegration(ctx.store, 'google', { clientId: clientId.trim() });
  if (clientSecret != null) await ctx.host.secretSet(CLIENT_SECRET, clientSecret.trim());
}

// Opens the browser for Google sign-in and waits for it to come back.
export async function connectGoogle(ctx, { timeoutMs = 5 * 60 * 1000, onUrl } = {}) {
  const ep = endpoints(ctx);
  const { clientId } = getIntegration(ctx.store, 'google');
  const clientSecret = await ctx.host.secretGet(CLIENT_SECRET);
  if (!clientId) throw new IntegrationError('Add your Google OAuth client ID first (Settings > Connections).');
  const verifier = randomString(48);
  const challenge = b64url(await sha256(verifier));
  const state = randomString(16);
  const port = await ctx.host.oauthStart();
  const redirect = `http://127.0.0.1:${port}`;
  const url = `${ep.googleAuth}?${qs({
    client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: GOOGLE_SCOPES.join(' '),
    code_challenge: challenge, code_challenge_method: 'S256', state, access_type: 'offline', prompt: 'consent',
  })}`;
  if (onUrl) onUrl(url, port);
  await ctx.host.openUrl(url);
  const target = await ctx.host.oauthWait(port, timeoutMs);
  const params = new URLSearchParams(target.split('?')[1] || '');
  if (params.get('error')) throw new IntegrationError(`Google sign-in: ${params.get('error')}`);
  if (params.get('state') !== state) throw new IntegrationError('Google sign-in: state mismatch, please try again.');
  const res = await ctx.host.http({
    method: 'POST', url: ep.googleToken,
    form: { code: params.get('code'), client_id: clientId, client_secret: clientSecret || '', redirect_uri: redirect, grant_type: 'authorization_code', code_verifier: verifier },
  });
  if (!res.ok) throw apiError('Google sign-in', res);
  const t = res.json();
  await ctx.host.secretSet(TOKENS, { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000 });
  setIntegration(ctx.store, 'google', { lastError: null });
  await ensureCalendar(ctx);
  return googleStatus(ctx);
}

export async function disconnectGoogle(ctx) {
  await ctx.host.secretDelete(TOKENS);
}

async function accessToken(ctx, { force = false } = {}) {
  const tokens = await ctx.host.secretJSON(TOKENS);
  if (!tokens || !tokens.refresh_token) throw new IntegrationError('Google Calendar is not connected on this computer.', { reconnect: true });
  if (!force && tokens.access_token && tokens.expires_at > Date.now() + 60000) return tokens.access_token;
  const ep = endpoints(ctx);
  const { clientId } = getIntegration(ctx.store, 'google');
  const res = await ctx.host.http({
    method: 'POST', url: ep.googleToken,
    form: { client_id: clientId, client_secret: (await ctx.host.secretGet(CLIENT_SECRET)) || '', refresh_token: tokens.refresh_token, grant_type: 'refresh_token' },
  });
  if (!res.ok) {
    const j = res.json() || {};
    if (j.error === 'invalid_grant') {
      await ctx.host.secretDelete(TOKENS);
      throw new IntegrationError('Google sign-in expired. Connect Google Calendar again.', { reconnect: true });
    }
    throw apiError('Google', res);
  }
  const t = res.json();
  const next = { ...tokens, access_token: t.access_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000 };
  if (t.refresh_token) next.refresh_token = t.refresh_token;
  await ctx.host.secretSet(TOKENS, next);
  return next.access_token;
}

async function api(ctx, method, path, { query, json } = {}) {
  const ep = endpoints(ctx);
  const url = `${ep.calendarApi}${path}${query ? '?' + qs(query) : ''}`;
  let res = await ctx.host.http({ method, url, json, headers: { Authorization: `Bearer ${await accessToken(ctx)}` } });
  if (res.status === 401) res = await ctx.host.http({ method, url, json, headers: { Authorization: `Bearer ${await accessToken(ctx, { force: true })}` } });
  return res;
}

export async function ensureCalendar(ctx) {
  const cfg = getIntegration(ctx.store, 'google');
  if (cfg.calendarId) {
    const r = await api(ctx, 'GET', `/calendars/${encodeURIComponent(cfg.calendarId)}`);
    if (r.ok) return cfg.calendarId;
    if (r.status !== 404 && r.status !== 403) throw apiError('Google Calendar', r);
  }
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const r = await api(ctx, 'POST', '/calendars', { json: { summary: 'KBSP Shoots', description: 'Shoots, deadlines and planned posts from KBSP Studio.', timeZone: tz } });
  if (!r.ok) throw apiError('Google Calendar', r);
  const cal = r.json();
  setIntegration(ctx.store, 'google', { calendarId: cal.id, syncToken: null });
  // everything has to be pushed to the new calendar
  for (const l of ctx.store.list('gcal_links')) ctx.store.remove('gcal_links', l.id, { silent: true });
  return cal.id;
}

// ---------- local item <-> Google event ----------
const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const datePart = (s) => (s || '').slice(0, 10);
const timePart = (s) => (s && s.length > 10 ? s.slice(11, 16) : null);

export function eventFromItem(store, item) {
  const job = item.job_id ? store.get('jobs', item.job_id) : null;
  const client = job ? store.get('clients', job.client_id) : null;
  const lines = [];
  if (client) lines.push(`Client: ${client.name}${client.phone ? ' · ' + client.phone : ''}`);
  if (job) lines.push(`Shoot: ${job.title || typeLabel(job.type)}`);
  if (job && job.location_notes) lines.push(`Notes: ${job.location_notes}`);
  if (item.notes) lines.push(item.notes);
  lines.push('', 'Managed by KBSP Studio. Changes to the time here update the app.');
  const ev = {
    summary: item.title,
    location: item.location || undefined,
    description: lines.join('\n'),
    transparency: item.kind === 'gallery_due' || item.kind === 'post' ? 'transparent' : 'opaque',
    extendedProperties: { private: { kbspId: item.id, kbspKind: item.kind, kbspJob: item.job_id || '' } },
  };
  if (item.all_day || !timePart(item.starts_at)) {
    const start = datePart(item.starts_at);
    const end = addDays(datePart(item.ends_at) || start, 1);
    ev.start = { date: start };
    ev.end = { date: end > start ? end : addDays(start, 1) };
  } else {
    ev.start = { dateTime: `${datePart(item.starts_at)}T${timePart(item.starts_at)}:00`, timeZone: tz() };
    const endT = timePart(item.ends_at) || timePart(item.starts_at);
    ev.end = { dateTime: `${datePart(item.ends_at) || datePart(item.starts_at)}T${endT}:00`, timeZone: tz() };
  }
  if (item.kind === 'shoot') ev.reminders = { useDefault: false, overrides: [{ method: 'popup', minutes: 24 * 60 }, { method: 'popup', minutes: 120 }] };
  return ev;
}

// Google -> local fields ("2026-12-08T13:30:00-08:00" -> local wall time)
function localFromGoogle(t) {
  if (!t) return { date: null, time: null };
  if (t.date) return { date: t.date, time: null };
  const d = new Date(t.dateTime);
  const pad = (n) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

// ---------- two-way sync ----------
export async function syncGoogle(ctx) {
  const { store } = ctx;
  const calId = await ensureCalendar(ctx);
  const cal = encodeURIComponent(calId);
  const stats = { pushed: 0, updatedLocal: 0, deletedRemote: 0, created: 0, deletedLocal: 0 };
  const linkFor = (entity) => store.list('gcal_links', { where: { entity } })[0];

  // 1. pull changes made in Google (phone, web)
  const cfg = getIntegration(store, 'google');
  let pageToken, syncToken = cfg.syncToken, nextSync = null;
  const changed = [];
  for (;;) {
    const query = syncToken ? { syncToken, pageToken, showDeleted: true } : { timeMin: new Date(Date.now() - 120 * 86400000).toISOString(), pageToken, showDeleted: true, singleEvents: true, maxResults: 250 };
    const r = await api(ctx, 'GET', `/calendars/${cal}/events`, { query });
    if (r.status === 410) { syncToken = null; pageToken = undefined; changed.length = 0; setIntegration(store, 'google', { syncToken: null }); continue; }
    if (!r.ok) throw apiError('Google Calendar', r);
    const j = r.json();
    changed.push(...(j.items || []));
    if (j.nextPageToken) { pageToken = j.nextPageToken; continue; }
    nextSync = j.nextSyncToken || null;
    break;
  }

  store.batch(() => {
    for (const ev of changed) {
      const kbspId = ev.extendedProperties && ev.extendedProperties.private && ev.extendedProperties.private.kbspId;
      const link = store.list('gcal_links', { where: { google_event_id: ev.id } })[0];
      const itemId = kbspId || (link && link.entity.replace(/^cal:/, ''));
      const item = itemId ? store.get('calendar_items', itemId) : null;
      if (link && link.etag === ev.etag) continue; // our own write coming back

      if (ev.status === 'cancelled') {
        if (link) store.remove('gcal_links', link.id, { silent: true });
        // Auto items (shoots, deadlines) come from jobs: they are pushed again on the next sync.
        if (item && item.source !== 'auto') { store.remove('calendar_items', item.id); stats.deletedLocal++; }
        continue;
      }

      const s = localFromGoogle(ev.start), e = localFromGoogle(ev.end);
      const allDay = !!(ev.start && ev.start.date);
      const endDate = allDay ? addDays(e.date, -1) : e.date;
      if (item) {
        // local change newer than Google's? keep local; it will be pushed below
        if (link && item.updated_at > (link.synced_at || '') && ev.updated && item.updated_at > ev.updated) continue;
        if (item.kind === 'shoot' && item.job_id) {
          const job = store.get('jobs', item.job_id);
          if (job) {
            const coverage = !allDay && s.time && e.time ? Math.round((new Date(`${e.date}T${e.time}`) - new Date(`${s.date}T${s.time}`)) / 60000) : job.coverage_minutes;
            if (job.shoot_date !== s.date || (job.start_time || null) !== (s.time || null) || job.coverage_minutes !== coverage || (ev.location || null) !== (job.location_name || null)) {
              store.patch('jobs', job.id, { shoot_date: s.date, start_time: s.time, coverage_minutes: coverage, location_name: ev.location || job.location_name });
              logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Shoot moved in Google Calendar to ${s.date}${s.time ? ' ' + s.time : ''}` });
              syncJob(store, job.id);
              stats.updatedLocal++;
            }
          }
        } else if (item.source !== 'auto') {
          store.save('calendar_items', {
            ...item, title: ev.summary || item.title, location: ev.location || null, all_day: allDay ? 1 : 0,
            starts_at: allDay ? s.date : `${s.date}T${s.time}:00`, ends_at: allDay ? endDate : `${e.date}T${e.time}:00`,
          });
          stats.updatedLocal++;
        }
        const fresh = store.get('calendar_items', item.id);
        if (fresh) {
          const hash = stableHash(eventFromItem(store, fresh));
          store.save('gcal_links', { ...(link || {}), id: link ? link.id : undefined, entity: `cal:${item.id}`, google_event_id: ev.id, etag: ev.etag, local_hash: hash, synced_at: nowIso() }, { silent: true });
        }
      } else if (!kbspId) {
        // made on the phone directly in the KBSP Shoots calendar
        const created = store.save('calendar_items', {
          kind: /call|consult|zoom|meet/i.test(ev.summary || '') ? 'consult' : 'blocked', title: ev.summary || '(no title)', location: ev.location || null,
          all_day: allDay ? 1 : 0, starts_at: allDay ? s.date : `${s.date}T${s.time}:00`, ends_at: allDay ? endDate : `${e.date}T${e.time}:00`,
          notes: ev.description || null, source: 'google',
        });
        store.save('gcal_links', { entity: `cal:${created.id}`, google_event_id: ev.id, etag: ev.etag, local_hash: stableHash(eventFromItem(store, created)), synced_at: nowIso() }, { silent: true });
        stats.created++;
      }
    }
  });

  // 2. push local changes
  const items = store.list('calendar_items');
  for (const item of items) {
    const body = eventFromItem(store, item);
    const hash = stableHash(body);
    const link = linkFor(`cal:${item.id}`);
    if (link && link.local_hash === hash) continue;
    let r;
    if (link) {
      r = await api(ctx, 'PATCH', `/calendars/${cal}/events/${encodeURIComponent(link.google_event_id)}`, { json: body });
      if (r.status === 404 || r.status === 410) r = await api(ctx, 'POST', `/calendars/${cal}/events`, { json: body });
    } else {
      r = await api(ctx, 'POST', `/calendars/${cal}/events`, { json: body });
    }
    if (!r.ok) throw apiError('Google Calendar', r);
    const ev = r.json();
    store.save('gcal_links', { ...(link || {}), entity: `cal:${item.id}`, google_event_id: ev.id, etag: ev.etag, local_hash: hash, synced_at: nowIso() }, { silent: true });
    stats.pushed++;
  }

  // 3. deletions made in the app
  const live = new Set(items.map((i) => `cal:${i.id}`));
  for (const link of store.list('gcal_links')) {
    if (live.has(link.entity)) continue;
    const r = await api(ctx, 'DELETE', `/calendars/${cal}/events/${encodeURIComponent(link.google_event_id)}`);
    if (!r.ok && r.status !== 404 && r.status !== 410) throw apiError('Google Calendar', r);
    store.remove('gcal_links', link.id, { silent: true });
    stats.deletedRemote++;
  }

  // our own pushes show up in the next pull with new etags; links already hold them
  setIntegration(store, 'google', { syncToken: nextSync, lastSync: nowIso(), lastError: null });
  return stats;
}

// Busy times on the main Google calendar (no event details) for an availability check.
export async function freeBusy(ctx, date) {
  const from = new Date(`${date}T00:00:00`), to = new Date(`${date}T23:59:59`);
  const r = await api(ctx, 'POST', '/freeBusy', { json: { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: 'primary' }] } });
  if (!r.ok) throw apiError('Google Calendar', r);
  const cals = (r.json() || {}).calendars || {};
  return Object.values(cals).flatMap((c) => c.busy || []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
}
