// Two-way sync between the app's to-dos (the tasks table: your own, and the automatic ones like
// "Deliver gallery to Nathan") and ONE Home Assistant to-do list: Local To-do, Vikunja, Todoist or
// any other kind. It only uses HA's REST API and the standard todo actions, as in HA's source
// (homeassistant/components/todo/services.py, components/api/__init__.py):
//   GET  /api/                                   {"message": "API running."}
//   GET  /api/states                             all entities; to-do lists are todo.*
//   POST /api/services/todo/get_items?return_response  {entity_id}
//        -> {"changed_states": [], "service_response": {"todo.x": {"items": [{uid, summary, status, due?, description?, completed?}]}}}
//   POST /api/services/todo/add_item     {entity_id, item, due_date | due_datetime, description}
//   POST /api/services/todo/update_item  {entity_id, item: uid, rename, status, due_date | due_datetime, description}  (null clears)
//   POST /api/services/todo/remove_item  {entity_id, item: [uid]}
// A field the list doesn't support (its supported_features) is refused with HTTP 400, so it's left out.
//
// How changes are matched: for each linked task the last agreed values are kept ("snap"). A field
// that changed in HA since then is taken from HA; otherwise a field that changed in the app is sent
// to HA. Some lists (Vikunja) show changes only after their next refresh, so for a while after the
// app sends a change, HA still showing the old value doesn't count as a change, and a task that was
// just added isn't added again. An item that disappears from HA (deleted there, or hidden once
// completed) marks the task done; nothing in the app is ever deleted because of HA.
import { IntegrationError, apiError, getIntegration, setIntegration } from './context.js';
import { firstName, nowIso, ymd } from '../util.js';

const KEY = 'ha_token';
const NAME = 'homeassistant';
const STATE_KEY = 'ha_todo_sync';
export const GRACE_MS = 10 * 60 * 1000;
export const HA_FEATURES = { CREATE: 1, DELETE: 2, UPDATE: 4, MOVE: 8, DUE_DATE: 16, DUE_DATETIME: 32, DESCRIPTION: 64 };
const F = HA_FEATURES;

// "http://homeassistant.local:8123/", ".../api" -> "http://homeassistant.local:8123"
export function haBase(url) {
  return String(url || '').trim().replace(/\/+$/, '').replace(/\/api$/i, '').replace(/\/+$/, '');
}

export async function haStatus(ctx) {
  const cfg = getIntegration(ctx.store, NAME);
  const hasToken = !!(await ctx.host.secretGet(KEY));
  return {
    connected: hasToken && !!cfg.url && !!cfg.entity,
    hasToken, url: cfg.url || '', entity: cfg.entity || null, listName: cfg.listName || null,
    lastSync: cfg.lastSync || null, lastError: cfg.lastError || null, features: cfg.features ?? null,
  };
}

export async function saveHaConfig(ctx, { url, token, entity }) {
  if (url != null) {
    const u = haBase(url);
    if (!/^https?:\/\/[^/\s]+/i.test(u)) throw new IntegrationError('Enter your Home Assistant address, like http://homeassistant.local:8123');
    setIntegration(ctx.store, NAME, { url: u });
  }
  if (token) await ctx.host.secretSet(KEY, token.trim());
  if (entity !== undefined) setIntegration(ctx.store, NAME, { entity, lastSync: null, lastError: null });
}

export async function disconnectHa(ctx) {
  await ctx.host.secretDelete(KEY);
}

async function call(ctx, method, path, json) {
  const token = await ctx.host.secretGet(KEY);
  if (!token) throw new IntegrationError('Add a Home Assistant access token in Settings > Connections.', { reconnect: true });
  const base = haBase(getIntegration(ctx.store, NAME).url);
  if (!base) throw new IntegrationError('Add your Home Assistant address in Settings > Connections.', { reconnect: true });
  let r;
  try {
    r = await ctx.host.http({ method, url: base + path, json, headers: { Authorization: `Bearer ${token}` }, timeoutMs: 20_000 });
  } catch (e) {
    throw new IntegrationError(`Home Assistant: can't reach ${base}. Are you on your home network? (${e.message || e})`);
  }
  if (r.status === 401) throw new IntegrationError('Home Assistant didn\'t accept the access token. Make a new one (your profile → Security → Long-lived access tokens).', { status: 401, reconnect: true });
  if (!r.ok) throw apiError('Home Assistant', r);
  return r.json();
}
const svc = (ctx, service, data, { response = false } = {}) =>
  call(ctx, 'POST', `/api/services/todo/${service}${response ? '?return_response' : ''}`, data);

