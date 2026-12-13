// A local stand-in for Google (OAuth, Calendar, Places), Instagram (both setups), DocuSeal, Documenso, Home Assistant,
// Open-Meteo and Nominatim, built from their published API shapes. Tests point the app at it through
// config.json "endpoints".
import http from 'node:http';
import crypto from 'node:crypto';

// HA keeps date-times in its own time zone (dt_util.as_local); the mock's HA is in Los Angeles.
// A date-time without an offset is read as HA-local time, as cv.datetime + as_local do.
export function haLocalIso(text, tz = 'America/Los_Angeles') {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/.exec(String(text));
  if (!m) return undefined;
  const offsetOf = (date) => {
    const name = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'longOffset' }).formatToParts(date).find((p) => p.type === 'timeZoneName').value;
    const o = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
    return o ? (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])) : 0;
  };
  let utc;
  const wall = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] || '00'}Z`);
  if (m[5]) utc = Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4] || '00'}${m[5] === 'Z' ? 'Z' : m[5]}`);
  else utc = wall - offsetOf(new Date(wall)) * 60_000;
  const off = offsetOf(new Date(utc));
  const local = new Date(utc + off * 60_000).toISOString().slice(0, 19);
  const pad = (n) => String(n).padStart(2, '0');
  return `${local}${off < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(off) / 60))}:${pad(Math.abs(off) % 60)}`;
}

