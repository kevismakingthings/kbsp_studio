// Instagram (business/creator account). Reads only your own profile, posts and insights.
//
// Two kinds of token work, told apart by their first letters:
// - Unified login (the only setup Meta offers new apps; tokens start with "EAA"): a "system-user
//   access token" generated in your Meta app's API setup with Unified login. Calls go to
//   graph.facebook.com with your Instagram account's ID (from /me/assigned_instagram_accounts);
//   /me is the system user, not the account. These tokens don't expire unless the configuration
//   says so, or the app is removed from your business portfolio.
//   See developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
// - Instagram login (older apps only; tokens start with "IG"): graph.instagram.com and /me. The
//   token lasts 60 days and is refreshed automatically once it is more than a day old.
//
// Metric names on these APIs change between versions, so every insight request is made defensively:
// a metric the API rejects is skipped and the rest still come through.
import { endpoints, qs, apiError, IntegrationError, getIntegration, setIntegration } from './context.js';
import { nowIso, today, localDate } from '../util.js';

const TOKEN = 'instagram_token';
const DAY = 86400000;

export const tokenKind = (token) => (/^IG/.test(String(token || '').trim()) ? 'instagram' : 'unified');

export async function instagramStatus(ctx) {
  const t = await ctx.host.secretJSON(TOKEN);
  const cfg = getIntegration(ctx.store, 'instagram');
  const kind = t ? t.kind || 'instagram' : null;
  return {
    connected: !!(t && t.access_token && (kind === 'instagram' || t.ig_id)), kind, username: cfg.username,
    accounts: cfg.accounts || [], accountId: t && t.ig_id, expiresAt: t && t.expires_at,
    lastSync: cfg.lastSync, lastError: cfg.lastError, skipped: cfg.skippedMetrics || [], insightsError: cfg.insightsError || null,
  };
}

// Which server, and the path of "my account", for this token.
function api(ctx, t) {
  const ep = endpoints(ctx);
  return t.kind === 'unified' ? { base: ep.facebookGraph, me: `/${t.ig_id}` } : { base: ep.instagram, me: '/me' };
}

export async function get(ctx, t, path, params) {
  const { base, me } = api(ctx, t);
  return ctx.host.http({ url: `${base}${path.replace(/^\/me(?=\/|$)/, me)}?${qs({ ...params, access_token: t.access_token })}` });
}

export async function post(ctx, t, path, json) {
  const { base, me } = api(ctx, t);
  return ctx.host.http({ method: 'POST', url: `${base}${path.replace(/^\/me(?=\/|$)/, me)}?${qs({ access_token: t.access_token })}`, json });
}

// Meta error code 190: the token is expired or was revoked.
export function failure(r, t) {
  const e = apiError('Instagram', r);
  const code = r.json()?.error?.code;
  if (code === 190 || r.status === 401) {
    return new IntegrationError(t && t.kind === 'unified'
      ? 'Instagram: the access token stopped working (it expired, or the app was removed from your business portfolio). Generate a new one in your Meta app (API setup with Unified login) and connect again.'
      : 'Instagram: the access token expired. Generate a new one in your Meta app and connect again.', { status: r.status, reconnect: true, detail: e.detail });
  }
  return e;
}

