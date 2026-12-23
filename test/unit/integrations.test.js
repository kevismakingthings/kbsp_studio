import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../src/core/session.js';
import { nodeHost, loadSql, tmpDir } from '../support/node-host.js';
import { startMockApis } from '../support/mock-apis.js';
import { saveGoogleClient, connectGoogle, syncGoogle, freeBusy, googleStatus } from '../../src/core/integrations/google.js';
import { connectInstagram, syncInstagram, instagramStatus, chooseInstagramAccount, tokenKind } from '../../src/core/integrations/instagram.js';
import { saveReviewsConfig, syncReviews, findPlace, reviewLink } from '../../src/core/integrations/places.js';
import { sendForSignature, checkSignature, checkAllPending, setEsignProvider, esignProvider, esignStatus } from '../../src/core/integrations/esign.js';
import { docuseal } from '../../src/core/integrations/docuseal.js';
import { documenso, documensoSite } from '../../src/core/integrations/documenso.js';
import { KBContract } from '../../src/contract/contract-layout.js';
import { forecast, geocode } from '../../src/core/integrations/weather.js';
import { sunSummary } from '../../src/core/sun.js';
import { syncJob, needsYou } from '../../src/core/automation.js';
import { syncInstagramMessages, notifyNewMessages, sendInstagramMessage, unreadCount, isUnread, markRead, replyWindow, linkClient, messagesStatus, isoTime } from '../../src/core/integrations/igmessages.js';
import { createContract } from '../../src/core/contracts.js';
import { addDays, today } from '../../src/core/util.js';
import { serviceSecrets, localFingerprint, serverKeyStale } from '../../src/core/serverkeys.js';
import { fingerprint } from '../../src/core/services.js';

let mock;
test.before(async () => { mock = await startMockApis(); });
test.after(async () => { await mock.close(); });

async function setup() {
  const SQL = await loadSql();
  const host = nodeHost({ followUrls: /\/google\/auth/ });
  await host.configSet({ endpoints: mock.endpoints });
  const session = new Session(host, SQL);
  await session.start();
  const dir = tmpDir();
  await session.setup({ dataDir: dir });
  const ctx = { host, store: session.store, config: session.config };
  const client = session.store.save('clients', { name: 'Nathan', email: 'nathan@example.com' });
  const pkg = session.store.list('packages').find((p) => p.type === 'proposal');
  const job = session.store.save('jobs', { client_id: client.id, type: 'proposal', stage: 'booked', shoot_date: addDays(today(), 5), start_time: '16:30', coverage_minutes: 60, location_name: 'Bolsa Chica', package_id: pkg.id });
  syncJob(session.store, job.id);
  return { ctx, session, host, dir, client, job };
}

test('Google: sign in with PKCE, create the calendar, two-way sync', async () => {
  const { ctx, job } = await setup();
  await saveGoogleClient(ctx, { clientId: 'cid.apps.googleusercontent.com', clientSecret: 'shh' });
  const st = await connectGoogle(ctx, { timeoutMs: 5000 });
  assert.equal(st.connected, true);
  assert.ok(st.calendarId);
  const opened = ctx.host.commands.opened.find((o) => o.kind === 'url');
  assert.match(opened.target, /code_challenge_method=S256/);
  assert.match(decodeURIComponent(opened.target), /calendar\.app\.created/);

  const s1 = await syncGoogle(ctx);
  assert.equal(s1.pushed, 3); // shoot, gallery due, sneak peeks
  const g = mock.state.google;
  const shootEv = [...g.events.values()].find((e) => e.extendedProperties.private.kbspKind === 'shoot');
  assert.equal(shootEv.summary, 'Nathan · Proposal');
  assert.equal(shootEv.start.dateTime, `${job.shoot_date}T16:30:00`);

  // nothing changed: nothing pushed
  assert.equal((await syncGoogle(ctx)).pushed, 0);

  // moved on the phone: one hour later, next day
  const newDate = addDays(job.shoot_date, 1);
  const offsetStart = new Date(`${newDate}T17:30:00`).toISOString();
  const offsetEnd = new Date(`${newDate}T18:30:00`).toISOString();
  g.editEvent(shootEv.id, { start: { dateTime: offsetStart }, end: { dateTime: offsetEnd } });
  const s3 = await syncGoogle(ctx);
  assert.equal(s3.updatedLocal, 1);
  const moved = ctx.store.get('jobs', job.id);
  assert.equal(moved.shoot_date, newDate);
  assert.equal(moved.start_time, '17:30');
  // gallery due follows the new date and is pushed
  assert.ok(s3.pushed >= 1);

  // made on the phone in the KBSP calendar -> appears in the app
  g.addEvent(st.calendarId, { summary: 'Consult call with Maya', start: { dateTime: new Date(`${newDate}T10:00:00`).toISOString() }, end: { dateTime: new Date(`${newDate}T10:30:00`).toISOString() } });
  const s4 = await syncGoogle(ctx);
  assert.equal(s4.created, 1);
  assert.ok(ctx.store.list('calendar_items').find((i) => i.kind === 'consult' && i.source === 'google'));

  // deleted in the app -> deleted in Google
  const blocked = ctx.store.save('calendar_items', { kind: 'blocked', title: 'Dentist', starts_at: newDate, ends_at: newDate, all_day: 1, source: 'manual' });
  await syncGoogle(ctx);
  const ev = [...g.events.values()].find((e) => e.summary === 'Dentist');
  assert.equal(ev.status, 'confirmed');
  ctx.store.remove('calendar_items', blocked.id);
  const s5 = await syncGoogle(ctx);
  assert.equal(s5.deletedRemote, 1);
  assert.equal(ev.status, 'cancelled');

  // access token expired -> refreshed transparently
  g.access.clear();
  const tokens = JSON.parse(await ctx.host.secretGet('google_tokens'));
  tokens.expires_at = 0;
  await ctx.host.secretSet('google_tokens', tokens);
  await syncGoogle(ctx);

  const busy = await freeBusy(ctx, newDate);
  assert.equal(busy.length, 1);
  assert.equal((await googleStatus(ctx)).connected, true);
});

