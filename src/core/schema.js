// Database tables. Every table also has: id TEXT PRIMARY KEY, created_at, updated_at.
// Column types: text | int | real | json. New columns are added automatically on open
// (never removed), so an older copy of the app can still open a newer database.

export const SCHEMA_VERSION = 1;

export const TABLES = {
  clients: {
    name: 'text', partner_name: 'text', email: 'text', phone: 'text', instagram: 'text', address: 'text',
    source: 'text', source_detail: 'text', referred_by: 'text', tags: 'json', notes: 'text', archived_at: 'text',
    photos_dir: 'text',
  },
  jobs: {
    client_id: 'text', type: 'text', title: 'text', stage: 'text', lost_reason: 'text',
    inquiry_date: 'text', shoot_date: 'text', start_time: 'text', coverage_minutes: 'int',
    location_name: 'text', lat: 'real', lng: 'real', location_notes: 'text',
    package_id: 'text', quoted_total: 'real', delivery_days: 'int', delivery_due: 'text', delivered_at: 'text',
    gallery_url: 'text', posting_permission: 'text', review_requested_at: 'text', reviewed_at: 'text',
    shot_list: 'text', gear_list: 'text', second_shooter: 'text', notes: 'text', tentative: 'int',
    reschedule_count: 'int', delivery_due_manual: 'int',
    photos_dir: 'text', imported_at: 'text', raw_count: 'int', edit_count: 'int',
    photo_folder: 'text', photo_folder_keep: 'text', deliver_count: 'int',
    tracker_code: 'text', tracker_step: 'text', tracker_links: 'json', tracker_notes: 'json', // the client's page on kev-bot.me
  },
  contracts: {
    job_id: 'text', template_id: 'text', data: 'json', status: 'text', pdf_path: 'text', signed_pdf_path: 'text',
    sent_at: 'text', signed_at: 'text', esign_provider: 'text', esign_id: 'text', esign_status: 'text',
    esign_link: 'text', esign_checked_at: 'text', sent_copy_on_server: 'int',
  },
  // Phone actions: a request made on one device and carried out by the sync server's worker.
  service_requests: { kind: 'text', payload: 'json', status: 'text', error: 'text', result: 'json', device: 'text', done_at: 'text' },
  templates: { name: 'text', body: 'json', builtin: 'int', sort: 'int' },
  packages: {
    name: 'text', type: 'text', description: 'text', amount_text: 'text', price: 'real', active: 'int', sort: 'int',
  },
  payments: {
    job_id: 'text', kind: 'text', amount: 'real', method: 'text', due_on: 'text', received_at: 'text',
    note: 'text', receipt_path: 'text',
  },
  tasks: { job_id: 'text', title: 'text', due_on: 'text', done_at: 'text', auto_key: 'text', notes: 'text' },
  activities: { client_id: 'text', job_id: 'text', kind: 'text', body: 'text', at: 'text' },
  calendar_items: {
    job_id: 'text', kind: 'text', title: 'text', starts_at: 'text', ends_at: 'text', all_day: 'int',
    location: 'text', notes: 'text', source: 'text', auto_key: 'text',
  },
  snippets: { title: 'text', body: 'text', sort: 'int' },
  social_snapshots: {
    platform: 'text', date: 'text', followers: 'int', following: 'int', posts: 'int', new_followers: 'int',
    reach: 'int', views: 'int', profile_views: 'int', website_clicks: 'int', rating: 'real', review_count: 'int',
    source: 'text',
  },
  social_posts: {
    platform: 'text', external_id: 'text', status: 'text', posted_at: 'text', planned_for: 'text', kind: 'text',
    caption: 'text', permalink: 'text', thumbnail_url: 'text', job_id: 'text', likes: 'int', comments: 'int',
    saves: 'int', shares: 'int', reach: 'int', views: 'int', interactions: 'int', metrics_updated_at: 'text',
    source: 'text',
  },
  reviews: {
    platform: 'text', external_id: 'text', author: 'text', rating: 'real', text: 'text', published_at: 'text',
    client_id: 'text', job_id: 'text', source: 'text', link: 'text',
  },
  ig_threads: {
    external_id: 'text', igsid: 'text', username: 'text', client_id: 'text', last_at: 'text', last_text: 'text',
    last_from_me: 'int', last_inbound_at: 'text', read_at: 'text', synced_at: 'text', hidden_at: 'text',
  },
  ig_messages: { thread_id: 'text', external_id: 'text', from_me: 'int', text: 'text', attachments: 'json', sent_at: 'text', claimed: 'int' },
  photo_imports: {
    job_id: 'text', at: 'text', source: 'text', files: 'int', copied: 'int', skipped: 'int', errors: 'int', bytes: 'real', dest: 'text',
  },
  gcal_links: { entity: 'text', google_event_id: 'text', etag: 'text', local_hash: 'text', synced_at: 'text' },
  tombstones: { table_name: 'text', entity_id: 'text', at: 'text' },
  notifications_sent: { at: 'text' },
  sync_outbox: { table_name: 'text', entity_id: 'text', at: 'text' }, // this device's changes not yet sent to the sync server
  sync_local: { value: 'json' }, // this device's sync state (never synced)
  settings: { value: 'json' },
};

