// Built-in contract templates. Proposal, Headshot and Pet are transcribed from the KBSP template
// PDFs; Wedding, Engagement, Family, Graduation and Event follow the same structure and wording.
//
// Clause text format (also used in the in-app template editor):
//   - A blank line starts a new paragraph.
//   - A line starting with "• " (or "- ") is a bullet.
//   - {key} inserts a field or variable. {key|possessive} turns "7 days" into "7 days'"
//     and "1 day" into "1 day's". Built-ins: {retainer_pct}, {balance_pct}, {total},
//     {retainer}, {balance}, {owner_name}, {business_name}.
//
// Event detail field types: text, multiline, date, time, checklist (options: [...]).
const COMMON = {
  retainer: {
    title: 'RETAINER & DATE RESERVATION',
    text: 'A non-refundable retainer is required to secure the date. The date is not reserved until both the signed contract and retainer are received. The retainer is applied to the total contract amount.',
  },
  cancellation: {
    title: 'CANCELLATION POLICY',
    text: 'Cancellation by Client: If the client cancels, the retainer is forfeited. If cancelled within {notice} of the shoot date, 75% of the total contract amount is due. Cancellation must be submitted in writing.\n\nCancellation by Photographer: In the unlikely event the photographer must cancel due to an emergency, every effort will be made to find a qualified replacement. If no replacement is available, all payments (excluding the retainer) will be refunded.',
  },
  rescheduling: {
    title: 'RESCHEDULING',
    text: "One rescheduling is permitted at no additional charge with at least {notice|possessive} notice, subject to photographer availability. Additional rescheduling may incur a fee.",
  },
  deliverablesBase:
    '• Approximately {images} edited digital images delivered via online gallery.\n' +
    '• Delivery timeline: {delivery} from shoot date.\n' +
    '• Images delivered in high-resolution JPEG format, suitable for printing up to 16x20 inches.\n' +
    '• Print release included for personal use. Commercial/advertising use requires separate written agreement.\n' +
    '• RAW/unedited files will not be provided.',
  editing: {
    title: 'EDITING & STYLE',
    text: "All images will be edited in the photographer's artistic style. Specific editing requests (heavy retouching, compositing, etc.) may be accommodated for an additional fee. The photographer's editing decisions are final.",
  },
  copyright: {
    title: 'COPYRIGHT & USAGE',
    text: 'The Photographer retains full copyright of all images. Clients receive a personal use print release. Clients may share images on social media with photographer credit. The Photographer may display images in portfolio, website, social media, and marketing materials unless otherwise agreed in writing.',
  },
  photographerBullets: {
    start: '• Arrive on time per the agreed schedule.\n• Make every reasonable effort to capture the agreed shots and coverage.\n• Use professional-grade backup equipment.',
    end: '• The Photographer is not liable for missed moments due to events outside their control (lighting, venue restrictions, late schedules, etc.).',
  },
  forceMajeure: {
    title: 'FORCE MAJEURE',
    text: 'Neither party is liable for failure to perform due to circumstances beyond their reasonable control, including but not limited to natural disasters, severe weather, illness, or government restrictions. The parties will work in good faith to reschedule.',
  },
  liability: {
    title: 'LIMITATION OF LIABILITY',
    text: "In the unlikely event of equipment failure, digital media corruption, or other unforeseen circumstances that result in loss of images, the photographer's liability is limited to the return of all payments received. The photographer will not be liable for indirect or consequential damages.",
  },
  backup: {
    title: 'MEDIA BACKUP',
    text: 'The photographer will take reasonable precautions to protect images, including using dual-card cameras where available and backing up files immediately after the shoot. All original files will be retained for 30 days post-delivery.',
  },
  entire: {
    title: 'ENTIRE AGREEMENT',
    text: 'This contract constitutes the entire agreement between the parties and supersedes all prior discussions. Any modifications must be in writing and signed by both parties.',
  },
};

