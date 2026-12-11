import React, { useEffect, useState } from 'react';
import { useApp, useStore } from '../context.js';
import { Button, Card, Empty, Field, Modal, Pill, Select, Tabs, AutoGrow, useUi } from '../components/ui.jsx';
import { LineChart, BarList, Sparkline } from '../components/charts.jsx';
import { typeLabel } from '../core/schema.js';
import { importSocialCsv } from '../core/csv.js';
import { instagramStatus } from '../core/integrations/instagram.js';
import { reviewsStatus, reviewLink } from '../core/integrations/places.js';
import { getIntegration } from '../core/integrations/context.js';
import { getPrefs } from '../core/seed.js';
import { TypeDot } from './common.jsx';
import { addDays, bytesToText, daysBetween, fmtAgo, fmtDay, localDate, today } from '../core/util.js';

const KINDS = [['photo', 'Photo'], ['carousel', 'Carousel'], ['reel', 'Reel'], ['story', 'Story'], ['video', 'Video']];
const kindLabel = (k) => (KINDS.find((x) => x[0] === k) || [k, k ? k[0].toUpperCase() + k.slice(1) : 'Post'])[1];
const n = (v) => (v == null ? '-' : Number(v).toLocaleString());
const shortDay = (d) => fmtDay(d, { weekday: false });