test('Instagram (older Instagram-login apps): connect with a token, daily snapshot and posts, skipping refused metrics', async () => {
  const { ctx } = await setup();
  await assert.rejects(() => connectInstagram(ctx, 'IGwrong'), /access token expired/);
  const st = await connectInstagram(ctx, 'IGTOKEN');
  assert.equal(st.username, 'kev_bots_shots');
  const r = await syncInstagram(ctx);
  assert.equal(r.followers, 2431);
  assert.ok(r.skipped.includes('follows_and_unfollows'));
  const snap = ctx.store.list('social_snapshots', { where: { platform: 'instagram' } })[0];
  assert.equal(snap.followers, 2431);
  assert.equal(snap.reach, 1200);
  assert.equal(snap.profile_views, 85);
  const posts = ctx.store.list('social_posts', { order: 'posted_at desc' });
  assert.deepEqual(posts.map((p) => p.kind), ['reel', 'carousel']);
  assert.equal(posts[0].saves, 41);
  assert.equal(posts[1].views, null, 'views refused for the carousel');
  assert.equal(posts[1].reach, 900, 'other metrics still saved');
  mock.state.ig.followers = 2440;
  await syncInstagram(ctx);
  assert.equal(ctx.store.list('social_snapshots', { where: { platform: 'instagram' } }).length, 1, 'one snapshot per day');
});

test('Instagram (Unified login, new apps): system-user token, account ID, graph.facebook.com', async () => {
  const { ctx } = await setup();
  const fb = mock.state.fb;
  assert.equal(tokenKind('EAATESTSUAT'), 'unified');
  assert.equal(tokenKind(' IGAAxyz'), 'instagram');
  await assert.rejects(() => connectInstagram(ctx, 'EAAwrong'), /stopped working.*Unified login/);
  // a token with no Instagram account shared
  const saved = fb.accounts;
  fb.accounts = [];
  await assert.rejects(() => connectInstagram(ctx, fb.token), /no Instagram account was shared/);
  fb.accounts = saved;

  fb.calls.length = 0;
  const st = await connectInstagram(ctx, ` ${fb.token}\n`);
  assert.deepEqual([st.connected, st.kind, st.username, st.accountId, st.expiresAt, st.insightsError], [true, 'unified', 'kev_bots_shots', '17841400000000001', null, null]);
  assert.equal(fb.calls[0], '/me/assigned_instagram_accounts');
  const r = await syncInstagram(ctx);
  assert.equal(r.followers, mock.state.ig.followers);
  assert.ok(!fb.calls.some((c) => /^\/me\/(media|insights)/.test(c)), 'uses the account ID, not /me');
  assert.ok(!fb.calls.includes('/refresh_access_token'));
  const snap = ctx.store.list('social_snapshots', { where: { platform: 'instagram' } })[0];
  assert.deepEqual([snap.reach, snap.views, snap.new_followers, snap.profile_views], [1500, 6100, 12, null]);
  assert.ok(!r.skipped.includes('profile_views') && !r.skipped.includes('reach'), 'asks only for metrics this setup has');
  const posts = ctx.store.list('social_posts', { order: 'posted_at desc' });
  assert.deepEqual(posts.map((p) => [p.kind, p.saves]), [['reel', 41], ['carousel', 6]]);

  // two accounts shared with one token: pick the other
  fb.accounts = [...saved, { id: '17841400000000002', username: 'kevbot_weddings' }];
  await connectInstagram(ctx, fb.token);
  const st2 = await chooseInstagramAccount(ctx, '17841400000000002');
  assert.deepEqual([st2.accountId, st2.username, st2.accounts.length], ['17841400000000002', 'kevbot_weddings', 2]);
  fb.accounts = saved;

  // configuration without instagram_manage_insights: connects, and says what to fix
  fb.insights = false;
  const st3 = await connectInstagram(ctx, fb.token);
  assert.match(st3.insightsError, /instagram_manage_insights/);
  const r3 = await syncInstagram(ctx);
  assert.equal(r3.followers, mock.state.ig.followers, 'followers still come through');
  fb.insights = true;

  // revoked (app removed from the business portfolio): a clear message, marked for reconnecting
  fb.revoked = true;
  await assert.rejects(() => syncInstagram(ctx), (e) => e.reconnect && /stopped working/.test(e.message));
  assert.match((await instagramStatus(ctx)).lastError, /stopped working/);
  fb.revoked = false;
});

