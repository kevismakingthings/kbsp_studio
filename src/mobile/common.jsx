// Pieces shared by the phone screens.
import React from 'react';
import { Phone, MessageSquare, Mail, Send, MapPin } from 'lucide-react';
import { useApp } from '../context.js';
import { cx } from '../components/ui.jsx';

// Google Maps search for a shoot's place: the name when there is one (what you'd type), else the pin.
export function mapsUrl(job) {
  const q = job.location_name ? job.location_name : job.lat != null && job.lng != null ? `${job.lat},${job.lng}` : null;
  return q ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}` : null;
}

export const digits = (phone) => String(phone || '').replace(/[^\d+]/g, '');
export const igHandle = (client) => String((client && client.instagram) || '').replace(/^@/, '').trim();

// Call / Text / Email / Instagram for a client, as big buttons.
export function ContactButtons({ client }) {
  const { host } = useApp();
  if (!client) return null;
  const ig = igHandle(client);
  const items = [
    client.phone && ['Call', Phone, `tel:${digits(client.phone)}`],
    client.phone && ['Text', MessageSquare, `sms:${digits(client.phone)}`],
    client.email && ['Email', Mail, `mailto:${client.email}`],
    ig && ['Instagram', Send, `https://ig.me/m/${encodeURIComponent(ig)}`],
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <div className="m-actions">
      {items.map(([label, Icon, url]) => (
        <button key={label} type="button" className="m-action" onClick={() => host.openUrl(url)}><Icon size={18} aria-hidden /><span>{label}</span></button>
      ))}
    </div>
  );
}

export function DirectionsButton({ job, className }) {
  const { host } = useApp();
  const url = mapsUrl(job);
  if (!url) return null;
  return <button type="button" className={cx('btn btn-small', className)} onClick={(e) => { e.stopPropagation(); host.openUrl(url); }}><MapPin size={14} aria-hidden /> Directions</button>;
}

export function Section({ title, action, children, className }) {
  return (
    <section className={cx('m-section', className)}>
      {(title || action) && <div className="m-section-head"><h2>{title}</h2>{action}</div>}
      {children}
    </section>
  );
}
