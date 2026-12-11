// Pieces shared by several screens.
import React, { useEffect, useState } from 'react';
import { useApp } from '../context.js';
import { Select, Pill, Button, useCopy, cx } from '../components/ui.jsx';
import { STAGES, STAGE_INDEX, SHOOT_TYPES, stageLabel, typeLabel, typeColor } from '../core/schema.js';
import { setStage, jobMoney, activeContract, logActivity, syncJob } from '../core/automation.js';
import { sunSummary } from '../core/sun.js';
import { forecast } from '../core/integrations/weather.js';
import { getPrefs, getBusiness } from '../core/seed.js';
import { reviewLink } from '../core/integrations/places.js';
import { fmtDay, fmtTime12, money, firstName, fillTemplate, daysBetween, today } from '../core/util.js';
import { LOST_REASONS } from '../core/schema.js';
import { useUi } from '../components/ui.jsx';

export function TypeDot({ type }) {
  return <span className="type-dot" style={{ background: typeColor(type) }} aria-hidden />;
}

export function StagePill({ stage }) {
  const tone = { lost: 'muted', closed: 'muted', booked: 'good', inquiry: 'info', contract_sent: 'warn' }[stage];
  return <Pill tone={tone}>{stageLabel(stage)}</Pill>;
}

export function StageSelect({ job }) {
  const { store } = useApp();
  const { ask } = useUi();
  return (
    <Select value={job.stage} options={STAGES} aria-label="Stage" onChange={async (v) => {
      if (!v) return;
      let reason;
      if (v === 'lost') {
        reason = await ask('Why was it lost?', { title: 'Mark as lost', choices: [...LOST_REASONS.map((r) => [r, r]), [null, 'Cancel']] });
        if (!reason) return;
      }
      setStage(store, job, v, { reason });
    }} />
  );
}

export const TYPE_OPTIONS = SHOOT_TYPES.map((t) => [t.id, t.label]);

export function shootWhen(job) {
  if (!job.shoot_date) return 'Date TBD';
  return `${fmtDay(job.shoot_date)}${job.start_time ? ' · ' + fmtTime12(job.start_time) : ''}`;
}

// Sunset / golden hour (always) and the forecast (inside 7 days) for a shoot.
export function ShootConditions({ job, compact }) {
  const { store, ctx } = useApp();
  const prefs = getPrefs(store);
  const lat = job.lat ?? prefs.homeLocation.lat, lng = job.lng ?? prefs.homeLocation.lng;
  const sun = job.shoot_date ? sunSummary(job.shoot_date, lat, lng) : null;
  const [wx, setWx] = useState(null);
  const soon = job.shoot_date && daysBetween(today(), job.shoot_date) >= 0 && daysBetween(today(), job.shoot_date) <= 7;
  useEffect(() => {
    let live = true;
    setWx(null);
    if (soon) forecast(ctx, { lat, lng, date: job.shoot_date, time: job.start_time }).then((f) => live && setWx(f)).catch(() => {});
    return () => { live = false; };
  }, [ctx, lat, lng, job.shoot_date, job.start_time, soon]);
  if (!sun && !wx) return null;
  const approx = job.lat == null ? ' (approx.)' : '';
  return (
    <div className={cx('conditions', compact && 'compact')}>
      {sun && <span title={`Sunrise ${sun.sunrise ? sun.sunrise.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : '-'}${approx}`}>☀ golden {sun.goldenText} · sunset {sun.sunsetText}{approx}</span>}
      {wx && <span>{wx.icon} {wx.atHour ? `${wx.atHour.temp}°F at shoot time` : `${wx.tempMax}°/${wx.tempMin}°F`}, {wx.atHour ? wx.atHour.rainChance : wx.rainChance}% rain</span>}
    </div>
  );
}

// Values for {placeholders} in saved replies.
export function snippetContext(store, job, client) {
  const business = getBusiness(store);
  const prefs = getPrefs(store);
  const m = job ? jobMoney(store, job) : {};
  const pkg = job && job.package_id ? store.get('packages', job.package_id) : null;
  const sun = job && job.shoot_date ? sunSummary(job.shoot_date, job.lat ?? prefs.homeLocation.lat, job.lng ?? prefs.homeLocation.lng) : null;
  const t = m.totals;
  const balance = (m.payments || []).find((p) => p.kind === 'balance');
  return {
    first_name: firstName(client && client.name), name: client && client.name, partner: client && client.partner_name,
    type: job ? (job.title || typeLabel(job.type)).toLowerCase() : 'photo',
    date: job && job.shoot_date ? fmtDay(job.shoot_date) : '', time: job && job.start_time ? fmtTime12(job.start_time) : '',
    location: job && job.location_name, sunset: sun ? sun.sunsetText : '', golden_hour: sun ? sun.goldenText : '',
    total: m.total != null ? money(m.total) : '', retainer: t && t.known ? money(t.retainer) : '', balance: m.outstanding != null ? money(m.outstanding) : '',
    balance_due: balance && balance.due_on ? fmtDay(balance.due_on) : 'on the day of the shoot',
    retainer_pct: `${(t && t.pct) || prefs.retainerPct}%`,
    package_price: pkg && pkg.price != null ? money(pkg.price) : m.total != null ? money(m.total) : '', package_amount: pkg ? (pkg.amount_text || '').toLowerCase() : '',
    gallery_url: job && job.gallery_url, review_link: reviewLink(store), owner_name: business.ownerName, business_name: business.businessName,
  };
}