test('Instagram DMs: inbox, unread, reply in the 24-hour window, linked to the client', async () => {
  const { ctx, host } = await setup();
  const { store } = ctx;
  const dm = mock.state.dm;
  dm.convs.length = 0; dm.sent.length = 0; dm.messaging = true; dm.expand = true;
  const hour = 3600000;
  assert.equal(isoTime('2026-12-12T19:11:07+0000'), '2026-12-12T19:11:07.000Z');

  // history from before the app was connected: imported, but not flagged unread
  const old = dm.incoming('maya.r', 'Hi! Do you do proposals at Laguna?', { at: Date.now() - 50 * hour });
  dm.add(old, { fromMe: true, text: 'Yes! When are you thinking?', at: Date.now() - 49 * hour });
  dm.incoming('nate.k', 'Loved the photos 😍', { at: Date.now() - 2 * hour, image: `${mock.base}/img/x.png` });
  const client = store.save('clients', { name: 'Nate K', instagram: '@Nate.K' });

  await connectInstagram(ctx, mock.state.fb.token);
  const r1 = await syncInstagramMessages(ctx);
  assert.deepEqual([r1.threads, r1.newMessages, r1.notified], [2, 2, 0]);
  assert.equal(unreadCount(store), 0, 'the first sync marks history read');
  const threads = store.list('ig_threads', { order: 'last_at desc' });
  assert.deepEqual(threads.map((t) => [t.username, t.last_from_me]), [['nate.k', 0], ['maya.r', 1]]);
  const nate = threads[0], maya = threads[1];
  assert.equal(nate.client_id, client.id, 'matched to the client by their @handle');
  assert.equal(nate.igsid, old.user.id.replace(/1$/, '2'));
  const pic = store.list('ig_messages', { where: { thread_id: nate.id } })[0];
  assert.equal(pic.attachments[0].type, 'image');
  assert.equal(nate.last_text, 'Loved the photos 😍');
  assert.equal(store.list('ig_messages', { where: { thread_id: maya.id } }).length, 2);
  assert.equal(replyWindow(store.get('ig_threads', maya.id)).open, false, "Maya's last message is 50h old");
  assert.ok(replyWindow(nate).open);

  // nothing new: conversations not fetched again
  mock.state.fb.calls.length = 0;
  const r2 = await syncInstagramMessages(ctx);
  assert.equal(r2.newMessages, 0);
  assert.ok(!mock.state.fb.calls.some((c) => c.startsWith('/conv_')), 'unchanged conversations are skipped');

  // a new DM: unread, a desktop notification, on Today with the reply window
  dm.incoming('maya.r', 'We picked Jan 18!', { at: Date.now() + 1500 }); // (Meta's times have whole seconds)
  const notes = host.commands.notifications.length;
  const r3 = await syncInstagramMessages(ctx);
  assert.deepEqual([r3.newMessages, r3.notified], [1, 1]);
  assert.deepEqual(host.commands.notifications.slice(notes).map((n) => n.title), ['Instagram: @maya.r']);
  assert.equal(unreadCount(store), 1);
  const item = needsYou(store).find((i) => i.threadId === maya.id);
  assert.ok(needsYou(store).some((i) => i.threadId === nate.id), 'read but unanswered, window still open: listed too');
  assert.match(item.text, /@maya\.r messaged you on Instagram · reply within 2[34]h/);
  markRead(store, maya.id);
  assert.equal(isUnread(store.get('ig_threads', maya.id)), false);

  // reply: sent to their Instagram-scoped ID, saved, not doubled by the next sync, logged on the client
  linkClient(store, maya.id, client.id);
  await sendInstagramMessage(ctx, maya.id, 'Jan 18 works! Sunset is 5:12.');
  assert.deepEqual(dm.sent.at(-1), { to: old.user.id, text: 'Jan 18 works! Sunset is 5:12.' });
  await syncInstagramMessages(ctx);
  const mayaMsgs = store.list('ig_messages', { where: { thread_id: maya.id } });
  assert.equal(mayaMsgs.filter((m) => m.text === 'Jan 18 works! Sunset is 5:12.').length, 1);
  assert.equal(store.get('ig_threads', maya.id).last_from_me, 1);
  assert.ok(!needsYou(store).some((i) => i.threadId === maya.id), 'answered: off the Today list');
  assert.ok(store.list('activities', { where: { client_id: client.id } }).some((a) => a.kind === 'dm' && /Jan 18 works/.test(a.body)));
  await assert.rejects(() => sendInstagramMessage(ctx, maya.id, 'x'.repeat(1001)), /up to 1000 bytes/);

  // outside the window: refused before calling Instagram; and if Instagram refuses, a clear message
  const oldThread = store.list('ig_threads', { where: { username: 'nate.k' } })[0];
  store.patch('ig_threads', oldThread.id, { last_inbound_at: new Date(Date.now() - 30 * hour).toISOString() });
  await assert.rejects(() => sendInstagramMessage(ctx, oldThread.id, 'hello'), (e) => e.window && /24 hours/.test(e.message));
  store.patch('ig_threads', oldThread.id, { last_inbound_at: new Date().toISOString() }); // app thinks it's open, Instagram disagrees
  dm.convs.find((c) => c.user.username === 'nate.k').messages.forEach((m) => { m.at -= 30 * hour; });
  await assert.rejects(() => sendInstagramMessage(ctx, oldThread.id, 'hello'), /within 24 hours/);

  // field expansion not honoured: each new message is fetched on its own
  dm.expand = false;
  dm.incoming('sam.photo', 'Are you free Saturday?');
  const r4 = await syncInstagramMessages(ctx);
  assert.equal(r4.newMessages, 1);
  assert.equal(store.list('ig_threads', { where: { username: 'sam.photo' } })[0].last_text, 'Are you free Saturday?');
  dm.expand = true;

  // no instagram_manage_messages: explains what to turn on
  dm.messaging = false;
  await assert.rejects(() => syncInstagramMessages(ctx), /instagram_manage_messages.*Allow access to messages/);
  assert.match((await messagesStatus(ctx)).lastError, /Connected tools/);
  dm.messaging = true;
});