export const INDEXES = [
  'CREATE INDEX IF NOT EXISTS ix_jobs_client ON jobs(client_id)',
  'CREATE INDEX IF NOT EXISTS ix_jobs_stage ON jobs(stage)',
  'CREATE INDEX IF NOT EXISTS ix_jobs_shoot ON jobs(shoot_date)',
  'CREATE INDEX IF NOT EXISTS ix_contracts_job ON contracts(job_id)',
  'CREATE INDEX IF NOT EXISTS ix_payments_job ON payments(job_id)',
  'CREATE INDEX IF NOT EXISTS ix_tasks_job ON tasks(job_id)',
  'CREATE INDEX IF NOT EXISTS ix_activities_client ON activities(client_id)',
  'CREATE INDEX IF NOT EXISTS ix_cal_job ON calendar_items(job_id)',
  'CREATE INDEX IF NOT EXISTS ix_cal_start ON calendar_items(starts_at)',
  'CREATE INDEX IF NOT EXISTS ix_snap_platform ON social_snapshots(platform, date)',
  'CREATE INDEX IF NOT EXISTS ix_posts_platform ON social_posts(platform, posted_at)',
  'CREATE UNIQUE INDEX IF NOT EXISTS ux_gcal_entity ON gcal_links(entity)',
  'CREATE INDEX IF NOT EXISTS ix_igmsg_thread ON ig_messages(thread_id, sent_at)',
  'CREATE INDEX IF NOT EXISTS ix_igmsg_ext ON ig_messages(external_id)',
  'CREATE INDEX IF NOT EXISTS ix_igthread_ext ON ig_threads(external_id)',
  'CREATE INDEX IF NOT EXISTS ix_photo_imports_job ON photo_imports(job_id)',
];

export const STAGES = [
  { id: 'inquiry', label: 'Inquiry' },
  { id: 'quoted', label: 'Quoted' },
  { id: 'contract_sent', label: 'Contract sent' },
  { id: 'booked', label: 'Booked' },
  { id: 'shot', label: 'Shot' },
  { id: 'editing', label: 'Editing' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'review_asked', label: 'Review asked' },
  { id: 'closed', label: 'Closed' },
  { id: 'lost', label: 'Lost' },
];
export const STAGE_INDEX = Object.fromEntries(STAGES.map((s, i) => [s.id, i]));
export const stageLabel = (id) => (STAGES.find((s) => s.id === id) || { label: id || '' }).label;

export const SHOOT_TYPES = [
  { id: 'proposal', label: 'Proposal', color: '#c2577a' },
  { id: 'wedding', label: 'Wedding', color: '#9b6bc4' },
  { id: 'engagement', label: 'Engagement / Couples', color: '#d77a9c' },
  { id: 'family', label: 'Family', color: '#4f9b6e' },
  { id: 'graduation', label: 'Graduation', color: '#3f7fc1' },
  { id: 'headshot', label: 'Headshot', color: '#6f7a86' },
  { id: 'pet', label: 'Pet', color: '#c98a2e' },
  { id: 'event', label: 'Event', color: '#2e9aa0' },
  { id: 'other', label: 'Other', color: '#8a8f96' },
];
export const typeLabel = (id) => (SHOOT_TYPES.find((t) => t.id === id) || { label: id || 'Shoot' }).label;
export const typeColor = (id) => (SHOOT_TYPES.find((t) => t.id === id) || SHOOT_TYPES[SHOOT_TYPES.length - 1]).color;

export const SOURCES = ['Instagram', 'Referral', 'Google', 'Thumbtack', 'Website', 'Friend / family', 'Repeat client', 'TikTok', 'Other'];
export const LOST_REASONS = ['Price', 'Date taken', 'No reply', 'Went with someone else', 'Other'];
export const PAYMENT_KINDS = [
  { id: 'retainer', label: 'Retainer' },
  { id: 'balance', label: 'Balance' },
  { id: 'extra', label: 'Extra' },
  { id: 'tip', label: 'Tip' },
  { id: 'refund', label: 'Refund' },
];
export const CAL_KINDS = [
  { id: 'shoot', label: 'Shoot' },
  { id: 'consult', label: 'Consult call' },
  { id: 'editing', label: 'Editing block' },
  { id: 'gallery_due', label: 'Gallery due' },
  { id: 'post', label: 'Planned post' },
  { id: 'blocked', label: 'Personal / blocked' },
];
