// What a computer hands to the sync server for a service, read from this computer's own keys.
import { IntegrationError } from './integrations/context.js';
import { esignProvider } from './integrations/esign.js';
import { instagramStatus, tokenKind } from './integrations/instagram.js';
import { SERVICE_LABELS, fingerprint, serverServices } from './services.js';

const IG_TOKEN = 'instagram_token';
// This computer's time zone goes along with each switch (it isn't a secret): the server runs in
// UTC, and a contract's date and the job's dates must be the studio's.
const timeZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || undefined; } catch { return undefined; } };
const withZone = (settings) => { const z = timeZone(); return z ? { ...settings, timeZone: z } : settings; };

export async function serviceSecrets(ctx, name) {
  const notConnected = () => new IntegrationError(`Connect ${SERVICE_LABELS[name] || name} on this computer first.`);
  if (name === 'instagram') {
    const token = (await instagramStatus(ctx)).connected ? await ctx.host.secretGet(IG_TOKEN) : null;
    if (!token) throw notConnected();
    return { secrets: { [IG_TOKEN]: token }, settings: withZone({}) };
  }
  if (name === 'esign') {
    const p = esignProvider(ctx.store);
    const st = await p.status(ctx);
    const key = st.connected ? await ctx.host.secretGet(p.secretKey) : null;
    if (!key) throw notConnected();
    return { secrets: { [p.secretKey]: key }, settings: withZone({ provider: p.id, baseUrl: st.baseUrl }) };
  }
  throw new Error('Unknown service: ' + name);
}

// The fingerprint of what serviceSecrets would send; null when not connected here.
export async function localFingerprint(ctx, name) {
  try {
    return await fingerprint((await serviceSecrets(ctx, name)).secrets);
  } catch {
    return null;
  }
}

const sameSite = (a, b) => String(a || '').trim().replace(/\/+$/, '').toLowerCase() === String(b || '').trim().replace(/\/+$/, '').toLowerCase();

// The server holds a different key than this computer (for e-signing, or another service or
// address): "Turn the switch off and on to update it."
// IG tokens are left out: each side refreshes its own copy, so they drift apart on purpose.
export async function serverKeyStale(ctx, name) {
  const svc = serverServices(ctx.store)[name] || {};
  const theirs = svc.fingerprint;
  if (!theirs) return false;
  if (name === 'instagram') {
    const t = await ctx.host.secretJSON(IG_TOKEN);
    if (t && tokenKind(t.access_token) === 'instagram') return false;
  }
  let mine;
  try { mine = await serviceSecrets(ctx, name); } catch { return false; } // not connected here
  if (name === 'esign' && svc.provider && (svc.provider !== mine.settings.provider || !sameSite(svc.baseUrl, mine.settings.baseUrl))) return true;
  return (await fingerprint(mine.secrets)) !== theirs;
}