test('Google reviews: rating, reviews, matched to the client, review link', async () => {
  const { ctx, job } = await setup();
  ctx.store.patch('jobs', job.id, { delivered_at: new Date().toISOString() });
  await saveReviewsConfig(ctx, { apiKey: 'PLACESKEY', placeId: '' });
  const found = await findPlace(ctx, 'kev_bot shots');
  assert.equal(found[0].id, 'ChIJkbsp', 'finds a business with no public address');
  assert.match(found[0].address, /No public address/);
  const byId = await findPlace(ctx, ' ChIJkbsp ');
  assert.equal(byId[0].id, 'ChIJkbsp', 'a pasted Place ID is looked up directly');
  assert.equal(byId[0].name, "kev_bot's shots! photography");
  assert.deepEqual(await findPlace(ctx, 'ChIJnotreal'), [], 'an unknown Place ID finds nothing');
  await saveReviewsConfig(ctx, { placeId: 'ChIJkbsp' });
  const r = await syncReviews(ctx);
  assert.deepEqual(r, { rating: 5, count: 23, added: 1 });
  const rv = ctx.store.list('reviews')[0];
  assert.equal(rv.author, 'Nathan');
  assert.ok(rv.client_id);
  assert.ok(ctx.store.get('jobs', job.id).reviewed_at);
  assert.match(reviewLink(ctx.store), /writereview\?placeid=ChIJkbsp/);
  assert.equal((await syncReviews(ctx)).added, 0);
});

test('DocuSeal: send with fields on the signature lines, then download the signed PDF', async () => {
  const { ctx, job, dir } = await setup();
  ctx.store.patch('jobs', job.id, { stage: 'quoted' });
  const c = createContract(ctx.store, ctx.store.get('jobs', job.id), 'proposal');
  setEsignProvider(ctx.store, 'docuseal');
  await docuseal.saveConfig(ctx, { apiKey: 'DSKEY', baseUrl: mock.docusealBase });
  const sent = await sendForSignature(ctx, c.id, { email: 'nathan@example.com' });
  assert.equal(sent.link, 'https://docuseal.test/s/slug11');
  const body = mock.state.docuseal.lastBody;
  assert.equal(body.documents[0].name, 'KBSP_CONTRACT_NATHAN_PROPOSAL');
  assert.ok(Buffer.from(body.documents[0].file, 'base64').subarray(0, 5).toString() === '%PDF-');
  // no saved signature image yet -> photographer signs in DocuSeal too
  assert.deepEqual(body.submitters.map((s) => s.role), ['Photographer', 'Client']);
  const sig = body.documents[0].fields.find((f) => f.name === 'Client Signature').areas[0];
  assert.ok(sig.x > 0 && sig.x < 1 && sig.y > 0 && sig.y < 1 && sig.page >= 2, JSON.stringify(sig));
  assert.equal(ctx.store.get('contracts', c.id).status, 'sent');
  assert.equal(ctx.store.get('jobs', job.id).stage, 'contract_sent');

  assert.equal(await checkSignature(ctx, c.id), 'sent');
  mock.state.docuseal.complete(1);
  assert.equal(await checkSignature(ctx, c.id), 'completed');
  const after = ctx.store.get('contracts', c.id);
  assert.equal(after.status, 'signed');
  assert.match(after.signed_pdf_path, /_SIGNED\.pdf$/);
  assert.ok(fs.existsSync(path.join(dir, after.signed_pdf_path)));
});

test('DocuSeal with a saved signature: only the client signs', async () => {
  const { ctx, job } = await setup();
  const png = fs.readFileSync(new URL('../support/signature.txt', import.meta.url), 'utf8').trim();
  ctx.store.setSetting('business', { ...ctx.store.getSetting('business'), signatureImage: png });
  const c = createContract(ctx.store, job, 'proposal');
  setEsignProvider(ctx.store, 'docuseal');
  await docuseal.saveConfig(ctx, { apiKey: 'DSKEY', baseUrl: mock.docusealBase });
  await sendForSignature(ctx, c.id, { sendEmail: false });
  const body = mock.state.docuseal.lastBody;
  assert.deepEqual(body.submitters.map((s) => s.role), ['Client']);
  assert.equal(body.send_email, false);
});

const signatureSetup = async () => {
  const r = await setup();
  const png = fs.readFileSync(new URL('../support/signature.txt', import.meta.url), 'utf8').trim();
  r.ctx.store.setSetting('business', { ...r.ctx.store.getSetting('business'), signatureImage: png });
  return r;
};

test('Documenso is the default e-signature service; server addresses are normalized', async () => {
  const { ctx } = await setup();
  assert.equal(esignProvider(ctx.store).id, 'documenso');
  assert.equal((await esignStatus(ctx)).connected, false);
  for (const u of ['https://sign.example.com', 'https://sign.example.com/', 'https://sign.example.com/api/v2', 'https://sign.example.com/api/v1/', ' https://sign.example.com/api ']) {
    assert.equal(documensoSite(u), 'https://sign.example.com', u);
  }
  await assert.rejects(documenso.saveConfig(ctx, { baseUrl: 'sign.example.com' }), /address of your Documenso server/);
  await documenso.saveConfig(ctx, { apiKey: 'api_WRONG', baseUrl: mock.documensoBase + '/api/v2/' });
  assert.equal((await esignStatus(ctx)).baseUrl, mock.documensoBase);
  await assert.rejects(documenso.test(ctx), /token was not accepted/);
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token });
  assert.equal(await documenso.test(ctx), true);
});