const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function startMockApis() {
  const state = {
    google: { codes: new Map(), refresh: new Set(), access: new Set(), calendars: new Map(), events: new Map(), seq: 0, changeLog: [], requests: [] },
    ig: { token: 'IGTOKEN', followers: 2431, refreshCalls: 0 },
    // Unified login: a system-user token, the Instagram accounts shared with it, and whether its
    // configuration includes instagram_manage_insights
    fb: { token: 'EAATESTSUAT', accounts: [{ id: '17841400000000001', username: 'kev_bots_shots' }], insights: true, revoked: false, calls: [] },
    // Instagram DMs (Unified login): conversations of the first account; messaging off = no instagram_manage_messages
    dm: { messaging: true, expand: true, convs: [], seq: 0, sent: [] },
    docuseal: { submissions: new Map(), lastBody: null },
    documenso: { token: 'api_TESTTOKEN', envelopes: new Map(), lastPayload: null, lastFile: null, lastDistribute: null },
    ha: { token: 'HATOKEN', lists: new Map(), calls: [], seq: 100 },
    tracker: { key: 'TRACKERKEY', pages: new Map(), files: new Map(), calls: [] },
    places: { reviews: [{ name: 'places/X/reviews/1', rating: 5, text: { text: 'Kevin was amazing!' }, authorAttribution: { displayName: 'Nathan' }, publishTime: '2026-12-01T00:00:00Z', googleMapsUri: 'https://maps.google.com/r1' }] },
  };
  let base = '';

  const send = (res, status, body, headers = {}) => {
    const buf = Buffer.isBuffer(body) ? body : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    res.writeHead(status, { 'Content-Type': Buffer.isBuffer(body) ? 'application/pdf' : 'application/json', ...headers });
    res.end(buf);
  };
  const readRaw = (req) => new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
  const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer /, '');

  // ---- google calendar helpers ----
  const g = state.google;
  function touch(ev) {
    g.seq++;
    ev.etag = `"e${g.seq}"`;
    ev.updated = new Date(Date.now() + g.seq).toISOString();
    g.changeLog.push({ seq: g.seq, id: ev.id });
  }
  g.editEvent = (id, patch) => { const ev = g.events.get(id); Object.assign(ev, patch); touch(ev); return ev; };
  g.addEvent = (calId, ev) => { const id = 'phone' + crypto.randomBytes(4).toString('hex'); const e = { id, calId, status: 'confirmed', ...ev }; g.events.set(id, e); touch(e); return e; };
  g.deleteEvent = (id) => { const ev = g.events.get(id); ev.status = 'cancelled'; touch(ev); };

  const igMedia = () => {
    const now = Date.now();
    return [
      { id: 'm1', caption: 'Biscuit the corgi 🐶', media_type: 'VIDEO', media_product_type: 'REELS', permalink: 'https://www.instagram.com/reel/m1/', timestamp: new Date(now - 2 * 86400000).toISOString(), thumbnail_url: `${base}/img/x.png`, like_count: 320, comments_count: 14 },
      { id: 'm2', caption: 'Headshots at UCI', media_type: 'CAROUSEL_ALBUM', media_product_type: 'FEED', permalink: 'https://www.instagram.com/p/m2/', timestamp: new Date(now - 5 * 86400000).toISOString(), media_url: `${base}/img/y.png`, like_count: 110, comments_count: 3 },
    ];
  };
  const mediaInsights = (id, metrics) => {
    if (id === 'm2' && metrics.includes('views')) return [400, { error: { message: 'views not supported for this media', code: 100 } }];
    const vals = { reach: id === 'm1' ? 4100 : 900, views: 5400, saved: id === 'm1' ? 41 : 6, shares: 12, total_interactions: 400 };
    return [200, { data: metrics.map((n) => ({ name: n, period: 'lifetime', values: [{ value: vals[n] }] })) }];
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, base);
    const p = url.pathname;
    const raw = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readRaw(req) : Buffer.alloc(0);
    const body = raw.toString();
    try {
      // ---------------- shoot tracker API (kev-bot.me repo, cloudflare/tracker-api) ----------------
      if (p === '/tracker/track' || p.startsWith('/tracker/track/')) {
        const t = state.tracker;
        t.calls.push(`${req.method} ${p}`);
        if (bearer(req) !== t.key) return send(res, 401, { error: 'missing or wrong key' });
        const l = p.match(/^\/tracker\/track\/([a-z0-9]+)\/files$/);
        if (l && req.method === 'GET') {
          const out = {};
          for (const [k, v] of t.files) if (k.startsWith(`${l[1]}/`)) out[k.slice(l[1].length + 1)] = v.sha256;
          return send(res, 200, { code: l[1], files: out });
        }
        const f = p.match(/^\/tracker\/track\/([a-z0-9]+)\/files\/([a-z_]+)$/);
        if (f) {
          const key = `${f[1]}/${f[2]}`;
          if (req.method === 'PUT') { t.files.set(key, { bytes: new Uint8Array(raw), type: req.headers['content-type'], name: req.headers['x-file-name'], sha256: crypto.createHash('sha256').update(raw).digest('hex') }); return send(res, 200, { code: f[1], name: f[2], size: raw.length }); }
          if (req.method === 'DELETE') return send(res, 200, { deleted: t.files.delete(key) });
          return send(res, 405, { error: 'method not allowed' });
        }
        const code = p.slice('/tracker/track/'.length);
        if (!code && req.method === 'GET') return send(res, 200, { trackers: [...t.pages.keys()].map((c) => ({ code: c, name: t.pages.get(c).name })) });
        if (req.method === 'PUT') { t.pages.set(code, JSON.parse(body)); return send(res, 200, { code }); }
        if (req.method === 'DELETE') {
          for (const k of [...t.files.keys()]) if (k.startsWith(`${code}/`)) t.files.delete(k);
          return t.pages.delete(code) ? send(res, 200, { deleted: true }) : send(res, 404, { error: 'not found' });
        }
        return send(res, 405, { error: 'method not allowed' });
      }
      // ---------------- Google OAuth ----------------
      if (p === '/google/auth') {
        const code = 'code-' + crypto.randomBytes(6).toString('hex');
        g.codes.set(code, { challenge: url.searchParams.get('code_challenge'), redirect: url.searchParams.get('redirect_uri'), scope: url.searchParams.get('scope') });
        const to = `${url.searchParams.get('redirect_uri')}/?code=${code}&state=${url.searchParams.get('state')}&scope=x`;
        res.writeHead(302, { Location: to }); res.end(); return;
      }
      if (p === '/google/token') {
        const f = new URLSearchParams(body);
        if (f.get('grant_type') === 'authorization_code') {
          const c = g.codes.get(f.get('code'));
          if (!c) return send(res, 400, { error: 'invalid_grant' });
          const expect = b64url(crypto.createHash('sha256').update(f.get('code_verifier') || '').digest());
          if (expect !== c.challenge || c.redirect !== f.get('redirect_uri')) return send(res, 400, { error: 'invalid_grant', error_description: 'PKCE or redirect mismatch' });
          g.codes.delete(f.get('code'));
          const access = 'at-' + crypto.randomBytes(4).toString('hex'), refresh = 'rt-' + crypto.randomBytes(4).toString('hex');
          g.access.add(access); g.refresh.add(refresh);
          return send(res, 200, { access_token: access, refresh_token: refresh, expires_in: 3599, token_type: 'Bearer' });
        }
        if (f.get('grant_type') === 'refresh_token') {
          if (!g.refresh.has(f.get('refresh_token'))) return send(res, 400, { error: 'invalid_grant' });
          const access = 'at-' + crypto.randomBytes(4).toString('hex');
          g.access.add(access);
          return send(res, 200, { access_token: access, expires_in: 3599 });
        }
        return send(res, 400, { error: 'unsupported_grant_type' });
      }
      // ---------------- Google Calendar ----------------
      if (p.startsWith('/calendar/')) {
        g.requests.push(`${req.method} ${p}`);
        if (!g.access.has(bearer(req))) return send(res, 401, { error: { code: 401, message: 'Invalid Credentials' } });
        const parts = p.split('/').slice(2).map(decodeURIComponent); // ['calendars', id, 'events', evId]
        if (p === '/calendar/freeBusy' && req.method === 'POST') {
          const q = JSON.parse(body);
          const day = q.timeMin.slice(0, 10);
          return send(res, 200, { calendars: { primary: { busy: [{ start: `${day}T21:00:00Z`, end: `${day}T22:30:00Z` }] } } });
        }
        if (parts[0] === 'calendars' && parts.length === 1 && req.method === 'POST') {
          const id = 'cal' + crypto.randomBytes(4).toString('hex') + '@group.calendar.google.com';
          const cal = { id, ...JSON.parse(body) };
          g.calendars.set(id, cal);
          return send(res, 200, cal);
        }
        const cal = g.calendars.get(parts[1]);
        if (!cal) return send(res, 404, { error: { code: 404, message: 'Not Found' } });
        if (parts.length === 2) return send(res, 200, cal);
        if (parts[2] === 'events' && parts.length === 3 && req.method === 'GET') {
          const token = url.searchParams.get('syncToken');
          let ids;
          if (token) {
            const since = Number(token.replace('s', ''));
            if (!Number.isFinite(since)) return send(res, 410, { error: { code: 410, message: 'Sync token is no longer valid' } });
            ids = [...new Set(g.changeLog.filter((c) => c.seq > since).map((c) => c.id))];
          } else {
            ids = [...g.events.values()].filter((e) => e.status !== 'cancelled').map((e) => e.id);
          }
          const items = ids.map((id) => g.events.get(id)).filter((e) => e && e.calId === cal.id);
          return send(res, 200, { items, nextSyncToken: 's' + g.seq });
        }
        if (parts[2] === 'events' && parts.length === 3 && req.method === 'POST') {
          const id = 'ev' + crypto.randomBytes(5).toString('hex');
          const ev = { id, calId: cal.id, status: 'confirmed', ...JSON.parse(body) };
          g.events.set(id, ev); touch(ev);
          return send(res, 200, ev);
        }
        const ev = g.events.get(parts[3]);
        if (!ev || ev.status === 'cancelled') return send(res, 404, { error: { code: 404, message: 'Not Found' } });
        if (req.method === 'PATCH') { Object.assign(ev, JSON.parse(body)); touch(ev); return send(res, 200, ev); }
        if (req.method === 'DELETE') { ev.status = 'cancelled'; touch(ev); res.writeHead(204); res.end(); return; }
        return send(res, 200, ev);
      }
      // ---------------- Google Places ----------------
      if (p.startsWith('/places/')) {
        if (req.headers['x-goog-api-key'] !== 'PLACESKEY') return send(res, 403, { error: { code: 403, message: 'API key not valid.' } });
        // Like the real API: a business with no public address (a "service-area business", typical for photographers)
        // only comes back when includePureServiceAreaBusinesses is true, and has no formattedAddress.
        if (p === '/places/places:searchText') {
          state.places.searches = (state.places.searches || 0) + 1;
          const b = JSON.parse(body || '{}');
          return send(res, 200, b.includePureServiceAreaBusinesses ? { places: [{ id: 'ChIJkbsp', displayName: { text: "kev_bot's shots! photography" } }] } : {});
        }
        if (!req.headers['x-goog-fieldmask']) return send(res, 400, { error: { message: 'FieldMask is a required parameter' } });
        if (p !== '/places/places/ChIJkbsp') return send(res, 404, { error: { code: 404, message: 'Requested entity was not found.', status: 'NOT_FOUND' } });
        return send(res, 200, {
          id: 'ChIJkbsp', displayName: { text: "kev_bot's shots! photography" }, rating: 5, userRatingCount: 23,
          reviews: state.places.reviews, googleMapsUri: 'https://maps.google.com/?cid=1',
          googleMapsLinks: { writeAReviewUri: 'https://search.google.com/local/writereview?placeid=ChIJkbsp' },
        });
      }
      // ---------------- Instagram ----------------
      if (p.startsWith('/img/')) {
        const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
        res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(png);
      }
      if (p.startsWith('/ig/')) {
        const token = url.searchParams.get('access_token');
        if (token !== state.ig.token) return send(res, 400, { error: { message: 'Invalid OAuth access token', type: 'OAuthException', code: 190 } });
        if (p === '/ig/refresh_access_token') { state.ig.refreshCalls++; return send(res, 200, { access_token: state.ig.token, token_type: 'bearer', expires_in: 5183944 }); }
        if (p === '/ig/me') return send(res, 200, { user_id: '1784', username: 'kev_bots_shots', account_type: 'BUSINESS', followers_count: state.ig.followers, follows_count: 310, media_count: 2 });
        if (p === '/ig/me/insights') {
          const metrics = url.searchParams.get('metric').split(',');
          if (metrics.includes('follows_and_unfollows')) return send(res, 400, { error: { message: '(#100) metric[4] must be one of the following values: ...' } });
          return send(res, 200, { data: metrics.map((m) => ({ name: m, period: 'day', total_value: { value: { reach: 1200, views: 5300, profile_views: 85, website_clicks: 9 }[m] } })) });
        }
        if (p === '/ig/me/media') return send(res, 200, { data: igMedia() });
        const m = /^\/ig\/(m\d)\/insights$/.exec(p);
        if (m) return send(res, ...mediaInsights(m[1], url.searchParams.get('metric').split(',')));
        return send(res, 404, { error: { message: 'Unknown path' } });
      }
      // ---------------- Instagram API with Unified Login (graph.facebook.com) ----------------
      if (p.startsWith('/fb/v27.0/')) {
        const fb = state.fb;
        const q = p.slice('/fb/v27.0'.length);
        fb.calls.push(q);
        const token = url.searchParams.get('access_token');
        if (token !== fb.token || fb.revoked) return send(res, 400, { error: { message: fb.revoked ? 'Error validating access token: The session has been invalidated because the user changed their password or Facebook has changed the session for security reasons.' : 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 } });
        const fields = (url.searchParams.get('fields') || '').split(',').filter(Boolean);
        const err = (status, message, code) => send(res, status, { error: { message, type: 'OAuthException', code } });
        if (q === '/me') return send(res, 200, fields.includes('client_business_id') ? { client_business_id: '900000000000001', id: '1220000000000001' } : { id: '1220000000000001', name: 'KBSP Studio system user' });
        if (q === '/me/assigned_instagram_accounts') return send(res, 200, { data: fb.accounts, paging: { cursors: { before: 'QVFI', after: 'QVFJ' } } });
        if (q.startsWith('/me/')) return err(400, '(#100) Tried accessing nonexisting field on node type (SystemUser)', 100);
        // ---- Instagram messaging ----
        const dm = state.dm;
        const noMessaging = () => err(403, '(#3) Application does not have the capability to make this API call.', 3);
        const cm = /^\/(\d+)\/(conversations|messages)$/.exec(q);
        if (cm) {
          if (!fb.accounts.find((a) => a.id === cm[1])) return err(400, `(#100) Unsupported request. Object with ID '${cm[1]}' does not exist`, 100);
          if (!dm.messaging) return noMessaging();
          const me = fb.accounts[0];
          if (cm[2] === 'conversations' && req.method === 'GET') {
            if (url.searchParams.get('platform') !== 'instagram') return err(400, '(#100) param platform must be instagram', 100);
            const list = [...dm.convs].sort((a, b) => b.updated - a.updated);
            const limit = Number(url.searchParams.get('limit') || 25);
            return send(res, 200, { data: list.slice(0, limit).map((c) => ({ id: c.id, updated_time: dm.fmt(c.updated), ...(fields.includes('participants') ? { participants: { data: [{ username: me.username, id: me.id }, { username: c.user.username, id: c.user.id }] } } : {}) })) });
          }
          if (cm[2] === 'messages' && req.method === 'POST') {
            const b = JSON.parse(body || '{}');
            const c = dm.convs.find((x) => x.user.id === (b.recipient && b.recipient.id));
            if (!c) return send(res, 400, { error: { message: '(#100) No matching user found', type: 'OAuthException', code: 100, error_subcode: 2534014 } });
            const lastIn = [...c.messages].reverse().find((m) => !m.fromMe);
            if (!lastIn || Date.now() - lastIn.at > 24 * 3600000) return send(res, 400, { error: { message: '(#10) This message is sent outside of allowed window.', type: 'OAuthException', code: 10, error_subcode: 2534022 } });
            const id = dm.add(c, { fromMe: true, text: b.message.text });
            dm.sent.push({ to: c.user.id, text: b.message.text });
            return send(res, 200, { recipient_id: c.user.id, message_id: id });
          }
        }
        const conv = /^\/(conv_\w+)$/.exec(q);
        if (conv) {
          if (!dm.messaging) return noMessaging();
          const c = dm.convs.find((x) => x.id === conv[1]);
          if (!c) return err(400, 'Unknown conversation', 100);
          const want = /^messages\.limit\((\d+)\)(\{([^}]*)\})?$/.exec(url.searchParams.get('fields') || '');
          const n = want ? Number(want[1]) : 20;
          const recent = [...c.messages].reverse().slice(0, n);
          return send(res, 200, { id: c.id, messages: { data: recent.map((m) => (dm.expand && want && want[3] ? dm.json(c, m) : { id: m.id, created_time: dm.fmt(m.at) })) } });
        }
        const one = /^\/(mid_\w+)$/.exec(q);
        if (one) {
          for (const c of dm.convs) { const m = c.messages.find((x) => x.id === one[1]); if (m) return send(res, 200, dm.json(c, m)); }
          return err(400, 'Message deleted', 100);
        }
        const am = /^\/(\d+)(\/insights|\/media)?$/.exec(q);
        if (am) {
          const acct = fb.accounts.find((a) => a.id === am[1]);
          if (!acct) return err(400, `(#100) Unsupported get request. Object with ID '${am[1]}' does not exist, cannot be loaded due to missing permissions, or does not support this operation.`, 100);
          if (!am[2]) {
            if (fields.includes('user_id') || fields.includes('account_type')) return err(400, `(#100) Tried accessing nonexisting field (${fields.find((f) => f === 'user_id' || f === 'account_type')}) on node type (IGUser)`, 100);
            const all = { id: acct.id, username: acct.username, followers_count: state.ig.followers, follows_count: 310, media_count: 2 };
            return send(res, 200, Object.fromEntries(Object.entries(all).filter(([k]) => !fields.length || fields.includes(k) || k === 'id')));
          }
          if (am[2] === '/media') return send(res, 200, { data: igMedia() });
          if (!fb.insights) return err(403, '(#10) Application does not have permission for this action', 10);
          const metrics = url.searchParams.get('metric').split(',');
          const bad = metrics.find((x) => !['reach', 'views', 'follows_and_unfollows', 'accounts_engaged', 'total_interactions', 'likes', 'comments', 'saves', 'shares', 'replies', 'reposts', 'profile_links_taps'].includes(x));
          if (bad) return err(400, `(#100) metric[${metrics.indexOf(bad)}] must be one of the following values: reach, follower_count, ...`, 100);
          return send(res, 200, { data: metrics.map((x) => ({ name: x, period: 'day', total_value: { value: { reach: 1500, views: 6100, follows_and_unfollows: 12 }[x] } })) });
        }
        const mm = /^\/(m\d)\/insights$/.exec(q);
        if (mm) {
          if (!fb.insights) return err(403, '(#10) Application does not have permission for this action', 10);
          return send(res, ...mediaInsights(mm[1], url.searchParams.get('metric').split(',')));
        }
        return err(404, 'Unknown path ' + q, 803);
      }
      // ---------------- DocuSeal ----------------
      if (p.startsWith('/docuseal/')) {
        if (p.startsWith('/docuseal/files/')) return send(res, 200, Buffer.from('%PDF-1.4 signed copy'));
        if (req.headers['x-auth-token'] !== 'DSKEY') return send(res, 401, { error: 'Not authenticated' });
        if (p === '/docuseal/submissions' && req.method === 'GET') return send(res, 200, { data: [], pagination: {} });
        if (p === '/docuseal/submissions/pdf' && req.method === 'POST') {
          const b = JSON.parse(body);
          state.docuseal.lastBody = b;
          const id = state.docuseal.submissions.size + 1;
          const subs = b.submitters.map((s, i) => ({ id: i + 1, role: s.role, email: s.email, slug: 'slug' + id + i, embed_src: `https://docuseal.test/s/slug${id}${i}`, status: 'sent', completed_at: null, opened_at: null }));
          state.docuseal.submissions.set(id, { id, status: 'pending', submitters: subs, documents: [] });
          return send(res, 200, { id, submitters: subs, status: 'pending' });
        }
        const sm = /^\/docuseal\/submissions\/(\d+)(\/documents)?$/.exec(p);
        if (sm) {
          const s = state.docuseal.submissions.get(Number(sm[1]));
          if (!s) return send(res, 404, { error: 'Not found' });
          if (sm[2]) return send(res, 200, { id: s.id, documents: s.documents });
          return send(res, 200, s);
        }
      }
      // ---------------- Documenso (API v2) ----------------
      // Checks what the real API's zod schemas check (envelope-router/*.types.ts).
      if (p.startsWith('/documenso/api/v2/')) {
        const dm = state.documenso;
        const q = p.slice('/documenso/api/v2'.length);
        if (req.headers.authorization !== dm.token) return send(res, 401, { message: 'Unauthorized', code: 'UNAUTHORIZED' });
        const bad = (message) => send(res, 400, { message, code: 'BAD_REQUEST' });
        if (q === '/envelope' && req.method === 'GET') return send(res, 200, { data: [], count: dm.envelopes.size, currentPage: 1, perPage: Number(url.searchParams.get('perPage') || 10), totalPages: 1 });
        if (q === '/envelope/create' && req.method === 'POST') {
          if (!/^multipart\/form-data; boundary=/.test(req.headers['content-type'] || '')) return bad('Expected multipart/form-data');
          const fd = await new Response(raw, { headers: { 'content-type': req.headers['content-type'] } }).formData();
          const payload = JSON.parse(fd.get('payload'));
          const file = fd.get('files');
          if (!file || typeof file === 'string') return bad('files is required');
          const pdf = Buffer.from(await file.arrayBuffer());
          if (pdf.subarray(0, 5).toString() !== '%PDF-') return bad('Not a PDF');
          if (!['DOCUMENT', 'TEMPLATE'].includes(payload.type) || !payload.title) return bad('type and title are required');
          if (payload.meta?.distributionMethod && !['EMAIL', 'NONE'].includes(payload.meta.distributionMethod)) return bad('Invalid distributionMethod');
          if (payload.meta?.signingOrder && !['PARALLEL', 'SEQUENTIAL'].includes(payload.meta.signingOrder)) return bad('Invalid signingOrder');
          for (const r of payload.recipients || []) {
            if (r.email !== '' && !/^[^@\s]+@[^@\s]+$/.test(r.email)) return bad('Invalid email');
            if (!['SIGNER', 'APPROVER', 'CC', 'VIEWER', 'ASSISTANT'].includes(r.role)) return bad('Invalid role');
            for (const f of r.fields || []) {
              if (!['SIGNATURE', 'DATE', 'NAME', 'EMAIL', 'INITIALS', 'TEXT'].includes(f.type)) return bad('Invalid field type');
              if (!(f.page >= 1)) return bad('page must be >= 1');
              for (const k of ['positionX', 'positionY', 'width', 'height']) if (!(f[k] >= 0 && f[k] <= 100)) return bad(`${k} must be 0-100`);
            }
          }
          dm.lastPayload = payload;
          dm.lastFile = { name: file.name, type: file.type, bytes: pdf };
          const id = 'envelope_' + crypto.randomBytes(5).toString('hex');
          const recipients = (payload.recipients || []).map((r, i) => ({ id: i + 1, envelopeId: id, name: r.name, email: r.email, role: r.role, signingOrder: r.signingOrder ?? null, token: 'tok' + crypto.randomBytes(4).toString('hex'), readStatus: 'NOT_OPENED', signingStatus: 'NOT_SIGNED', sendStatus: 'NOT_SENT', signedAt: null }));
          dm.envelopes.set(id, { id, status: 'DRAFT', title: payload.title, externalId: payload.externalId ?? null, completedAt: null, recipients, envelopeItems: [{ id: 'item_' + id, title: file.name, order: 1 }] });
          return send(res, 200, { id });
        }
        if (q === '/envelope/distribute' && req.method === 'POST') {
          const b = JSON.parse(body || '{}');
          const env = dm.envelopes.get(b.envelopeId);
          if (!env) return send(res, 404, { message: 'Envelope not found', code: 'NOT_FOUND' });
          dm.lastDistribute = b;
          env.status = 'PENDING';
          env.recipients.forEach((r) => { r.sendStatus = 'SENT'; });
          return send(res, 200, { success: true, id: env.id, recipients: env.recipients.map((r) => ({ id: r.id, name: r.name, email: r.email, token: r.token, role: r.role, signingOrder: r.signingOrder, signingUrl: `https://sign.test/sign/${r.token}` })) });
        }
        let m = /^\/envelope\/item\/([^/]+)\/download$/.exec(q);
        if (m) {
          const env = [...dm.envelopes.values()].find((e) => e.envelopeItems.some((i) => i.id === m[1]));
          if (!env) return send(res, 404, { message: 'Not found', code: 'NOT_FOUND' });
          if ((url.searchParams.get('version') || 'signed') === 'signed' && env.status !== 'COMPLETED') return bad('Document is not completed');
          return send(res, 200, Buffer.from('%PDF-1.7 documenso signed copy'));
        }
        m = /^\/envelope\/([^/]+)\/audit-log\/download$/.exec(q);
        if (m) return dm.envelopes.has(m[1]) ? send(res, 200, Buffer.from('%PDF-1.7 audit log')) : send(res, 404, { message: 'Not found' });
        m = /^\/envelope\/([^/]+)$/.exec(q);
        if (m && req.method === 'GET') {
          const env = dm.envelopes.get(m[1]);
          return env ? send(res, 200, env) : send(res, 404, { message: 'Envelope not found', code: 'NOT_FOUND' });
        }
        return send(res, 404, { message: 'Unknown path ' + q });
      }
      // ---------------- Home Assistant (REST API + todo actions, as in HA core's source) ----------------
      if (p.startsWith('/ha/api')) {
        const ha = state.ha;
        if (bearer(req) !== ha.token) { res.writeHead(401, { 'Content-Type': 'text/plain' }); return res.end('401: Unauthorized'); }
        const q = p.slice('/ha/api'.length) || '/';
        const stateOf = (l) => ({
          entity_id: l.id, state: String(l.items.filter((i) => i.status === 'needs_action').length),
          attributes: { friendly_name: l.name, supported_features: l.features }, last_changed: new Date().toISOString(),
        });
        if (q === '/' && req.method === 'GET') return send(res, 200, { message: 'API running.' });
        if (q === '/states' && req.method === 'GET') return send(res, 200, [{ entity_id: 'sun.sun', state: 'above_horizon', attributes: {} }, ...[...ha.lists.values()].map(stateOf)]);
        const sm = q.match(/^\/states\/(.+)$/);
        if (sm && req.method === 'GET') {
          const l = ha.lists.get(decodeURIComponent(sm[1]));
          return l ? send(res, 200, stateOf(l)) : send(res, 404, { message: 'Entity not found.' });
        }
        const vm = q.match(/^\/services\/todo\/(\w+)$/);
        if (vm && req.method === 'POST') {
          const svc = vm[1];
          let data;
          try { data = JSON.parse(body || '{}'); } catch { return send(res, 400, { message: 'Data should be valid JSON.' }); }
          ha.calls.push({ svc, data });
          const l = ha.lists.get(data.entity_id);
          if (!l) return send(res, 400, { message: `Referenced entities ${data.entity_id} are missing or not currently available` });
          const invalid = (m) => send(res, 400, { message: m });
          const need = (bit, field) => (l.features & bit) ? null : `Entity ${l.id} does not support setting field: ${field}`;
          const checkFields = () => {
            if ('due_date' in data && 'due_datetime' in data) return 'two or more values in the same group of exclusion';
            if ('due_date' in data) return need(16, 'due_date');
            if ('due_datetime' in data) return need(32, 'due_datetime');
            if ('description' in data) return need(64, 'description');
            return null;
          };
          const dueOf = () => {
            if (data.due_date) return data.due_date;
            if (data.due_datetime) return haLocalIso(data.due_datetime);
            return null;
          };
          const find = (key) => l.items.find((i) => i.uid === key) || l.items.find((i) => i.summary === key);
          if (svc === 'get_items') {
            if (!url.searchParams.has('return_response')) return send(res, 400, { message: 'Service call requires responses but caller did not ask for responses' });
            const visible = (l.lag ? l.view : l.items).filter((i) => !(l.hideCompleted && i.status === 'completed'));
            const items = visible.filter((i) => !data.status || data.status.includes(i.status))
              .map((i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v != null)));
            return send(res, 200, { changed_states: [], service_response: { [l.id]: { items } } });
          }
          if (svc === 'add_item') {
            if (!(l.features & 1)) return invalid(`Entity ${l.id} does not support action todo.add_item`);
            if (!data.item || typeof data.item !== 'string') return send(res, 400, '400: Bad Request');
            const err = checkFields(); if (err) return invalid(err);
            const due = dueOf(); if (due === undefined) return send(res, 400, '400: Bad Request');
            l.items.push({ uid: String(++ha.seq), summary: data.item, status: 'needs_action', due, description: data.description || null });
            return send(res, 200, []);
          }
          if (svc === 'update_item') {
            if (!(l.features & 4)) return invalid(`Entity ${l.id} does not support action todo.update_item`);
            const keys = ['rename', 'status', 'due_date', 'due_datetime', 'description'];
            if (!data.item || !keys.some((k) => k in data)) return send(res, 400, '400: Bad Request');
            if ('status' in data && !['needs_action', 'completed'].includes(data.status)) return send(res, 400, '400: Bad Request');
            const err = checkFields(); if (err) return invalid(err);
            const it = find(data.item);
            if (!it) return invalid(`Unable to find To-do item: ${data.item}`);
            if ('rename' in data) it.summary = data.rename;
            if ('status' in data) { it.status = data.status; it.completed = data.status === 'completed' ? new Date().toISOString() : null; }
            if ('due_date' in data || 'due_datetime' in data) { const due = dueOf(); if (due === undefined) return send(res, 400, '400: Bad Request'); it.due = due; }
            if ('description' in data) it.description = data.description;
            return send(res, 200, []);
          }
          if (svc === 'remove_item') {
            if (!(l.features & 2)) return invalid(`Entity ${l.id} does not support action todo.remove_item`);
            const keys = [].concat(data.item || []);
            const found = keys.map(find);
            if (found.some((x) => !x)) return invalid(`Unable to find To-do item: ${keys[found.findIndex((x) => !x)]}`);
            l.items = l.items.filter((i) => !found.includes(i));
            return send(res, 200, []);
          }
          return send(res, 400, { message: `Action todo.${svc} not found` });
        }
        return send(res, 404, { message: 'Not found' });
      }
      // ---------------- weather + places search ----------------
      if (p === '/weather') {
        const date = url.searchParams.get('start_date');
        return send(res, 200, {
          daily: { time: [date], weather_code: [1], temperature_2m_max: [68.2], temperature_2m_min: [52.1], precipitation_probability_max: [10] },
          hourly: { time: Array.from({ length: 24 }, (_, h) => `${date}T${String(h).padStart(2, '0')}:00`), temperature_2m: Array(24).fill(64.4), precipitation_probability: Array(24).fill(5), cloud_cover: Array(24).fill(20), weather_code: Array(24).fill(1) },
        });
      }
      if (p === '/geo') return send(res, 200, [{ display_name: 'Bolsa Chica State Beach, Huntington Beach, California', lat: '33.6950', lon: '-118.0450' }]);
      send(res, 404, { error: 'not found: ' + p });
    } catch (e) {
      send(res, 500, { error: String(e.stack || e) });
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  // A to-do list in the mock HA. features: 103 like a Vikunja list (no MOVE, no due date without a time),
  // 127 like Local To-do. lag: get_items shows what the list held at its last refresh() (as a list
  // that polls its backend would). hideCompleted: completed items aren't returned.
  state.ha.addList = (id, name, { features = 103, items = [], lag = false, hideCompleted = false } = {}) => {
    const l = { id, name, features, lag, hideCompleted, items: items.map((i) => ({ uid: String(++state.ha.seq), status: 'needs_action', ...i })) };
    l.view = l.items.map((i) => ({ ...i }));
    state.ha.lists.set(id, l);
    return l;
  };
  state.ha.refresh = (id) => { const l = state.ha.lists.get(id); l.view = l.items.map((i) => ({ ...i })); };
  state.ha.edit = (id, uid, patch) => { const l = state.ha.lists.get(id); Object.assign(l.items.find((i) => i.uid === uid), patch); };
  state.ha.add = (id, item) => { const l = state.ha.lists.get(id); const it = { uid: String(++state.ha.seq), status: 'needs_action', ...item }; l.items.push(it); return it; };
  state.ha.remove = (id, uid) => { const l = state.ha.lists.get(id); l.items = l.items.filter((i) => i.uid !== uid); };
  state.docuseal.complete = (id) => {
    const s = state.docuseal.submissions.get(id);
    s.status = 'completed';
    s.completed_at = new Date().toISOString();
    s.submitters.forEach((x) => { x.status = 'completed'; x.completed_at = s.completed_at; });
    s.documents = [{ name: 'contract', url: `${base}/docuseal/files/signed.pdf` }];
    s.audit_log_url = `${base}/docuseal/files/audit.pdf`;
  };
  // Instagram DM helpers for tests
  const dmS = state.dm;
  dmS.fmt = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, '+0000');
  dmS.json = (c, m) => {
    const me = state.fb.accounts[0];
    const meP = { username: me.username, id: me.id }, them = { username: c.user.username, id: c.user.id };
    const out = { id: m.id, created_time: dmS.fmt(m.at), from: m.fromMe ? meP : them, to: { data: [m.fromMe ? them : meP] }, message: m.text || '' };
    if (m.image) out.attachments = { data: [{ image_data: { url: m.image, preview_url: m.image, width: 100, height: 100 } }] };
    return out;
  };
  dmS.add = (c, { fromMe = false, text = '', image = null, at = Math.max(Date.now(), ...c.messages.map((m) => m.at + 1000)) }) => {
    const id = `mid_${++dmS.seq}`;
    c.messages.push({ id, fromMe, text, image, at });
    c.updated = Math.max(c.updated || 0, at);
    return id;
  };
  dmS.incoming = (username, text, { at = Date.now(), image = null, igsid } = {}) => {
    let c = dmS.convs.find((x) => x.user.username === username);
    if (!c) { c = { id: `conv_${dmS.convs.length + 1}`, user: { id: igsid || `9${String(dmS.convs.length + 1).padStart(15, '0')}`, username }, messages: [], updated: 0 }; dmS.convs.push(c); }
    dmS.add(c, { text, image, at });
    return c;
  };
  state.documenso.open = (id) => { const e = state.documenso.envelopes.get(id); e.recipients.forEach((r) => { r.readStatus = 'OPENED'; }); };
  state.documenso.complete = (id) => {
    const e = state.documenso.envelopes.get(id);
    e.status = 'COMPLETED';
    e.completedAt = new Date().toISOString();
    e.recipients.forEach((r) => { r.readStatus = 'OPENED'; r.signingStatus = 'SIGNED'; r.signedAt = e.completedAt; });
  };
  return {
    base, state, server,
    endpoints: {
      googleAuth: `${base}/google/auth`, googleToken: `${base}/google/token`, calendarApi: `${base}/calendar`,
      places: `${base}/places`, instagram: `${base}/ig`, facebookGraph: `${base}/fb/v27.0`, openMeteo: `${base}/weather`, nominatim: `${base}/geo`,
      trackerApi: `${base}/tracker`, trackerPage: 'https://kev-bot.me/track',
    },
    docusealBase: `${base}/docuseal`,
    documensoBase: `${base}/documenso`,
    haBase: `${base}/ha`,
    close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
  };
}
