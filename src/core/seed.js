// What a brand-new database starts with: the built-in templates, a starter price list, saved
// replies, and default settings. Runs once per database (and adds any built-in template that a
// newer version of the app introduces).
import { BUILTIN_TEMPLATES, DEFAULT_BUSINESS } from '../contract/templates.js';

export const DEFAULT_PREFS = {
  retainerPct: 40,
  // days from shoot to gallery delivery, per shoot type (used when the contract doesn't say)
  deliveryDays: { proposal: 7, headshot: 7, pet: 7, wedding: 56, engagement: 14, family: 14, graduation: 7, event: 14, other: 14 },
  sneakPeekTypes: ['proposal', 'wedding'],
  unsignedNagDays: 3,
  inquiryNagHours: 24,
  reviewAskAfterDays: 3,
  closeAfterDays: 14,
  socialLogEveryDays: 7,
  reminders: { twoDaysBefore: true, nightBefore: true, nightHour: 20, morningOf: true, morningHour: 7 },
  // posting permission default per type ("hold" = wait until the client says it's announced)
  postingDefault: { proposal: 'hold', wedding: 'yes', engagement: 'yes', family: 'yes', graduation: 'yes', headshot: 'yes', pet: 'yes', event: 'yes', other: 'yes' },
  homeLocation: { name: 'Irvine, CA', lat: 33.6846, lng: -117.8265 },
};

export const STARTER_PACKAGES = [
  { name: 'Proposal', type: 'proposal', description: 'Discreet capture of the proposal + couple portraits afterward', amount_text: 'Up to 1 hr', price: 300 },
  { name: 'Headshot', type: 'headshot', description: 'Outdoor headshots / portraits (up to 2 outfits)', amount_text: '25-30 min', price: 100 },
  { name: 'Pet', type: 'pet', description: 'Pet photography session (1 pet)', amount_text: '1 hr - 70 min', price: 200 },
  // New types: no price yet. Set yours in Settings > Packages.
  { name: 'Wedding (6 hrs)', type: 'wedding', description: 'Wedding day coverage: getting ready, ceremony, family formals, couple portraits, reception', amount_text: 'Up to 6 hrs', price: null },
  { name: 'Engagement / Couples', type: 'engagement', description: 'Engagement / couples session (up to 2 outfits, 1 location)', amount_text: 'Up to 1 hr', price: null },
  { name: 'Family', type: 'family', description: 'Family session (up to 6 people, 1 location)', amount_text: 'Up to 1 hr', price: null },
  { name: 'Graduation', type: 'graduation', description: 'Graduation portraits (cap & gown + 1 outfit, campus location)', amount_text: 'Up to 1 hr', price: null },
  { name: 'Event (2 hrs)', type: 'event', description: 'Event coverage: candids, key moments, and group photos', amount_text: 'Up to 2 hrs', price: null },
];

export const STARTER_SNIPPETS = [
  {
    title: 'Thanks for reaching out',
    body: "Hi {first_name}! Thanks so much for reaching out about a {type} shoot. What date and area are you thinking? Once I know that I'll send over pricing and availability.",
  },
  {
    title: 'Pricing',
    body: 'Hi {first_name}! My {type} session is {package_price} and includes {package_amount}. A {retainer_pct} retainer reserves the date, and the rest is due on the day of the shoot.',
  },
  {
    title: 'Date is open',
    body: "Good news, {date} is open! I'll send the contract over. Once it's signed and the retainer is in, the date is yours.",
  },
  {
    title: 'Contract sent',
    body: "Hi {first_name}! Here's your contract for {date}. Take a look, sign, and send the {retainer} retainer through Zelle or Venmo to lock in the date. Let me know if you have any questions!",
  },
  {
    title: 'What to wear',
    body: 'A few tips for {date}: solid colors and simple patterns photograph best, avoid big logos, and bring a second outfit if you like. Comfortable shoes for walking help too!',
  },
  {
    title: 'Confirm (2 days before)',
    body: "Hi {first_name}! Just confirming we're on for {date} at {time} at {location}. Sunset is at {sunset}. See you there!",
  },
  {
    title: 'Balance reminder',
    body: 'Hi {first_name}! Friendly reminder that the {balance} balance is due {balance_due}. Zelle or Venmo works great. Thank you!',
  },
  {
    title: 'Gallery delivered',
    body: 'Hi {first_name}! Your photos are ready: {gallery_url} 🎉 It was so fun working with you. If you have a minute, a Google review would mean a lot: {review_link}',
  },
];

export function seedDatabase(store) {
  store.batch(() => {
    // templates: add any built-in the database doesn't have yet
    const have = new Set(store.list('templates').map((t) => t.id));
    BUILTIN_TEMPLATES.forEach((t, i) => {
      if (!have.has(t.id)) store.save('templates', { id: t.id, name: t.name, body: t, builtin: 1, sort: i }, { silent: true });
    });

    if (!store.getSetting('seeded')) {
      STARTER_PACKAGES.forEach((p, i) => store.save('packages', { ...p, active: 1, sort: i }, { silent: true }));
      STARTER_SNIPPETS.forEach((s, i) => store.save('snippets', { ...s, sort: i }, { silent: true }));
      store.setSetting('seeded', new Date().toISOString(), { silent: true });
    }
    if (!store.getSetting('business')) store.setSetting('business', { ...DEFAULT_BUSINESS, signatureImage: null }, { silent: true });
    const prefs = store.getSetting('prefs') || {};
    const merged = { ...DEFAULT_PREFS, ...prefs };
    for (const k of ['deliveryDays', 'reminders', 'postingDefault']) merged[k] = { ...DEFAULT_PREFS[k], ...(prefs[k] || {}) };
    if (JSON.stringify(merged) !== JSON.stringify(prefs)) store.setSetting('prefs', merged, { silent: true });
  });
}

export const getBusiness = (store) => ({ ...DEFAULT_BUSINESS, ...(store.getSetting('business') || {}) });
export const getPrefs = (store) => {
  const p = store.getSetting('prefs') || {};
  return { ...DEFAULT_PREFS, ...p, deliveryDays: { ...DEFAULT_PREFS.deliveryDays, ...(p.deliveryDays || {}) }, reminders: { ...DEFAULT_PREFS.reminders, ...(p.reminders || {}) }, postingDefault: { ...DEFAULT_PREFS.postingDefault, ...(p.postingDefault || {}) } };
};