test('Documenso: one-off PDF with fields on the signature lines, emailed, then the signed PDF comes back', async () => {
  const { ctx, job, dir } = await signatureSetup();
  ctx.store.patch('jobs', job.id, { stage: 'quoted' });
  const c = createContract(ctx.store, ctx.store.get('jobs', job.id), 'proposal');
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  const sent = await sendForSignature(ctx, c.id, { email: 'nathan@example.com' });
  const dm = mock.state.documenso;
  assert.equal(sent.provider, 'documenso');
  assert.match(sent.id, /^envelope_/);
  assert.match(sent.link, /^https:\/\/sign\.test\/sign\/tok/);
  assert.equal(sent.ownerLink, null);

  const pl = dm.lastPayload;
  assert.equal(pl.type, 'DOCUMENT');
  assert.equal(pl.title, 'KBSP_CONTRACT_NATHAN_PROPOSAL');
  assert.equal(pl.externalId, c.id);
  assert.equal(pl.meta.distributionMethod, 'EMAIL');
  assert.equal(pl.meta.signingOrder, 'PARALLEL');
  assert.equal(pl.meta.dateFormat, 'MM/dd/yyyy');
  assert.equal(dm.lastFile.name, 'KBSP_CONTRACT_NATHAN_PROPOSAL.pdf');
  assert.equal(dm.lastFile.type, 'application/pdf');
  assert.ok(dm.lastFile.bytes.length > 2000, 'the whole PDF arrives through multipart');
  // saved signature -> only the client signs
  assert.equal(pl.recipients.length, 1);
  const r = pl.recipients[0];
  assert.deepEqual([r.name, r.email, r.role, r.signingOrder], ['Nathan', 'nathan@example.com', 'SIGNER', 1]);
  assert.deepEqual(r.fields.map((f) => f.type), ['SIGNATURE', 'DATE', 'TEXT', 'TEXT']);
  const [cnField, pnField] = r.fields.slice(2);
  assert.equal(cnField.page, 1);
  assert.equal(cnField.fieldMeta.label, 'Client Name');
  assert.equal(cnField.fieldMeta.text, 'Nathan');
  assert.equal(cnField.fieldMeta.required, true);
  assert.equal(pnField.page, 1);
  assert.equal(pnField.fieldMeta.label, "Partner's Name");
  assert.equal(pnField.fieldMeta.text, '');
  assert.equal(pnField.fieldMeta.required, true);
  // percent of the page, from the same layout anchors the PDF was drawn with
  const { anchors, pages } = (await import('../../src/core/contracts.js')).renderContractPdf(ctx.store.get('contracts', c.id).data, ctx.store.getSetting('business'), { fillableNames: true });
  const a = anchors.find((x) => x.name === 'client_signature');
  const sig = r.fields[0];
  assert.equal(sig.page, a.page);
  assert.equal(sig.page, pages.length, 'signature is on the last page');
  assert.ok(Math.abs(sig.positionX - (a.x / KBContract.PAGE_W) * 100) < 0.01);
  assert.ok(Math.abs(sig.positionY - (a.y / KBContract.PAGE_H) * 100) < 0.01);
  assert.ok(sig.width > 20 && sig.width < 60 && sig.height > 1 && sig.height < 6, JSON.stringify(sig));
  assert.equal(dm.lastDistribute.envelopeId, sent.id);

  const after1 = ctx.store.get('contracts', c.id);
  assert.equal(after1.status, 'sent');
  assert.equal(after1.esign_provider, 'documenso');
  assert.equal(ctx.store.get('jobs', job.id).stage, 'contract_sent');

  assert.equal(await checkSignature(ctx, c.id), 'sent');
  dm.open(sent.id);
  assert.deepEqual(await checkAllPending(ctx), ['opened']);
  dm.complete(sent.id);
  assert.equal(await checkSignature(ctx, c.id), 'completed');
  const after = ctx.store.get('contracts', c.id);
  assert.equal(after.status, 'signed');
  assert.match(after.signed_pdf_path, /_SIGNED\.pdf$/);
  assert.equal(fs.readFileSync(path.join(dir, after.signed_pdf_path), 'utf8'), '%PDF-1.7 documenso signed copy');
  assert.ok(fs.existsSync(path.join(dir, path.dirname(after.signed_pdf_path), 'Signature audit log.pdf')));
  assert.deepEqual(await checkAllPending(ctx), [], 'signed contracts are not checked again');
});

test('Documenso without a saved signature: you sign first, links only (no email)', async () => {
  const { ctx, job } = await setup();
  ctx.store.setSetting('business', { ...ctx.store.getSetting('business'), email: 'Kevin@KBSP.example' });
  const c = createContract(ctx.store, job, 'proposal');
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  const sent = await sendForSignature(ctx, c.id, { sendEmail: false });
  const pl = mock.state.documenso.lastPayload;
  assert.equal(pl.meta.distributionMethod, 'NONE');
  assert.equal(pl.meta.signingOrder, 'SEQUENTIAL');
  assert.deepEqual(pl.recipients.map((x) => [x.signingOrder, x.email]), [[1, 'kevin@kbsp.example'], [2, 'nathan@example.com']]);
  assert.equal(pl.recipients[0].fields[0].type, 'SIGNATURE');
  assert.ok(pl.recipients[0].fields[0].positionY < pl.recipients[1].fields[0].positionY || pl.recipients[0].fields[0].page !== pl.recipients[1].fields[0].page);
  assert.equal(mock.state.documenso.lastDistribute.meta.distributionMethod, 'NONE');
  assert.ok(sent.ownerLink && sent.link && sent.ownerLink !== sent.link);
  const env = mock.state.documenso.envelopes.get(sent.id);
  assert.equal(sent.link, `https://sign.test/sign/${env.recipients[1].token}`);
});