export async function connectInstagram(ctx, rawToken, { accountId } = {}) {
  const token = String(rawToken || '').trim();
  if (!token) throw new IntegrationError('Paste the access token from your Meta app dashboard.');
  const kind = tokenKind(token);
  if (kind === 'instagram') {
    const t = { kind, access_token: token };
    const r = await get(ctx, t, '/me', { fields: 'user_id,username,account_type,followers_count,media_count' });
    if (!r.ok) throw failure(r, t);
    const me = r.json();
    await ctx.host.secretSet(TOKEN, { ...t, expires_at: Date.now() + 60 * DAY, refreshed_at: Date.now() });
    setIntegration(ctx.store, 'instagram', { username: me.username, userId: me.user_id || me.id, accountType: me.account_type, accounts: [], lastError: null, insightsError: null });
    await refreshToken(ctx, { force: true }).catch(() => {}); // learns the real expiry when allowed
    return instagramStatus(ctx);
  }

  // Unified login: find the Instagram account(s) this token was given.
  const probe = { kind, access_token: token, ig_id: 'me' };
  const r = await get(ctx, probe, '/me/assigned_instagram_accounts', { fields: 'id,username' });
  if (!r.ok) throw failure(r, probe);
  const accounts = ((r.json() || {}).data || []).map((a) => ({ id: String(a.id), username: a.username || null }));
  if (!accounts.length) {
    throw new IntegrationError('That token works, but no Instagram account was shared with it. Generate it again and, when Meta asks, pick your business portfolio and your Instagram account.');
  }
  const chosen = accounts.find((a) => a.id === accountId) || accounts[0];
  const t = { kind, access_token: token, ig_id: chosen.id };
  const p = await get(ctx, t, '/me', { fields: 'id,username,followers_count,media_count' });
  if (!p.ok) throw failure(p, t);
  const me = p.json();
  // Insights need instagram_manage_insights in the app's configuration; say so now rather than at the first sync.
  const ins = await get(ctx, t, '/me/insights', { metric: 'reach', period: 'day', metric_type: 'total_value' });
  const insightsError = ins.ok ? null : `Instagram didn't allow reading insights (${apiError('Instagram', ins).message.replace(/^Instagram: /, '')}). In your Meta app's Unified login configuration, add the instagram_manage_insights permission, then generate a new token.`;
  await ctx.host.secretSet(TOKEN, { ...t, expires_at: null, refreshed_at: Date.now() });
  setIntegration(ctx.store, 'instagram', { username: me.username || chosen.username, userId: chosen.id, accountType: null, accounts, lastError: null, insightsError });
  return instagramStatus(ctx);
}

// Several Instagram accounts shared with one Unified login token: pick the one to follow.
export async function chooseInstagramAccount(ctx, accountId) {
  const t = await ctx.host.secretJSON(TOKEN);
  if (!t || t.kind !== 'unified') throw new IntegrationError('Instagram is not connected on this computer.', { reconnect: true });
  return connectInstagram(ctx, t.access_token, { accountId });
}

export async function disconnectInstagram(ctx) {
  await ctx.host.secretDelete(TOKEN);
}

export async function currentToken(ctx) {
  const t = await ctx.host.secretJSON(TOKEN);
  if (!t) throw new IntegrationError('Instagram is not connected on this computer.', { reconnect: true });
  return { kind: 'instagram', ...t };
}

// Instagram-login tokens last 60 days and are refreshed once a day. Unified login tokens aren't refreshed.
export async function refreshToken(ctx, { force = false } = {}) {
  const t = await currentToken(ctx);
  if (t.kind === 'unified') return t;
  if (!force && Date.now() - (t.refreshed_at || 0) < DAY) return t;
  const r = await get(ctx, t, '/refresh_access_token', { grant_type: 'ig_refresh_token' });
  if (!r.ok) {
    if (t.expires_at && t.expires_at < Date.now()) throw new IntegrationError('Instagram token expired. Generate a new one and connect again.', { reconnect: true });
    return t; // tokens under 24h old can't be refreshed yet; keep using it
  }
  const j = r.json();
  const next = { ...t, access_token: j.access_token || t.access_token, expires_at: Date.now() + (j.expires_in || 60 * 86400) * 1000, refreshed_at: Date.now() };
  await ctx.host.secretSet(TOKEN, next);
  return next;
}

// value of one metric from either response shape (values[] or total_value)
function metricValue(m) {
  if (!m) return null;
  if (m.total_value && m.total_value.value != null) return Number(m.total_value.value);
  if (Array.isArray(m.values) && m.values.length) {
    const v = m.values[m.values.length - 1].value;
    return typeof v === 'number' ? v : null;
  }
  return null;
}

// Ask for several metrics; if the API refuses the batch, ask one by one and skip the refused ones.
async function insights(ctx, t, path, metrics, extra, skipped) {
  const out = {};
  const tryBatch = async (list) => {
    const r = await get(ctx, t, path, { metric: list.join(','), ...extra });
    if (!r.ok) return false;
    for (const m of (r.json() || {}).data || []) out[m.name] = metricValue(m);
    return true;
  };
  if (!(await tryBatch(metrics))) {
    for (const m of metrics) if (!(await tryBatch([m]))) skipped.add(m);
  }
  return out;
}

