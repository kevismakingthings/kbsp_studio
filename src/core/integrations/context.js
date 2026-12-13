// Shared plumbing for the online services. Endpoints can be overridden per computer in
// config.json ("endpoints": {...}) for testing against local mock servers.
export const DEFAULT_ENDPOINTS = {
  googleAuth: 'https://accounts.google.com/o/oauth2/v2/auth',
  googleToken: 'https://oauth2.googleapis.com/token',
  calendarApi: 'https://www.googleapis.com/calendar/v3',
  places: 'https://places.googleapis.com/v1',
  instagram: 'https://graph.instagram.com',
  facebookGraph: 'https://graph.facebook.com/v27.0',
  openMeteo: 'https://api.open-meteo.com/v1/forecast',
  nominatim: 'https://nominatim.openstreetmap.org/search',
  trackerApi: 'https://api.kev-bot.me',
  trackerPage: 'https://kev-bot.me/track',
};

export class IntegrationError extends Error {
  constructor(message, { status, reconnect = false, detail } = {}) {
    super(message);
    this.status = status;
    this.reconnect = reconnect;
    this.detail = detail;
  }
}

// ctx = { host, store, config }
export function endpoints(ctx) {
  return { ...DEFAULT_ENDPOINTS, ...((ctx.config && ctx.config.endpoints) || {}) };
}

export function qs(params) {
  return Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

export function apiError(service, res) {
  const j = res.json() || {};
  const e = j.error || {};
  const msg = (typeof e === 'string' ? e : e.message) || j.message || j.error_description || res.text.slice(0, 200) || `HTTP ${res.status}`;
  return new IntegrationError(`${service}: ${msg}`, { status: res.status, detail: j });
}

export const getIntegration = (store, key) => store.getSetting(`integration.${key}`) || {};
export const setIntegration = (store, key, patch) =>
  store.setSetting(`integration.${key}`, { ...getIntegration(store, key), ...patch }, { silent: true });

// An error after the service took the request: it went out, whatever failed afterwards, so the
// server's worker reports it as "may have been sent", never "not sent".
export const afterSend = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { afterSend: true });
// A gateway in front of the service (502-504, Cloudflare 520-524) answered for it: the service may
// well have taken the request, so on a sending call that is "may have been sent" too.
export const gatewayError = (e) => !!e && [502, 503, 504, 520, 521, 522, 523, 524].includes(e.status);
export const sendingCall = (p) => p.catch((e) => { throw gatewayError(e) ? afterSend(e) : e; });