test('Documenso: a client with no email can still get a link', async () => {
  const { ctx, client, job } = await signatureSetup();
  ctx.store.patch('clients', client.id, { email: '' });
  const c = createContract(ctx.store, job, 'proposal');
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  await assert.rejects(sendForSignature(ctx, c.id, { sendEmail: true }), /Add the client's email/);
  const sent = await sendForSignature(ctx, c.id, { sendEmail: false });
  assert.equal(mock.state.documenso.lastPayload.recipients[0].email, '');
  assert.ok(sent.link);
});

test('weather, place search and sun times', async () => {
  const { ctx } = await setup();
  const places = await geocode(ctx, 'Bolsa Chica');
  assert.equal(places[0].lat, 33.695);
  const f = await forecast(ctx, { lat: places[0].lat, lng: places[0].lng, date: '2026-12-08', time: '16:30' });
  assert.equal(f.tempMax, 68);
  assert.equal(f.rainChance, 10);
  assert.equal(f.atHour.temp, 64);
  const sun = sunSummary('2026-12-08', 33.695, -118.045);
  assert.match(sun.sunsetText, /^4:4\d PM$/);
});

test('pinned address wins over synced settings', async () => {
  const { ctx, job } = await signatureSetup();
  ctx.store.patch('jobs', job.id, { stage: 'quoted' });
  const c = createContract(ctx.store, ctx.store.get('jobs', job.id), 'proposal');
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token, baseUrl: 'http://127.0.0.1:9' });
  await assert.rejects(sendForSignature(ctx, c.id, { email: 'nathan@example.com' }), /can't reach/);
  const pinned = { ...ctx, pinned: { esign: { provider: 'documenso', baseUrl: mock.documensoBase } } };
  const sent = await sendForSignature(pinned, c.id, { email: 'nathan@example.com' });
  assert.equal(sent.provider, 'documenso');
  assert.match(sent.id, /^envelope_/);
});

test('DocuSeal: pinned address wins over synced settings', async () => {
  const { ctx, job } = await signatureSetup();
  ctx.store.patch('jobs', job.id, { stage: 'quoted' });
  const c = createContract(ctx.store, ctx.store.get('jobs', job.id), 'proposal');
  setEsignProvider(ctx.store, 'docuseal');
  await docuseal.saveConfig(ctx, { apiKey: 'DSKEY', baseUrl: 'http://127.0.0.1:9' });
  mock.state.docuseal.lastBody = null;
  await assert.rejects(sendForSignature(ctx, c.id, { email: 'nathan@example.com' }));
  assert.equal(mock.state.docuseal.lastBody, null);
  // the synced settings even name the other service: the pinned one is used
  setEsignProvider(ctx.store, 'documenso');
  const pinned = { ...ctx, pinned: { esign: { provider: 'docuseal', baseUrl: mock.docusealBase } } };
  const sent = await sendForSignature(pinned, c.id, { email: 'nathan@example.com' });
  assert.equal(sent.provider, 'docuseal');
  assert.ok(mock.state.docuseal.lastBody, 'DocuSeal got it at the pinned address');
  assert.equal(ctx.store.get('contracts', c.id).esign_provider, 'docuseal');
});

test('keepSentCopy receives the exact bytes and nothing is written to the data folder', async () => {
  const { ctx, job, dir } = await signatureSetup();
  ctx.store.patch('jobs', job.id, { stage: 'quoted' });
  const c = createContract(ctx.store, ctx.store.get('jobs', job.id), 'proposal');
  await documenso.saveConfig(ctx, { apiKey: mock.state.documenso.token, baseUrl: mock.documensoBase });
  const kept = [];
  const before = fs.readdirSync(dir).length;
  await sendForSignature({ ...ctx, keepSentCopy: async (id, name, bytes) => { kept.push({ id, name, bytes }); return true; } }, c.id, { email: 'nathan@example.com' });
  assert.equal(kept.length, 1);
  assert.equal(kept[0].id, c.id);
  assert.equal(kept[0].name, 'KBSP_CONTRACT_NATHAN_PROPOSAL.pdf');
  assert.deepEqual(Buffer.from(kept[0].bytes), Buffer.from(mock.state.documenso.lastFile.bytes));
  assert.equal(fs.readdirSync(dir).length, before);
  const after = ctx.store.get('contracts', c.id);
  assert.equal(after.pdf_path, null);
  assert.equal(after.sent_copy_on_server, 1);
  assert.equal(after.esign_status, 'sent');
});

test('serviceSecrets refuses when not connected', async () => {
  const { ctx } = await setup();
  await assert.rejects(serviceSecrets(ctx, 'instagram'), /Connect Instagram replies on this computer first\./);
  await assert.rejects(serviceSecrets(ctx, 'esign'), /Connect E-signing on this computer first\./);
  assert.equal(await localFingerprint(ctx, 'instagram'), null);
  assert.equal(await localFingerprint(ctx, 'esign'), null);
});

