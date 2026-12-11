// Small helpers shared by the whole app (and the node tests).

export function newId() {
  const c = globalThis.crypto;
  if (c && c.randomUUID) return c.randomUUID();
  const b = new Uint8Array(16);
  c.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export const nowIso = () => new Date().toISOString();

// ---------- base64 <-> bytes ----------
export function bytesToB64(bytes) {
  const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}
export function b64ToBytes(b64) {
  const s = atob(b64);
  const u8 = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
  return u8;
}
export const textToBytes = (t) => new TextEncoder().encode(t);
export const bytesToText = (b) => new TextDecoder().decode(b);
export const b64url = (bytes) => bytesToB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// ---------- dates (local calendar dates as YYYY-MM-DD) ----------
const pad = (n) => String(n).padStart(2, '0');
export const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const today = () => ymd(new Date());
// local calendar date of a timestamp ("2026-12-09T05:00:00Z" is Dec 8 in California)
export const localDate = (iso) => (iso ? (iso.length <= 10 ? iso : ymd(new Date(iso))) : null);
export function parseYmd(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}
export function addDays(s, n) {
  const d = parseYmd(s);
  if (!d) return null;
  d.setDate(d.getDate() + n);
  return ymd(d);
}
export function daysBetween(a, b) {
  const da = parseYmd(a), db = parseYmd(b);
  if (!da || !db) return null;
  return Math.round((db - da) / 86400000);
}
export function localDateTime(dateStr, timeStr) {
  const d = parseYmd(dateStr);
  if (!d) return null;
  const m = /^(\d{1,2}):(\d{2})/.exec(timeStr || '');
  if (m) d.setHours(+m[1], +m[2], 0, 0);
  return d;
}
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function fmtDay(s, { weekday = true, year = false } = {}) {
  const d = parseYmd(s);
  if (!d) return s || '';
  return `${weekday ? WD[d.getDay()] + ' ' : ''}${MO[d.getMonth()]} ${d.getDate()}${year ? ', ' + d.getFullYear() : ''}`;
}
export function fmtTime12(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || '');
  if (!m) return t || '';
  const h = +m[1];
  return `${h % 12 || 12}:${m[2]} ${h >= 12 ? 'PM' : 'AM'}`;
}
export function fmtClock(date) {
  return fmtTime12(`${date.getHours()}:${pad(date.getMinutes())}`);
}
export function fmtAgo(iso) {
  if (!iso) return '';
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  const d = Math.round(s / 86400);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

// ---------- money ----------
export function money(n, { cents = 'auto' } = {}) {
  if (n == null || n === '' || !Number.isFinite(Number(n))) return '';
  const v = Number(n);
  const whole = Math.round(v * 100) % 100 === 0;
  const digits = cents === 'auto' ? (whole ? 0 : 2) : cents ? 2 : 0;
  return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function parseAmount(s) {
  const t = String(s == null ? '' : s).replace(/[$,\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(t) ? parseFloat(t) : null;
}

// ---------- text ----------
export function fillTemplate(text, ctx) {
  return String(text || '').replace(/\{(\w+)\}/g, (m, k) => (ctx[k] != null && ctx[k] !== '' ? String(ctx[k]) : m));
}
export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

export function safeName(s, fallback = 'Untitled') {
  const out = String(s || '').replace(/[/\\:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return out.replace(/^\.+/, '') || fallback;
}

// Tiny event emitter (works in the browser and node).
export class Emitter {
  constructor() { this._h = {}; }
  on(ev, fn) { (this._h[ev] ||= new Set()).add(fn); return () => this._h[ev].delete(fn); }
  emit(ev, arg) { for (const fn of [...(this._h[ev] || [])]) { try { fn(arg); } catch (e) { console.error(e); } } }
}

// Stable JSON for change detection.
function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, canonical(v[k])]));
  return v;
}
export function stableHash(obj) {
  const s = JSON.stringify(canonical(obj));
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}