const varsFor = (notice, images, delivery) => [
  { key: 'notice', label: 'Cancellation / reschedule notice', default: notice, hint: 'e.g. 7 days, 48 hours' },
  { key: 'images', label: 'Number of edited images', default: images },
  { key: 'delivery', label: 'Delivery timeline', default: delivery },
];

const PROPOSAL = {
  id: 'proposal',
  name: 'Proposal',
  title: 'PROPOSAL PHOTOGRAPHY CONTRACT',
  fileTag: 'PROPOSAL',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name:' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'partner_name', label: "Partner's Name:" }, { key: 'shoot_time', label: 'Proposal Time:', type: 'time' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 1 hour' }],
  ],
  lineItems: [
    { desc: 'Proposal coverage: discreet capture of the proposal + couple portraits afterward', amount: 'Up to 1 hr', price: '300' },
    { desc: 'Planning by text/phone and day-of coordination', amount: '', price: 'Included' },
    { desc: 'Additional time (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('7 days', '25-30', '~1 week'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase + '\n• A small set of sneak-peek images within 48 hours, when possible.' },
    COMMON.editing,
    COMMON.copyright,
    {
      title: "PHOTOGRAPHER'S RESPONSIBILITIES",
      text: COMMON.photographerBullets.start + '\n• Not post or share any images publicly until the client confirms the engagement has been announced.\n' + COMMON.photographerBullets.end,
    },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Agree with the photographer on the exact spot, time, and plan for the proposal.\n' +
        '• Share a recent photo of the partner and a description of both outfits so the photographer can spot you.\n' +
        '• Get the partner to the agreed spot at the agreed time, and keep the photographer updated by text.\n' +
        '• Confirm the partner is comfortable with the photographer using images in portfolio or marketing.',
    },
    {
      title: 'PROPOSAL PLANNING & DISCRETION',
      text:
        "The photographer will keep the proposal confidential and will not contact the client's partner before the proposal. The photographer will arrive 15-20 minutes early to scout the spot and get into position discreetly, and will coordinate with the client by text or phone on the day (including a signal for when the partner is on the way).\n\n" +
        "The photographer cannot guarantee capture of the moment if the proposal happens before the agreed time, away from the agreed spot, or out of the photographer's line of sight. If the couple arrives late, the coverage time still begins at the agreed shoot time. Extra time may be added at a rate agreed in advance, subject to photographer availability.",
    },
    {
      title: 'LOCATION & WEATHER',
      text: 'Outdoor and public locations come with crowds, changing light, wind, and tides that the photographer cannot control. The client is responsible for any parking, entry, or permit fees the location requires. If severe weather makes the shoot unsafe or impractical, the parties will work together to reschedule under the Rescheduling terms.',
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const HEADSHOT = {
  id: 'headshot',
  name: 'Headshot',
  title: 'HEADSHOT PHOTOGRAPHY CONTRACT',
  fileTag: 'HEADSHOT',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name(s):' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'shoot_time', label: 'Shoot Time:', type: 'time' }],
    [
      { key: 'intended_use', label: 'Intended Use:', type: 'checklist', options: ['Professional / LinkedIn', 'Acting / Model', 'Personal'] },
      { key: 'coverage', label: 'Coverage Time:', default: '25-30 min' },
    ],
  ],
  lineItems: [
    { desc: 'Outdoor headshots / portraits (up to 2 outfits)', amount: '25-30 min', price: '100' },
    { desc: 'Additional outfit / time (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('24 hours', '8-10', '~1 week'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    {
      title: 'EDITING & STYLE',
      text: "All images will be edited in the photographer's artistic style. Basic retouching (color, exposure, and light blemish cleanup) is included. Specific editing requests (heavy retouching, compositing, etc.) may be accommodated for an additional fee. The photographer's editing decisions are final.",
    },
    {
      title: 'COPYRIGHT & USAGE',
      text: "The Photographer retains full copyright of all images. Clients receive a personal use print release. Clients may share images on social media with photographer credit. Headshots may be used for the client's own professional self-promotion (LinkedIn, resumes, company bios, personal websites, casting profiles). Use in paid advertising requires a separate written agreement. The Photographer may display images in portfolio, website, social media, and marketing materials unless otherwise agreed in writing.",
    },
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Arrive on time and camera-ready. Late arrivals are taken out of the session time.\n' +
        '• Bring wardrobe for up to 2 looks. Solid colors and well-fitted clothing work best.\n' +
        "• Hair, makeup, and grooming are the client's responsibility unless otherwise agreed.",
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const PET = {
  id: 'pet',
  name: 'Pet',
  title: 'PET PHOTOGRAPHY CONTRACT',
  fileTag: 'PET',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name(s):' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'pet_names', label: 'Pet Name(s) / Breed:', type: 'multiline' }, { key: 'shoot_time', label: 'Shoot Time:', type: 'time' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: '1 hr - 70 min' }],
  ],
  lineItems: [
    { desc: 'Pet photography session (1 pet)', amount: '1 hr - 70 min', price: '200' },
    { desc: 'Additional pet (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('7 days', '20-30', '~1 week'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Agree with the photographer on location and time.\n' +
        "• Bring a leash, a handler if needed, and any treats, toys, or squeakers that get your pet's attention.\n" +
        '• Ensure your pet is healthy, up to date on vaccinations, and follows local leash laws and location rules.\n' +
        '• Tell the photographer in advance about any anxiety, aggression, allergies, or food restrictions.\n' +
        "• The client is responsible for their pet's behavior and for any injury or damage the pet causes.",
    },
    {
      title: 'PET BEHAVIOR & SAFETY',
      text: "Animals are unpredictable. The photographer will be patient and work at your pet's pace, but specific poses, expressions, or shots cannot be guaranteed. The photographer will not give treats without the client's approval. The session may be paused or ended early if the safety of the pet, people, or equipment is at risk; time lost to breaks or behavior does not extend the session unless the photographer agrees.",
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};


// ---------- added in KBSP Studio ----------
const WEDDING = {
  id: 'wedding',
  name: 'Wedding',
  title: 'WEDDING PHOTOGRAPHY CONTRACT',
  fileTag: 'WEDDING',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name:' }, { key: 'shoot_date', label: 'Wedding Date:', type: 'date' }],
    [{ key: 'partner_name', label: "Partner's Name:" }, { key: 'shoot_time', label: 'Coverage Starts:', type: 'time' }],
    [{ key: 'location', label: 'Ceremony Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 6 hours' }],
    [{ key: 'reception_location', label: 'Reception Location:', type: 'multiline' }, { key: 'second_shooter', label: 'Second Shooter:', default: 'Not included' }],
    [{ key: 'getting_ready', label: 'Getting Ready:', type: 'multiline' }, { key: 'guest_count', label: 'Guest Count:' }],
  ],
  lineItems: [
    { desc: 'Wedding day coverage: getting ready, ceremony, family formals, couple portraits, reception', amount: 'Up to 6 hrs', price: '' },
    { desc: 'Timeline planning call and shot list', amount: '', price: 'Included' },
    { desc: 'Second shooter (if applicable)', amount: '', price: '' },
    { desc: 'Additional hours (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('60 days', '400-600', '6-8 weeks'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase + '\n• A sneak-peek set of 15-25 images within 1 week of the wedding.' },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n• Follow the agreed timeline and coordinate with the planner or coordinator on the day.\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Share the final day-of timeline, addresses, and key contacts at least 2 weeks before the wedding.\n' +
        '• Provide a list of family formal groupings and assign a family member to help gather people.\n' +
        '• Make sure the venues allow photography in the areas planned, and tell the photographer about any restrictions.\n' +
        '• Provide a hot meal and a short break for the photographer (and second shooter) when guests eat, for coverage over 5 hours.',
    },
    {
      title: 'TIMELINE & OVERTIME',
      text: 'Coverage begins at the agreed start time even if the day runs late. If the day runs past the agreed coverage, additional time may be added at a rate agreed in advance, subject to photographer availability. Travel between locations counts as coverage time.',
    },
    {
      title: 'GUESTS & VENUE RULES',
      text: "The photographer is not responsible for shots blocked by guests' phones or cameras, officiant or venue restrictions, or low light where flash is not allowed. An unplugged ceremony is recommended.",
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const ENGAGEMENT = {
  id: 'engagement',
  name: 'Engagement / Couples',
  title: 'ENGAGEMENT PHOTOGRAPHY CONTRACT',
  fileTag: 'ENGAGEMENT',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name:' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'partner_name', label: "Partner's Name:" }, { key: 'shoot_time', label: 'Shoot Time:', type: 'time' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 1 hour' }],
  ],
  lineItems: [
    { desc: 'Engagement / couples session (up to 2 outfits, 1 location)', amount: 'Up to 1 hr', price: '' },
    { desc: 'Additional outfit / location (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('7 days', '40-60', '~2 weeks'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Agree with the photographer on location and time. Golden hour (the hour before sunset) is recommended.\n' +
        '• Arrive on time and camera-ready. Late arrivals are taken out of the session time.\n' +
        '• Hair, makeup, wardrobe, and props are the client\'s responsibility unless otherwise agreed.',
    },
    {
      title: 'LOCATION & WEATHER',
      text: 'Outdoor and public locations come with crowds, changing light, wind, and tides that the photographer cannot control. The client is responsible for any parking, entry, or permit fees the location requires. If severe weather makes the shoot unsafe or impractical, the parties will work together to reschedule under the Rescheduling terms.',
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const FAMILY = {
  id: 'family',
  name: 'Family',
  title: 'FAMILY PHOTOGRAPHY CONTRACT',
  fileTag: 'FAMILY',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name(s):' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'family_members', label: 'Family Members:', type: 'multiline' }, { key: 'shoot_time', label: 'Shoot Time:', type: 'time' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 1 hour' }],
  ],
  lineItems: [
    { desc: 'Family session (up to 6 people, 1 location)', amount: 'Up to 1 hr', price: '' },
    { desc: 'Additional people / extended family groupings (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('7 days', '40-60', '~2 weeks'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Agree with the photographer on location and time, and share any must-have groupings in advance.\n' +
        '• Arrive on time with everyone dressed and ready. Late arrivals are taken out of the session time.\n' +
        '• Bring snacks, a favorite toy, or anything that helps little ones stay happy.',
    },
    {
      title: 'CHILDREN & PETS',
      text: "Kids and pets set their own pace. The photographer will be patient and playful, but specific poses, expressions, or everyone looking at the camera at once cannot be guaranteed. Parents and guardians are responsible for the safety and supervision of their children and pets throughout the session.",
    },
    {
      title: 'LOCATION & WEATHER',
      text: 'Outdoor and public locations come with crowds, changing light, wind, and tides that the photographer cannot control. The client is responsible for any parking, entry, or permit fees the location requires. If severe weather makes the shoot unsafe or impractical, the parties will work together to reschedule under the Rescheduling terms.',
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const GRADUATION = {
  id: 'graduation',
  name: 'Graduation',
  title: 'GRADUATION PHOTOGRAPHY CONTRACT',
  fileTag: 'GRADUATION',
  eventRows: [
    [{ key: 'client_name', label: 'Graduate Name:' }, { key: 'shoot_date', label: 'Shoot Date:', type: 'date' }],
    [{ key: 'school', label: 'School / Degree:', type: 'multiline' }, { key: 'shoot_time', label: 'Shoot Time:', type: 'time' }],
    [{ key: 'location', label: 'Location:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 1 hour' }],
  ],
  lineItems: [
    { desc: 'Graduation portraits (cap & gown + 1 outfit, campus location)', amount: 'Up to 1 hr', price: '' },
    { desc: 'Friends / family group add-on (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('48 hours', '30-40', '~1 week'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Bring your cap, gown, stole, cords, and any props (diploma cover, champagne, signs).\n' +
        '• Arrive on time and camera-ready. Late arrivals are taken out of the session time.\n' +
        '• Share any campus spots you want included when booking.',
    },
    {
      title: 'CAMPUS RULES & CROWDS',
      text: 'Campuses can be crowded around graduation season and some buildings, fountains, or areas may be off limits or require permits. The photographer will follow campus rules, and specific spots cannot be guaranteed. Any permit or parking fees are the client\'s responsibility.',
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

const EVENT = {
  id: 'event',
  name: 'Event',
  title: 'EVENT PHOTOGRAPHY CONTRACT',
  fileTag: 'EVENT',
  eventRows: [
    [{ key: 'client_name', label: 'Client Name:' }, { key: 'shoot_date', label: 'Event Date:', type: 'date' }],
    [{ key: 'event_name', label: 'Event:', type: 'multiline' }, { key: 'shoot_time', label: 'Coverage Starts:', type: 'time' }],
    [{ key: 'location', label: 'Venue:', type: 'multiline' }, { key: 'coverage', label: 'Coverage Time:', default: 'Up to 2 hours' }],
    [{ key: 'day_contact', label: 'Day-of Contact:' }, { key: 'guest_count', label: 'Guest Count:' }],
  ],
  lineItems: [
    { desc: 'Event coverage: candids, key moments, and group photos', amount: 'Up to 2 hrs', price: '' },
    { desc: 'Additional hours (if applicable)', amount: '', price: '' },
  ],
  vars: varsFor('14 days', '100-150', '~2 weeks'),
  clauses: [
    COMMON.retainer,
    COMMON.cancellation,
    COMMON.rescheduling,
    { title: 'DELIVERABLES', text: COMMON.deliverablesBase },
    COMMON.editing,
    COMMON.copyright,
    { title: "PHOTOGRAPHER'S RESPONSIBILITIES", text: COMMON.photographerBullets.start + '\n' + COMMON.photographerBullets.end },
    {
      title: 'CLIENT RESPONSIBILITIES',
      text:
        '• Share the event schedule, key people, and must-have shots at least 1 week before the event.\n' +
        '• Name a day-of contact who can answer questions and point out key people.\n' +
        '• Make sure the venue allows photography, and tell the photographer about any restrictions.',
    },
    {
      title: 'TIMELINE & OVERTIME',
      text: 'Coverage begins at the agreed start time even if the event runs late. If the event runs past the agreed coverage, additional time may be added at a rate agreed in advance, subject to photographer availability.',
    },
    COMMON.forceMajeure,
    COMMON.liability,
    COMMON.backup,
    COMMON.entire,
  ],
};

export const BUILTIN_TEMPLATES = [PROPOSAL, HEADSHOT, PET, WEDDING, ENGAGEMENT, FAMILY, GRADUATION, EVENT];

// Starting values for a brand-new data folder. Your real details live in Settings → Business (stored in your data folder),
// so they stay out of the code, which is public on GitHub.
export const DEFAULT_BUSINESS = {
  businessName: 'kev_bot’s shots! photography',
  addressLine: 'Your address • (555) 555-0100',
  email: 'you@example.com',
  website: 'www.kev-bot.me/kbsp',
  ownerName: 'Your Name',
  filePrefix: 'KBSP',
  paymentMethods: [
    'Zelle (your phone number)',
    'Venmo (@your-handle)',
    'Cash',
    'Credit Card (3% processing fee) (link available upon request)',
  ],
  retainerPct: 40,
};