test('serviceSecrets for esign names the provider and address', async () => {
  const { ctx } = await setup();
  await documenso.saveConfig(ctx, { apiKey: 'api_KEY', baseUrl: mock.documensoBase });
  const s = await serviceSecrets(ctx, 'esign');
  // the time zone goes along (it isn't a secret): the server's dates follow this computer's
  assert.deepEqual(s, { secrets: { documenso_api_token: 'api_KEY' }, settings: { provider: 'documenso', baseUrl: mock.documensoBase, timeZone: 'America/Los_Angeles' } });
  assert.equal(await localFingerprint(ctx, 'esign'), await fingerprint({ documenso_api_token: 'api_KEY' }));
  await ctx.host.secretSet('instagram_token', JSON.stringify({ access_token: 'IGabc', kind: 'instagram' }));
  const ig = await serviceSecrets(ctx, 'instagram');
  assert.deepEqual(ig, { secrets: { instagram_token: JSON.stringify({ access_token: 'IGabc', kind: 'instagram' }) }, settings: { timeZone: 'America/Los_Angeles' } });
});

test('serverKeyStale: only when the server has a different key, and not for IG tokens', async () => {
  const { ctx } = await setup();
  const { store, host } = ctx;
  const publish = async (svc) => store.setSetting('server.services', svc);
  await documenso.saveConfig(ctx, { apiKey: 'api_KEY', baseUrl: mock.documensoBase });
  assert.equal(await serverKeyStale(ctx, 'esign'), false, 'the server publishes nothing');
  await publish({ esign: { on: true, fingerprint: await localFingerprint(ctx, 'esign') } });
  assert.equal(await serverKeyStale(ctx, 'esign'), false);
  await documenso.saveConfig(ctx, { apiKey: 'api_NEW', baseUrl: mock.documensoBase });
  assert.equal(await serverKeyStale(ctx, 'esign'), true);
  await publish({ esign: { on: false } });
  assert.equal(await serverKeyStale(ctx, 'esign'), false, 'no fingerprint published');
  // Instagram: a Facebook-login token handed over, then a different one here
  await host.secretSet('instagram_token', { kind: 'unified', access_token: 'EAAold', ig_id: '1784' });
  await publish({ instagram: { on: true, fingerprint: await localFingerprint(ctx, 'instagram') } });
  assert.equal(await serverKeyStale(ctx, 'instagram'), false);
  await host.secretSet('instagram_token', { kind: 'unified', access_token: 'EAAnew', ig_id: '1784' });
  assert.equal(await serverKeyStale(ctx, 'instagram'), true);
  // IG tokens are refreshed on each side on their own: never called stale
  await host.secretSet('instagram_token', { kind: 'instagram', access_token: 'IGnew' });
  assert.notEqual(await localFingerprint(ctx, 'instagram'), null);
  assert.equal(await serverKeyStale(ctx, 'instagram'), false);
  // not connected here: nothing to compare
  await host.secretDelete('instagram_token');
  assert.equal(await serverKeyStale(ctx, 'instagram'), false);
});

test('notifyNewMessages: messages the server brought in notify once, after a first run that only sets the mark', async () => {
  const { ctx, host } = await setup();
  const { store } = ctx;
  const notes = () => host.commands.notifications.map((n) => `${n.title}|${n.body}`);
  const at = (min) => new Date(Date.parse('2026-12-13T18:00:00Z') + min * 60000).toISOString();
  const th = store.save('ig_threads', { external_id: 'c1', igsid: '1', username: 'maya.r' });
  const other = store.save('ig_threads', { external_id: 'c2', igsid: '2', username: 'sam.photo' });
  store.save('ig_messages', { thread_id: th.id, external_id: 'm1', from_me: 0, text: 'Old news', attachments: [], sent_at: at(0) });
  store.clock = () => Date.parse(at(1));
  // first run: the mark is set, nothing old is shown
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  assert.deepEqual(notes(), []);
  // a new message from them notifies, once
  store.save('ig_messages', { thread_id: th.id, external_id: 'm2', from_me: 0, text: 'Are you free Saturday?', attachments: [], sent_at: at(5) });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 1 });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  assert.deepEqual(notes(), ['Instagram: @maya.r|Are you free Saturday?']);
  // older than the mark (history brought in late) and my own replies: nothing
  store.save('ig_messages', { thread_id: other.id, external_id: 'm3', from_me: 0, text: 'From long ago', attachments: [], sent_at: at(-60) });
  store.save('ig_messages', { thread_id: th.id, external_id: 'm4', from_me: 1, text: 'Yes!', attachments: [], sent_at: at(6) });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  // already read here (the thread was opened): nothing
  store.save('ig_messages', { thread_id: other.id, external_id: 'm5', from_me: 0, text: 'Seen it', attachments: [], sent_at: at(7) });
  store.patch('ig_threads', other.id, { read_at: at(8) });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  // notify: false only moves the mark (the computer checked itself and already notified)
  store.save('ig_messages', { thread_id: th.id, external_id: 'm6', from_me: 0, text: 'Checked here', attachments: [], sent_at: at(9) });
  assert.deepEqual(await notifyNewMessages(ctx, { notify: false }), { notified: 0 });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  assert.deepEqual(notes(), ['Instagram: @maya.r|Are you free Saturday?']);
  // several threads at once: the latest per thread, three at most
  store.patch('ig_threads', other.id, { read_at: null });
  store.save('ig_messages', { thread_id: th.id, external_id: 'm7', from_me: 0, text: 'One', attachments: [], sent_at: at(10) });
  store.save('ig_messages', { thread_id: th.id, external_id: 'm8', from_me: 0, text: 'Two', attachments: [], sent_at: at(11) });
  store.save('ig_messages', { thread_id: other.id, external_id: 'm9', from_me: 0, text: 'Hi there', attachments: [], sent_at: at(12) });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 2 });
  assert.deepEqual(notes().slice(1), ['Instagram: @maya.r|Two', 'Instagram: @sam.photo|Hi there']);
});