export function SnippetPicker({ job, client, onUsed }) {
  const { store } = useApp();
  const copy = useCopy();
  const snippets = store.list('snippets', { order: 'sort' });
  const ctxv = snippetContext(store, job, client);
  return (
    <div className="snippets">
      {snippets.map((s) => {
        const text = fillTemplate(s.body, ctxv);
        const missing = /\{\w+\}/.test(text);
        return (
          <button key={s.id} className="snippet" title={text} onClick={() => { copy(text, `Copied “${s.title}”${missing ? ' (some blanks left)' : ''}`); if (onUsed) onUsed(s, text); }}>
            <b>{s.title}</b><span>{text}</span>
          </button>
        );
      })}
    </div>
  );
}

export function ContactLinks({ client }) {
  const { host } = useApp();
  if (!client) return null;
  const ig = (client.instagram || '').replace(/^@/, '').trim();
  return (
    <span className="contact-links">
      {client.phone && <Button small kind="ghost" onClick={() => host.openUrl(`sms:${client.phone.replace(/[^\d+]/g, '')}`)}>Text</Button>}
      {client.email && <Button small kind="ghost" onClick={() => host.openUrl(`mailto:${client.email}`)}>Email</Button>}
      {ig && <Button small kind="ghost" onClick={() => host.openUrl(`https://ig.me/m/${encodeURIComponent(ig)}`)}>DM</Button>}
    </span>
  );
}

export function JobLine({ job, client, onClick }) {
  return (
    <button className="job-line" onClick={onClick}>
      <TypeDot type={job.type} />
      <span className="grow"><b>{client ? client.name : 'Client'}</b> · {job.title || typeLabel(job.type)}</span>
      <span className="muted">{shootWhen(job)}</span>
      <StagePill stage={job.stage} />
    </button>
  );
}

// Move a booked shoot: asks whether it counts as their reschedule, keeps an unsigned contract's
// date in step, and logs it. Returns false if cancelled. Not-yet-booked jobs just move.
export function useReschedule() {
  const { store } = useApp();
  const { ask } = useUi();
  return async (job, date, time) => {
    const patch = { shoot_date: date || null };
    if (time !== undefined) patch.start_time = time || null;
    const booked = STAGE_INDEX[job.stage] >= STAGE_INDEX.booked && job.stage !== 'lost';
    const moved = job.shoot_date && date && date !== job.shoot_date;
    let r = 'nocount';
    if (booked && moved) {
      const free = !(job.reschedule_count > 0);
      r = await ask(`Move the shoot from ${fmtDay(job.shoot_date)} to ${fmtDay(date)}?`, {
        title: 'Reschedule',
        choices: [[free ? 'free' : 'count', free ? 'Yes, use their free reschedule' : 'Yes (already used their free one)', 'primary'], ['nocount', 'Yes, don\'t count it'], [null, 'Cancel']],
      });
      if (!r) return false;
      if (r !== 'nocount') patch.reschedule_count = (job.reschedule_count || 0) + 1;
    }
    const c = activeContract(store, job.id);
    store.batch(() => {
      if (c && c.status !== 'signed' && c.data && c.data.fields) {
        const f = { ...c.data.fields };
        if ('shoot_date' in f && date) f.shoot_date = date;
        if ('shoot_time' in f && patch.start_time) f.shoot_time = patch.start_time;
        store.patch('contracts', c.id, { data: { ...c.data, fields: f } });
      }
      store.patch('jobs', job.id, patch);
      if (booked && moved) {
        logActivity(store, { client_id: job.client_id, job_id: job.id, kind: 'system', body: `Rescheduled from ${fmtDay(job.shoot_date)} to ${fmtDay(date)}${r === 'nocount' ? '' : ` (reschedule #${patch.reschedule_count})`}${c && c.status === 'signed' ? '. The signed contract still shows the old date.' : ''}` });
      }
      syncJob(store, job.id);
    });
    return true;
  };
}
