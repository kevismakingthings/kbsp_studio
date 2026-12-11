// Google reviews through the Places API (New): your rating, review count, the latest reviews
// (Google returns up to 5) and the "write a review" link to send clients.
import { endpoints, apiError, IntegrationError, getIntegration, setIntegration } from './context.js';
import { nowIso, today } from '../util.js';
import { logActivity } from '../automation.js';

const KEY = 'google_places_key';

export async function reviewsStatus(ctx) {
  const cfg = getIntegration(ctx.store, 'places');
  return { connected: !!(await ctx.host.secretGet(KEY)) && !!cfg.placeId, placeId: cfg.placeId, name: cfg.name, reviewLink: cfg.reviewLink, lastSync: cfg.lastSync, lastError: cfg.lastError };
}

export async function saveReviewsConfig(ctx, { apiKey, placeId }) {
  if (apiKey != null && apiKey !== '') await ctx.host.secretSet(KEY, apiKey.trim());
  if (placeId != null) setIntegration(ctx.store, 'places', { placeId: placeId.trim() });
}

// A Place ID pasted in place of a name, e.g. from Google's Place ID Finder.
export const looksLikePlaceId = (text) => /^ChIJ[\w-]{4,}$/.test(String(text || '').trim());

// Find your Place ID by name ("kev_bot's shots photography Irvine"), or check a pasted Place ID.
export async function findPlace(ctx, text) {
  const key = await ctx.host.secretGet(KEY);
  if (!key) throw new IntegrationError('Add your Google API key first.');
  const q = String(text || '').trim();
  if (looksLikePlaceId(q)) {
    const r = await ctx.host.http({
      url: `${endpoints(ctx).places}/places/${encodeURIComponent(q)}`,
      headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,displayName,formattedAddress' },
    });
    if (r.status === 404 || r.status === 400) return [];
    if (!r.ok) throw apiError('Google Places', r);
    const p = r.json() || {};
    return [{ id: p.id || q, name: p.displayName && p.displayName.text, address: p.formattedAddress || '' }];
  }
  const r = await ctx.host.http({
    // Photographers usually hide their address (a "service-area business"); Google leaves those out unless asked.
    method: 'POST', url: `${endpoints(ctx).places}/places:searchText`, json: { textQuery: q, includePureServiceAreaBusinesses: true },
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'places.id,places.displayName,places.formattedAddress' },
  });
  if (!r.ok) throw apiError('Google Places', r);
  return ((r.json() || {}).places || []).map((p) => ({ id: p.id, name: p.displayName && p.displayName.text, address: p.formattedAddress || 'No public address (serves customers at their location)' }));
}

export const writeReviewFallback = (placeId) => `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;

export async function syncReviews(ctx) {
  const { store } = ctx;
  const key = await ctx.host.secretGet(KEY);
  const { placeId } = getIntegration(store, 'places');
  if (!key || !placeId) throw new IntegrationError('Google reviews are not set up on this computer.', { reconnect: true });
  const r = await ctx.host.http({
    url: `${endpoints(ctx).places}/places/${encodeURIComponent(placeId)}`,
    headers: { 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': 'id,displayName,rating,userRatingCount,reviews,googleMapsUri,googleMapsLinks' },
  });
  if (!r.ok) {
    const e = apiError('Google Places', r);
    setIntegration(store, 'places', { lastError: e.message });
    throw e;
  }
  const p = r.json();
  let added = 0;
  store.batch(() => {
    const date = today();
    const snap = store.list('social_snapshots', { where: { platform: 'google', date } })[0];
    store.save('social_snapshots', { ...(snap || {}), platform: 'google', date, rating: p.rating ?? null, review_count: p.userRatingCount ?? null, source: 'api' });

    const clients = store.list('clients');
    for (const rv of p.reviews || []) {
      const ext = rv.name || `${rv.publishTime}-${rv.authorAttribution && rv.authorAttribution.displayName}`;
      const cur = store.list('reviews', { where: { platform: 'google', external_id: ext } })[0];
      const author = (rv.authorAttribution && rv.authorAttribution.displayName) || '';
      let clientId = cur && cur.client_id;
      if (!clientId && author) {
        const match = clients.find((c) => c.name && c.name.trim().toLowerCase() === author.trim().toLowerCase());
        if (match) clientId = match.id;
      }
      store.save('reviews', {
        ...(cur || {}), platform: 'google', external_id: ext, author, rating: rv.rating ?? null,
        text: (rv.text && rv.text.text) || (rv.originalText && rv.originalText.text) || '', published_at: rv.publishTime || null,
        link: rv.googleMapsUri || null, client_id: clientId || null, source: 'api',
      });
      if (!cur) {
        added++;
        if (clientId) {
          for (const j of store.list('jobs', { where: { client_id: clientId } })) {
            if (!j.reviewed_at && j.delivered_at) {
              store.patch('jobs', j.id, { reviewed_at: rv.publishTime || nowIso() });
              logActivity(store, { client_id: clientId, job_id: j.id, kind: 'system', body: `Left a ${rv.rating}★ Google review` });
            }
          }
        }
      }
    }
    setIntegration(store, 'places', {
      name: p.displayName && p.displayName.text, rating: p.rating, count: p.userRatingCount,
      reviewLink: (p.googleMapsLinks && p.googleMapsLinks.writeAReviewUri) || writeReviewFallback(placeId),
      mapsUri: p.googleMapsUri, lastSync: nowIso(), lastError: null,
    });
  });
  return { rating: p.rating, count: p.userRatingCount, added };
}

export function reviewLink(store) {
  const cfg = getIntegration(store, 'places');
  return cfg.reviewLink || (cfg.placeId ? writeReviewFallback(cfg.placeId) : '');
}