test('notifyNewMessages: the first run on a computer with no messages yet shows none of the history that arrives', async () => {
  const { ctx, host } = await setup();
  const { store } = ctx;
  store.clock = () => Date.parse('2026-12-13T18:00:00Z');
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  const th = store.save('ig_threads', { external_id: 'c1', igsid: '1', username: 'maya.r' });
  store.save('ig_messages', { thread_id: th.id, external_id: 'm1', from_me: 0, text: 'Last week', attachments: [], sent_at: '2026-12-06T18:00:00.000Z' });
  assert.deepEqual(await notifyNewMessages(ctx), { notified: 0 });
  assert.equal(host.commands.notifications.length, 0);
});

test('serverKeyStale: e-signing on another service or address than this computer is stale too', async () => {
  const { ctx } = await setup();
  const { store } = ctx;
  await documenso.saveConfig(ctx, { apiKey: 'api_KEY', baseUrl: mock.documensoBase });
  const fp = await localFingerprint(ctx, 'esign');
  const publish = (svc) => store.setSetting('server.services', { esign: { on: true, fingerprint: fp, ...svc } });
  publish({ provider: 'documenso', baseUrl: mock.documensoBase });
  assert.equal(await serverKeyStale(ctx, 'esign'), false);
  publish({ provider: 'documenso', baseUrl: 'https://old-sign.example.com' });
  assert.equal(await serverKeyStale(ctx, 'esign'), true, 'the address changed here');
  publish({ provider: 'docuseal', baseUrl: mock.documensoBase });
  assert.equal(await serverKeyStale(ctx, 'esign'), true, 'another service');
  // the same key and address: not stale
  await documenso.saveConfig(ctx, { baseUrl: 'https://old-sign.example.com/' });
  publish({ provider: 'documenso', baseUrl: 'https://old-sign.example.com' });
  assert.equal(await serverKeyStale(ctx, 'esign'), false);
  // not connected here: nothing to compare
  await documenso.disconnect(ctx);
  publish({ provider: 'documenso', baseUrl: mock.documensoBase });
  assert.equal(await serverKeyStale(ctx, 'esign'), false);
});

test('DocuSeal: a send it took whose answer can\'t be read is flagged as after the send', async () => {
  const { docuseal } = await import('../../src/core/integrations/docuseal.js');
  const ctx = {
    store: { getSetting: () => null, get: () => null },
    host: {
      secretGet: async () => 'key',
      http: async () => ({ status: 200, ok: true, text: '<html>', json: () => null }),
    },
    pinned: { esign: { provider: 'docuseal', baseUrl: 'https://docuseal.test' } },
  };
  const signers = [{ role: 'Client', name: 'Nathan', email: 'n@example.com', sendEmail: true, signature: { page: 0, x: 1, y: 1, w: 1, h: 1 }, date: { page: 0, x: 1, y: 1, w: 1, h: 1 } }];
  await assert.rejects(
    docuseal.create(ctx, { title: 'T', bytes: new Uint8Array([37, 80, 68, 70]), signers, sendEmail: true, contractId: 'c1' }),
    (e) => e.afterSend === true,
  );
});

test('e-signing: a gateway error on the sending call may have been sent, an error before it was not', async () => {
  const { docuseal } = await import('../../src/core/integrations/docuseal.js');
  const signers = [{ role: 'Client', name: 'Nathan', email: 'n@example.com', sendEmail: true, signature: { page: 0, x: 1, y: 1, w: 1, h: 1 }, date: { page: 0, x: 1, y: 1, w: 1, h: 1 } }];
  const args = { title: 'T', fileName: 'c.pdf', bytes: new Uint8Array([37, 80, 68, 70]), signers, sendEmail: true, contractId: 'c1' };
  const ctxFor = (provider, answer) => ({
    store: { getSetting: () => null, get: () => null },
    host: { secretGet: async () => 'key', http: async (req) => answer(req) },
    pinned: { esign: { provider, baseUrl: 'https://sign.test' } },
  });
  const gateway = (status) => ({ status, ok: false, text: '<html>Bad gateway</html>', json: () => null });
  for (const status of [502, 503, 504, 522]) {
    await assert.rejects(docuseal.create(ctxFor('docuseal', () => gateway(status)), args), (e) => e.afterSend === true, `DocuSeal ${status}`);
    const sendFails = (req) => (/distribute/.test(req.url) ? gateway(status) : { status: 200, ok: true, text: '', json: () => ({ id: 'env1' }) });
    await assert.rejects(documenso.create(ctxFor('documenso', sendFails), args), (e) => e.afterSend === true, `Documenso ${status}`);
  }
  // the service said no: not sent
  const refused = () => ({ status: 422, ok: false, text: '{"error":"bad"}', json: () => ({ error: 'bad' }) });
  await assert.rejects(docuseal.create(ctxFor('docuseal', refused), args), (e) => !e.afterSend);
  // a gateway error while making the draft, before the sending call: not sent
  await assert.rejects(documenso.create(ctxFor('documenso', () => gateway(502)), args), (e) => !e.afterSend);
});