export async function syncInstagram(ctx, { mediaLimit = 50 } = {}) {
  const { store } = ctx;
  const t = await refreshToken(ctx);
  const skipped = new Set();
  const me = await get(ctx, t, '/me', { fields: `${t.kind === 'unified' ? 'id' : 'user_id'},username,followers_count,follows_count,media_count` });
  if (!me.ok) {
    const e = failure(me, t);
    setIntegration(store, 'instagram', { lastError: e.message });
    throw e;
  }
  const profile = me.json();

  // Unified login's account metrics (Meta's Instagram User Insights reference) don't include profile views or website clicks.
  const accountMetrics = t.kind === 'unified' ? ['reach', 'views', 'follows_and_unfollows'] : ['reach', 'views', 'profile_views', 'website_clicks', 'follows_and_unfollows'];
  const account = await insights(ctx, t, '/me/insights', accountMetrics, { period: 'day', metric_type: 'total_value' }, skipped);

  const date = today();
  const snap = store.list('social_snapshots', { where: { platform: 'instagram', date } })[0];
  store.save('social_snapshots', {
    ...(snap || {}), platform: 'instagram', date, source: 'api',
    followers: profile.followers_count ?? null, following: profile.follows_count ?? null, posts: profile.media_count ?? null,
    reach: account.reach ?? null, views: account.views ?? null, profile_views: account.profile_views ?? null,
    website_clicks: account.website_clicks ?? null, new_followers: account.follows_and_unfollows ?? null,
  });

  // posts: list, then insights for those from the last 30 days (older ones stop changing)
  const ml = await get(ctx, t, '/me/media', {
    fields: 'id,caption,media_type,media_product_type,permalink,timestamp,thumbnail_url,media_url,like_count,comments_count',
    limit: mediaLimit,
  });
  if (!ml.ok) throw failure(ml, t);
  const media = (ml.json() || {}).data || [];
  const existing = Object.fromEntries(store.list('social_posts', { where: { platform: 'instagram' } }).map((p) => [p.external_id, p]));
  let updated = 0;
  for (const m of media) {
    const cur = existing[m.id];
    const fresh = Date.now() - new Date(m.timestamp).getTime() < 30 * DAY;
    let ins = {};
    if (fresh || !cur || !cur.metrics_updated_at) {
      ins = await insights(ctx, t, `/${m.id}/insights`, ['reach', 'views', 'saved', 'shares', 'total_interactions'], {}, skipped);
    }
    const kind = m.media_product_type === 'REELS' ? 'reel' : m.media_type === 'CAROUSEL_ALBUM' ? 'carousel' : m.media_product_type === 'STORY' ? 'story' : m.media_type === 'VIDEO' ? 'video' : 'photo';
    store.save('social_posts', {
      ...(cur || {}), platform: 'instagram', external_id: m.id, status: 'posted', source: 'api', kind,
      posted_at: m.timestamp ? localDate(m.timestamp) : null, caption: m.caption || '', permalink: m.permalink,
      thumbnail_url: m.thumbnail_url || (m.media_type === 'IMAGE' ? m.media_url : null) || (cur && cur.thumbnail_url) || null,
      likes: m.like_count ?? (cur && cur.likes) ?? null, comments: m.comments_count ?? (cur && cur.comments) ?? null,
      reach: ins.reach ?? (cur && cur.reach) ?? null, views: ins.views ?? (cur && cur.views) ?? null,
      saves: ins.saved ?? (cur && cur.saves) ?? null, shares: ins.shares ?? (cur && cur.shares) ?? null,
      interactions: ins.total_interactions ?? (cur && cur.interactions) ?? null,
      metrics_updated_at: Object.keys(ins).length ? nowIso() : cur && cur.metrics_updated_at,
    });
    updated++;
  }
  setIntegration(store, 'instagram', { username: profile.username, lastSync: nowIso(), lastError: null, skippedMetrics: [...skipped] });
  return { followers: profile.followers_count, posts: updated, skipped: [...skipped] };
}