export function Socials() {
  const store = useStore(['social_snapshots', 'social_posts', 'reviews', 'jobs', 'clients', 'settings']);
  const { ctx, navigate, syncIntegrations, syncing } = useApp();
  const { run } = useUi();
  const [tab, setTab] = useState('overview');
  const [status, setStatus] = useState({ ig: null, places: null });
  useEffect(() => {
    Promise.all([instagramStatus(ctx).catch(() => null), reviewsStatus(ctx).catch(() => null)]).then(([ig, places]) => setStatus({ ig, places }));
  }, [ctx, syncing.instagram, syncing.places]);

  const igCfg = getIntegration(store, 'instagram');
  const plCfg = getIntegration(store, 'places');
  const snaps = store.list('social_snapshots', { where: { platform: 'instagram' }, order: 'date' });
  const gsnaps = store.list('social_snapshots', { where: { platform: 'google' }, order: 'date' });
  const posts = store.list('social_posts', { where: { platform: 'instagram' } });
  const posted = posts.filter((p) => p.status === 'posted').sort((a, b) => (b.posted_at || '').localeCompare(a.posted_at || ''));
  const reviews = store.list('reviews', { order: 'published_at desc' });

  const withF = snaps.filter((s) => s.followers != null);
  const last = withF[withF.length - 1];
  const monthAgo = [...withF].reverse().find((s) => s.date <= addDays(today(), -30));
  const lastG = gsnaps[gsnaps.length - 1];
  const recent = posted.filter((p) => p.posted_at && p.posted_at >= addDays(today(), -30));
  const avgReach = recent.filter((p) => p.reach != null).length ? Math.round(recent.reduce((s, p) => s + (p.reach || 0), 0) / recent.filter((p) => p.reach != null).length) : null;
  const prefs = getPrefs(store);
  const stale = !status.ig?.connected && (!last || daysBetween(last.date, today()) >= prefs.socialLogEveryDays);

  const syncBtn = (key, label, st) => st && st.connected
    ? <Button onClick={() => run(() => syncIntegrations({ force: true, only: key }), `${label} updated`)} disabled={syncing[key]}>{syncing[key] ? 'Updating…' : `Update ${label}`}</Button>
    : <Button kind="ghost" onClick={() => navigate('settings', null, { tab: 'connections' })}>Connect {label}</Button>;

  return (
    <div className="page">
      <header className="page-head">
        <h1>Socials</h1>
        <div className="row">
          {syncBtn('instagram', 'Instagram', status.ig)}
          {syncBtn('places', 'Google reviews', status.places)}
        </div>
      </header>
      {igCfg.lastError && <div className="banner banner-danger">Instagram: {igCfg.lastError}</div>}
      {plCfg.lastError && <div className="banner banner-danger">Google reviews: {plCfg.lastError}</div>}
      {status.ig?.connected && status.ig.skipped?.length > 0 && <div className="banner">Instagram didn't provide: {status.ig.skipped.join(', ')}. Everything else updated.</div>}
      {stale && <div className="banner">Instagram isn't connected on this computer. Log your follower count now and then so the chart stays useful. <LogFollowers /></div>}

      <div className="tiles">
        <div className="tile">
          <span className="tile-label">Instagram followers</span>
          <b className="tile-value">{last ? n(last.followers) : '-'}</b>
          <span className="muted small">{last && monthAgo ? `${last.followers - monthAgo.followers >= 0 ? '+' : ''}${last.followers - monthAgo.followers} in 30 days` : last ? `as of ${shortDay(last.date)}` : 'not logged yet'}</span>
          <Sparkline values={withF.slice(-30).map((s) => s.followers)} />
        </div>
        <div className="tile">
          <span className="tile-label">Google rating</span>
          <b className="tile-value">{lastG && lastG.rating != null ? `${lastG.rating.toFixed(1)} ★` : '-'}</b>
          <span className="muted small">{lastG && lastG.review_count != null ? `${lastG.review_count} reviews` : 'not connected'}</span>
        </div>
        <div className="tile">
          <span className="tile-label">Posts, last 30 days</span>
          <b className="tile-value">{recent.length}</b>
          <span className="muted small">{avgReach != null ? `avg reach ${n(avgReach)}` : ''}</span>
        </div>
        <div className="tile">
          <span className="tile-label">Updated</span>
          <b className="tile-value small-value">{igCfg.lastSync ? fmtAgo(igCfg.lastSync) : last ? shortDay(last.date) : '-'}</b>
          <span className="muted small">{plCfg.lastSync ? `reviews ${fmtAgo(plCfg.lastSync)}` : ''}</span>
        </div>
      </div>

      <Tabs tabs={[['overview', 'Overview'], ['posts', `Posts (${posted.length})`], ['plan', 'Plan'], ['reviews', `Reviews (${reviews.length})`]]} value={tab} onChange={setTab} />
      {tab === 'overview' && <Overview snaps={withF} posted={posted} />}
      {tab === 'posts' && <PostsTable posts={posted} />}
      {tab === 'plan' && <Planner posts={posts} />}
      {tab === 'reviews' && <Reviews reviews={reviews} />}
    </div>
  );
}

function Overview({ snaps, posted }) {
  const byKind = {};
  for (const p of posted.slice(0, 60)) {
    if (p.reach == null && p.views == null) continue;
    const k = p.kind || 'photo';
    byKind[k] ||= { sum: 0, count: 0 };
    byKind[k].sum += p.reach ?? p.views ?? 0;
    byKind[k].count++;
  }
  const kindRows = Object.entries(byKind).map(([k, v]) => ({ label: kindLabel(k), value: Math.round(v.sum / v.count), note: `${v.count} posts` })).sort((a, b) => b.value - a.value);
  const top = [...posted].filter((p) => p.reach != null || p.views != null).sort((a, b) => (b.reach ?? b.views ?? 0) - (a.reach ?? a.views ?? 0)).slice(0, 5);
  return (
    <>
      <LineChart title="Instagram followers" points={snaps.slice(-180).map((s) => ({ x: s.date, y: s.followers }))} xFormat={shortDay} />
      <div className="grid-2col">
        <BarList title="Average reach by post type (last 60 posts)" rows={kindRows} />
        <Card title="Top posts by reach">
          {top.length === 0 ? <Empty>Post stats show up after the first Instagram update or CSV import.</Empty> : (
            <ul className="plain-list">{top.map((p) => <PostLine key={p.id} p={p} />)}</ul>
          )}
        </Card>
      </div>
      <ImportCard />
    </>
  );
}

function PostLine({ p }) {
  const { host } = useApp();
  return (
    <li className="post-line">
      {p.thumbnail_url ? <img src={p.thumbnail_url} alt="" className="thumb" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : <span className="thumb" />}
      <div className="grow">
        <div className="clip">{(p.caption || '').split('\n')[0] || <span className="muted">(no caption)</span>}</div>
        <span className="muted small">{p.posted_at ? shortDay(p.posted_at) : ''} · {kindLabel(p.kind)} · reach {n(p.reach ?? p.views)}</span>
      </div>
      {p.permalink && <Button small kind="ghost" onClick={() => host.openUrl(p.permalink)}>Open</Button>}
    </li>
  );
}

function jobOptions(store) {
  const clients = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  return store.list('jobs', { order: 'shoot_date desc' }).filter((j) => j.shoot_date && j.stage !== 'lost')
    .slice(0, 150).map((j) => [j.id, `${(clients[j.client_id] || {}).name || 'Client'} · ${typeLabel(j.type)} · ${j.shoot_date}`]);
}

function PostsTable({ posts }) {
  const { store, host } = useApp();
  const [kind, setKind] = useState(null);
  const opts = jobOptions(store);
  const rows = posts.filter((p) => !kind || p.kind === kind);
  return (
    <Card actions={<Select value={kind} onChange={setKind} options={KINDS} placeholder="All types" />}>
      {rows.length === 0 ? <Empty>No posts yet. Connect Instagram or import a CSV export from Meta Business Suite.</Empty> : (
        <table className="table">
          <thead><tr><th /><th>Posted</th><th>Type</th><th>Caption</th><th className="num">Reach</th><th className="num">Views</th><th className="num">Likes</th><th className="num">Saves</th><th>Shoot</th><th /></tr></thead>
          <tbody>{rows.map((p) => (
            <tr key={p.id}>
              <td>{p.thumbnail_url ? <img src={p.thumbnail_url} alt="" className="thumb sm" loading="lazy" referrerPolicy="no-referrer" onError={(e) => { e.currentTarget.style.visibility = 'hidden'; }} /> : null}</td>
              <td className="nowrap">{p.posted_at ? shortDay(p.posted_at) : ''}</td>
              <td>{kindLabel(p.kind)}</td>
              <td className="clip-cell" title={p.caption || ''}>{(p.caption || '').split('\n')[0]}</td>
              <td className="num">{n(p.reach)}</td><td className="num">{n(p.views)}</td><td className="num">{n(p.likes)}</td><td className="num">{n(p.saves)}</td>
              <td><Select value={p.job_id} placeholder="-" options={opts} onChange={(v) => store.patch('social_posts', p.id, { job_id: v })} aria-label="Linked shoot" /></td>
              <td>{p.permalink && <Button small kind="ghost" onClick={() => host.openUrl(p.permalink)}>Open</Button>}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </Card>
  );
}

// What to post next: shoots that are delivered and OK to post but have no post yet, plus planned posts.
function Planner({ posts }) {
  const { store, navigate } = useApp();
  const { ask } = useUi();
  const [editing, setEditing] = useState(null);
  const clients = Object.fromEntries(store.list('clients').map((c) => [c.id, c]));
  const prefs = getPrefs(store);
  const linked = new Set(posts.filter((p) => p.job_id).map((p) => p.job_id));
  const jobs = store.list('jobs', { order: 'shoot_date desc' }).filter((j) => j.stage !== 'lost' && j.shoot_date && j.shoot_date <= today());
  const perm = (j) => j.posting_permission || prefs.postingDefault[j.type] || 'yes';
  const ready = jobs.filter((j) => perm(j) === 'yes' && !linked.has(j.id)).slice(0, 20);
  const held = jobs.filter((j) => perm(j) === 'hold' && !linked.has(j.id)).slice(0, 20);
  const planned = posts.filter((p) => p.status === 'planned' || p.status === 'idea').sort((a, b) => (a.planned_for || '9999').localeCompare(b.planned_for || '9999'));
  const name = (j) => (clients[j.client_id] || {}).name || 'Client';

  return (
    <div className="grid-2col">
      <Card title="Planned posts" actions={<Button small kind="primary" onClick={() => setEditing({ platform: 'instagram', status: 'planned', kind: 'carousel', planned_for: addDays(today(), 1), caption: '' })}>+ Plan a post</Button>}>
        {planned.length === 0 ? <Empty>Nothing planned. Pick a shoot on the right to plan a post.</Empty> : (
          <ul className="plain-list">{planned.map((p) => {
            const j = p.job_id && store.get('jobs', p.job_id);
            return (
              <li key={p.id} className="row between">
                <div>
                  <b>{p.planned_for ? shortDay(p.planned_for) : 'Someday'}</b> · {kindLabel(p.kind)}{j ? <> · <button className="link" onClick={() => navigate('job', j.id)}>{name(j)}</button></> : null}
                  <div className="muted small clip">{(p.caption || '').split('\n')[0]}</div>
                </div>
                <div className="row">
                  <Button small onClick={async () => { if (await ask('Mark as posted? When Instagram next updates, link the real post to the shoot in the Posts tab.')) store.patch('social_posts', p.id, { status: 'posted', posted_at: today(), source: 'manual' }); }}>Posted</Button>
                  <Button small kind="ghost" onClick={() => setEditing(p)}>Edit</Button>
                </div>
              </li>
            );
          })}</ul>
        )}
      </Card>
      <Card title="Ready to post" actions={<span className="muted small">delivered or shot, OK to post, no post yet</span>}>
        {ready.length === 0 ? <Empty>All caught up.</Empty> : (
          <ul className="plain-list">{ready.map((j) => (
            <li key={j.id} className="row between">
              <button className="link" onClick={() => navigate('job', j.id)}><TypeDot type={j.type} /> {name(j)} <span className="muted">· {typeLabel(j.type)} · {shortDay(j.shoot_date)}</span></button>
              <Button small onClick={() => setEditing({ platform: 'instagram', status: 'planned', kind: 'carousel', planned_for: addDays(today(), 1), caption: '', job_id: j.id })}>Plan</Button>
            </li>
          ))}</ul>
        )}
        {held.length > 0 && (<>
          <h4 className="subhead">On hold until announced</h4>
          <ul className="plain-list">{held.map((j) => (
            <li key={j.id} className="row between">
              <span><TypeDot type={j.type} /> {name(j)} <span className="muted">· {shortDay(j.shoot_date)}</span></span>
              <Button small kind="ghost" onClick={() => store.patch('jobs', j.id, { posting_permission: 'yes' })}>They announced</Button>
            </li>
          ))}</ul>
        </>)}
      </Card>
      {editing && <PlanModal post={editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function PlanModal({ post, onClose }) {
  const { store } = useApp();
  const [p, setP] = useState(post);
  const set = (k) => (v) => setP((x) => ({ ...x, [k]: v }));
  const save = () => {
    store.save('social_posts', { ...p, source: p.source || 'manual' });
    if (p.planned_for && !post.id) store.save('calendar_items', { kind: 'post', title: `Post: ${kindLabel(p.kind)}`, starts_at: p.planned_for, ends_at: p.planned_for, all_day: 1, job_id: p.job_id || null, source: 'manual' });
    onClose();
  };
  return (
    <Modal title={p.id ? 'Edit planned post' : 'Plan a post'} onClose={onClose}
      footer={<>{p.id && <Button kind="ghost-danger" onClick={() => { store.remove('social_posts', p.id); onClose(); }}>Delete</Button>}<span className="grow" /><Button onClick={onClose}>Cancel</Button><Button kind="primary" onClick={save}>Save</Button></>}>
      <div className="form">
        <Field label="Post on"><input type="date" value={p.planned_for || ''} onChange={(e) => set('planned_for')(e.target.value || null)} /></Field>
        <Field label="Type"><Select value={p.kind} onChange={set('kind')} options={KINDS} /></Field>
        <Field label="Shoot" wide><Select value={p.job_id} placeholder="-" onChange={set('job_id')} options={jobOptions(store)} /></Field>
        <Field label="Caption draft" wide><AutoGrow rows={4} value={p.caption || ''} onChange={(e) => set('caption')(e.target.value)} /></Field>
      </div>
      {!p.id && p.planned_for && <p className="hint">Also adds it to the calendar.</p>}
    </Modal>
  );
}

function Reviews({ reviews }) {
  const { store, host, navigate, ctx } = useApp();
  const link = reviewLink(store);
  const clients = store.list('clients', { order: 'name' });
  return (
    <Card title="Google reviews" actions={link ? <Button small kind="ghost" onClick={() => host.openUrl(link)}>Open review page</Button> : null}>
      {reviews.length === 0 ? <Empty>No reviews yet. Google's API returns up to 5 recent reviews per update; older ones you can add by hand from your Google Business Profile.</Empty> : (
        <ul className="plain-list reviews">{reviews.map((r) => (
          <li key={r.id}>
            <div className="row between">
              <span><b>{r.author}</b> <span className="stars" aria-label={`${r.rating} stars`}>{'★'.repeat(Math.round(r.rating || 0))}<span className="muted">{'★'.repeat(5 - Math.round(r.rating || 0))}</span></span> <span className="muted small">{r.published_at ? fmtAgo(r.published_at) : ''}</span></span>
              <span className="row">
                <Select value={r.client_id} placeholder="Match to client…" options={clients.map((c) => [c.id, c.name])} onChange={(v) => store.patch('reviews', r.id, { client_id: v })} aria-label="Client" />
                {r.client_id && <Button small kind="ghost" onClick={() => navigate('client', r.client_id)}>Client</Button>}
              </span>
            </div>
            {r.text && <p className="review-text">{r.text}</p>}
          </li>
        ))}</ul>
      )}
    </Card>
  );
}

function LogFollowers() {
  const { store } = useApp();
  const { ask, toast } = useUi();
  return <Button small onClick={async () => {
    const v = await ask('Current Instagram follower count:', { title: 'Log followers', input: '' });
    const num = parseInt(String(v || '').replace(/[,\s]/g, ''), 10);
    if (!Number.isFinite(num)) return;
    const cur = store.list('social_snapshots', { where: { platform: 'instagram', date: today() } })[0];
    store.save('social_snapshots', { ...(cur || {}), platform: 'instagram', date: today(), followers: num, source: cur?.source || 'manual' });
    toast('Logged');
  }}>Log followers</Button>;
}

function ImportCard() {
  const { host, store } = useApp();
  const { run } = useUi();
  return (
    <Card title="Import from a CSV">
      <p className="hint">Exports from Meta Business Suite (Insights → Export data, for posts or for daily account stats) or your own sheet with a Date column and Followers, Reach or Views columns. Re-importing updates rows instead of duplicating them.</p>
      <div className="row">
        <Button onClick={() => run(async () => {
          const path = await host.pickFile({ title: 'Choose a CSV export', filters: [{ name: 'CSV', extensions: ['csv'] }] });
          if (!path) return null;
          return importSocialCsv(store, bytesToText(await host.readPicked(path)), 'instagram');
        }, (r) => (r ? `Imported ${r.kind}: ${r.added} new, ${r.updated} updated` : null))}>Import CSV…</Button>
        <LogFollowers />
      </div>
    </Card>
  );
}
