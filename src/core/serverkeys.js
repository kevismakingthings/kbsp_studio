// What a computer hands to the sync server for a service, read from this computer's own keys.
import { IntegrationError } from './integrations/context.js';
import { esignProvider } from './integrations/esign.js';
import { instagramStatus } from './integrations/instagram.js';
import { SERVICE_LABELS, fingerprint } from './services.js';

const IG_TOKEN = 'instagram_token';

export async function serviceSecrets(ctx, name) {
  const notConnected = () => new IntegrationError(`Connect ${SERVICE_LABELS[name] || name} on this computer first.`);
  if (name === 'instagram') {
    const token = (await instagramStatus(ctx)).connected ? await ctx.host.secretGet(IG_TOKEN) : null;
    if (!token) throw notConnected();
    return { secrets: { [IG_TOKEN]: token }, settings: {} };
  }
  if (name === 'esign') {
    const p = esignProvider(ctx.store);
    const st = await p.status(ctx);
    const key = st.connected ? await ctx.host.secretGet(p.secretKey) : null;
    if (!key) throw notConnected();
    return { secrets: { [p.secretKey]: key }, settings: { provider: p.id, baseUrl: st.baseUrl } };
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