export async function testHa(ctx) {
  const r = await call(ctx, 'GET', '/api/');
  if (!r || !/running/i.test(r.message || '')) throw new IntegrationError('That address answered, but not like Home Assistant does.');
  return true;
}

// The to-do lists in HA, for the picker.
export async function listHaTodoLists(ctx) {
  const states = await call(ctx, 'GET', '/api/states');
  return (states || [])
    .filter((s) => s.entity_id.startsWith('todo.'))
    .map((s) => ({ id: s.entity_id, name: s.attributes?.friendly_name || s.entity_id, features: s.attributes?.supported_features || 0, open: Number(s.state) || 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getHaItems(ctx, entity) {
  const r = await svc(ctx, 'get_items', { entity_id: entity }, { response: true });
  const out = r && r.service_response && r.service_response[entity];
  if (!out) throw new IntegrationError(`Home Assistant: the list ${entity} wasn't found. Pick it again in Settings > Connections.`);
  return out.items || [];
}

// ---------------------------------------------------------------- mapping

// HA gives "2026-12-15", or a date-time written in HA's own time zone ("2026-12-15T09:00:00-08:00"),
// whose date part is the day it's due there. The app keeps a plain date.
export function haDueToDate(due) {
  if (!due) return null;
  const m = /^(\d{4})-\d{2}-\d{2}/.exec(due);
  if (!m || Number(m[1]) < 1971) return null; // "no date" placeholders like 0001-01-01
  if (/^\d{4}-\d{2}-\d{2}$/.test(due) || !/(Z|[+-]00:?00)$/.test(due)) return due.slice(0, 10);
  const d = new Date(due); // written in UTC: use this computer's day
  return Number.isNaN(d.getTime()) ? null : ymd(d);
}
// A date for a list that only takes date-times: 9:00 that morning. No offset, so HA reads it in its
// own time zone (it does as_local), whatever this computer's is.
export function dateToHaDatetime(date) {
  return `${date} 09:00:00`;
}
// Descriptions may be HTML (Vikunja); compare and show them as plain text.
export function plainText(s) {
  return String(s || '')
    .replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
}

function clientOf(store, task) {
  const job = task.job_id ? store.get('jobs', task.job_id) : null;
  const client = job ? store.get('clients', job.client_id) : null;
  return client ? client.name : null;
}
// In HA, a job's to-do also says whose job it is, unless the title already names them.
export function haSummary(store, task) {
  const name = clientOf(store, task);
  const title = String(task.title || '').trim() || 'To-do';
  if (!name || title.toLowerCase().includes(firstName(name).toLowerCase())) return title;
  return `${title} (${name})`;
}
function titleFromSummary(store, task, summary) {
  const name = clientOf(store, task);
  const suffix = name ? ` (${name})` : null;
  return suffix && summary.endsWith(suffix) ? summary.slice(0, -suffix.length).trim() : summary.trim();
}

const appView = (store, t) => ({ summary: haSummary(store, t), done: !!t.done_at, due: t.due_on || null, notes: plainText(t.notes) });
const haView = (h) => ({ summary: String(h.summary || '').trim(), done: h.status === 'completed', due: haDueToDate(h.due), notes: plainText(h.description) });
const same = (a, b) => (a ?? '') === (b ?? '') || (a === false && b == null) || (a == null && b === false);
const FIELDS = ['summary', 'done', 'due', 'notes'];

function supports(features, field) {
  if (field === 'summary' || field === 'done') return !!(features & F.UPDATE);
  if (field === 'due') return !!(features & F.UPDATE) && !!(features & (F.DUE_DATE | F.DUE_DATETIME));
  if (field === 'notes') return !!(features & F.UPDATE) && !!(features & F.DESCRIPTION);
  return false;
}
function dueField(features, date) {
  if (features & F.DUE_DATE) return { due_date: date || null };
  if (features & F.DUE_DATETIME) return { due_datetime: date ? dateToHaDatetime(date) : null };
  return {};
}

// ---------------------------------------------------------------- sync

let running = null;
export function syncHomeAssistant(ctx, opts) {
  // one at a time: a second request waits for the running one, then runs again
  const next = (running || Promise.resolve()).catch(() => {}).then(() => doSync(ctx, opts));
  running = next.finally(() => { if (running === next) running = null; });
  return next;
}

async function doSync(ctx, { now = Date.now() } = {}) {
  const { store } = ctx;
  const cfg = getIntegration(store, NAME);
  const entity = cfg.entity;
  if (!entity) throw new IntegrationError('Pick a Home Assistant to-do list in Settings > Connections.');
  const stateObj = await call(ctx, 'GET', `/api/states/${encodeURIComponent(entity)}`).catch((e) => {
    if (e.status === 404) throw new IntegrationError(`Home Assistant: the list ${entity} wasn't found. Pick it again in Settings > Connections.`);
    throw e;
  });
  const features = Number(stateObj?.attributes?.supported_features) || 0;
  const listName = stateObj?.attributes?.friendly_name || entity;

  let st = store.getSetting(STATE_KEY);
  if (!st || st.entity !== entity) st = { entity, links: {}, pending: {} };
  st = { entity, links: { ...st.links }, pending: { ...(st.pending || {}) } };
  const stats = { sent: 0, added: 0, received: 0, imported: 0, completed: 0, removed: 0 };

  let items = await getHaItems(ctx, entity);
  const tasks = () => store.list('tasks');
  const linkedUids = () => new Set(Object.values(st.links).map((l) => l.uid));

  // Bring one linked pair in line; returns nothing. h = HA item, t = task.
  const merge = async (t, h, link) => {
    const cur = haView(h);
    const mine = appView(store, t);
    const snap = link.snap || cur;
    const settling = link.pushedAt && now - link.pushedAt < GRACE_MS && link.prev;
    const merged = {};
    const patch = {};
    const push = {};
    for (const k of FIELDS) {
      const haMoved = !same(cur[k], snap[k]) && !(settling && same(cur[k], link.prev[k]));
      if (haMoved) {
        merged[k] = cur[k];
        if (!same(cur[k], mine[k])) {
          if (k === 'summary') patch.title = titleFromSummary(store, t, cur.summary);
          if (k === 'done') patch.done_at = cur.done ? (h.completed || nowIso()) : null;
          if (k === 'due') patch.due_on = cur.due;
          if (k === 'notes') patch.notes = cur.notes || null;
        }
      } else if (!same(mine[k], snap[k]) && supports(features, k)) {
        merged[k] = mine[k];
        push[k] = mine[k];
      } else {
        merged[k] = supports(features, k) || k === 'summary' || k === 'done' ? snap[k] : cur[k];
      }
    }
    if (Object.keys(patch).length) { store.patch('tasks', t.id, patch); stats.received++; }
    if (Object.keys(push).length) {
      const data = { entity_id: entity, item: h.uid };
      if ('summary' in push) data.rename = push.summary;
      if ('done' in push) data.status = push.done ? 'completed' : 'needs_action';
      if ('due' in push) Object.assign(data, dueField(features, push.due));
      if ('notes' in push) data.description = push.notes || null;
      await svc(ctx, 'update_item', data);
      stats.sent++;
      st.links[t.id] = { uid: h.uid, snap: merged, prev: snap, pushedAt: now };
    } else {
      st.links[t.id] = { ...link, uid: h.uid, snap: merged };
    }
  };

  // 1. tasks already linked to an item
  {
    const byUid = new Map(items.map((i) => [i.uid, i]));
    for (const [taskId, link] of Object.entries(st.links)) {
      const t = store.get('tasks', taskId);
      const h = byUid.get(link.uid);
      if (!t) { // deleted in the app
        if (h && features & F.DELETE) { await svc(ctx, 'remove_item', { entity_id: entity, item: [link.uid] }); stats.removed++; }
        delete st.links[taskId];
        continue;
      }
      if (!h) { // gone from HA: deleted there, or hidden once completed
        if (!t.done_at) { store.patch('tasks', t.id, { done_at: nowIso() }); stats.completed++; }
        delete st.links[taskId];
        continue;
      }
      await merge(t, h, link);
    }
  }

  // 2. open tasks not linked yet: link to an HA item with the same text (an open one first), or add one.
  //    A task the app just added is matched even if it was checked off since.
  const linkByText = async (list) => {
    const taken = linkedUids();
    for (const t of list) {
      if (st.links[t.id]) continue;
      const want = haSummary(store, t);
      const p = st.pending[t.id];
      const want2 = p ? p.snap.summary : want;
      const free = items.filter((i) => !taken.has(i.uid) && [want, want2].includes(String(i.summary || '').trim()));
      const h = free.find((i) => i.status !== 'completed') || free[0];
      if (!h) continue;
      taken.add(h.uid);
      delete st.pending[t.id];
      // matched an item the app just added: it already has the app's values
      await merge(t, h, { uid: h.uid, snap: p ? p.snap : haView(h), prev: p ? haView(h) : null, pushedAt: p ? p.at : null });
    }
  };
  const open = tasks().filter((t) => !st.links[t.id] && (!t.done_at || st.pending[t.id]));
  await linkByText(open);

  const added = [];
  if (features & F.CREATE) {
    for (const t of open) {
      if (st.links[t.id] || t.done_at) continue;
      const p = st.pending[t.id];
      if (p && now - p.at < GRACE_MS) continue; // added recently; HA may not show it yet
      const summary = haSummary(store, t);
      const data = { entity_id: entity, item: summary };
      const snap = { summary, done: false, due: null, notes: '' };
      if (t.due_on && features & (F.DUE_DATE | F.DUE_DATETIME)) { Object.assign(data, dueField(features, t.due_on)); snap.due = t.due_on; }
      const notes = plainText(t.notes);
      if (notes && features & F.DESCRIPTION) { data.description = notes; snap.notes = notes; }
      await svc(ctx, 'add_item', data);
      st.pending[t.id] = { at: now, snap };
      added.push(t);
      stats.added++;
    }
  }

  // 3. items only in HA: new to-dos (open ones; old completed items stay in HA)
  const taken = linkedUids();
  const pendingBy = new Map(Object.entries(st.pending).map(([id, p]) => [p.snap.summary, id]));
  for (const h of items) {
    if (taken.has(h.uid) || h.status === 'completed' || !h.uid) continue;
    const v = haView(h);
    if (pendingBy.has(v.summary)) {
      // one the app added: linked once HA shows it, or taken back out if the task was deleted meanwhile
      const id = pendingBy.get(v.summary);
      if (!store.get('tasks', id) && features & F.DELETE) {
        await svc(ctx, 'remove_item', { entity_id: entity, item: [h.uid] });
        delete st.pending[id];
        pendingBy.delete(v.summary);
        stats.removed++;
      }
      continue;
    }
    const t = store.save('tasks', { title: v.summary || 'To-do', due_on: v.due, notes: v.notes || null, job_id: null });
    st.links[t.id] = { uid: h.uid, snap: v, prev: null, pushedAt: null };
    stats.imported++;
  }

  // 4. if HA shows the new items right away, link them now
  if (added.length) {
    items = await getHaItems(ctx, entity);
    await linkByText(added);
  }

  for (const [id, p] of Object.entries(st.pending)) {
    if (st.links[id] || (!store.get('tasks', id) && now - p.at > 3 * GRACE_MS)) delete st.pending[id];
  }
  store.setSetting(STATE_KEY, st, { silent: true });
  setIntegration(store, NAME, { lastSync: nowIso(), lastError: null, listName, features, lastStats: stats });
  return stats;
}

// Which of the app's to-dos are in HA (for the UI).
export function haLinkedTaskIds(store) {
  const st = store.getSetting(STATE_KEY);
  return new Set(st ? [...Object.keys(st.links || {}), ...Object.keys(st.pending || {})] : []);
}
