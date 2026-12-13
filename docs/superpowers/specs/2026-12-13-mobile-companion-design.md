# KBSP Studio for Android: design

Date: 2026-12-13. Status: proposed (phase 1 to be built first).

## Why

Kev runs the business from KBSP Studio on a Mac and an Ubuntu computer. Away from the desk (at a shoot, out and about) there is no way to answer inquiries and DMs, check the day's shoot, record a payment or tick off a to-do. The phone app is a companion for those moments. It covers most of what the desktop does, minus photo importing (that needs the card reader and the photo library, which only the computers have).

## What Kev sees

An app on the Android home screen with five tabs:

- **Today:** the next shoot (time, address that opens Maps, golden hour and sunset, weather, shot list), DMs and inquiries waiting on him, payments due, today's to-dos.
- **Messages:** Instagram DMs with saved replies; a notification for each new DM or inquiry; turn a chat into an inquiry.
- **Pipeline / Clients:** jobs by stage; a job page with stage, shoot details, contract status, payments (record Zelle / Venmo / cash, share the receipt PDF), and one-tap call / text / email / Instagram for the client. New inquiry form.
- **Calendar:** shoots, consult calls and the rest, as on the desktop.
- **To-do:** the same list (still synced with Home Assistant).

It works with no signal and catches up when it's back. A change on one device shows up on the others within about a minute.

Stays on the computers: photo import, contract template editing, setting up connections, CSV exports, backups and the data folder.

## Goals

- Same data as the desktop, editable from the phone, offline-first.
- Phone and desktop can be used at the same time without losing changes.
- Notifications on the phone for new DMs, new inquiries and shoot reminders, even when the computers are off.
- Installs from a file; updates itself from GitHub releases like the desktop app.

## Non-goals

- iPhone (Kev has Android).
- Photo import, template editing, CSV, backups, connection setup on the phone.
- Viewing files that live only in the data folder (signed contract copies, attached files) in phase 1. PDFs the app makes itself (contracts, receipts) are generated on the phone.
- A web version, multiple users, or sharing with anyone else.

## Anti-goals (a failure even if it works)

- The desktop app breaking, slowing down, or needing the server to work. With no server, or the server down, the desktop works exactly as in 1.5.0.
- Silently losing an edit. When two devices change the same record, the newer change wins and the older one is kept in the record's history (see Conflicts) so it can be found.
- Personal details (address, phone, payment handles) or any key ending up in the public repository.
- The server being reachable by anyone without a device token.

## Constraints from what exists

- Data today: one sql.js database file (`studio.db`) in a synced folder, opened by one computer at a time (`studio.lock`). Every write goes through `Store.save` / `Store.remove` (`src/core/store.js`). Every row has `id`, `created_at` and `updated_at`, and deletions are recorded in `tombstones`. That makes record-by-record merging possible without changing the file format.
- `notifications_sent` is per-device and is not synced.
- Business logic is plain JS in `src/core` (no UI) and runs in node (the tests do). It can be shared by the desktop, the phone and the server.
- Desktop shell is Tauri 2; Kev chose Tauri. Tauri 2 builds Android apps from the same Rust + web code.
- Proxmox already runs Documenso in Docker, reached through a Cloudflare Tunnel on kev-bot.me.
- Home Assistant has the companion app on Kev's phone (`notify.mobile_app_kevphone`).
- The repo is public; GitHub Actions builds and publishes releases when `package.json`'s version changes. This session cannot add repository secrets; Kev adds them (as with the updater key).

## Approaches considered

1. **Phone shares the database file through the sync folder** (Syncthing on Android). No server. But the phone is used while a desktop is open, the file is written whole, and two writers produce conflict copies; the lock model would make the phone read-only most of the time. Rejected: works against the main reason for the app.
2. **A small sync service on Proxmox; every device keeps its own database and exchanges changed records with it.** Offline-first, simultaneous use is safe, and the server can do always-on work (DM checks and notifications). Costs: one more Docker container and a subdomain. **Chosen** (Kev approved the design, and handed over the how).
3. **The phone is a web page served by the server, with no local database.** Simplest app, but no offline use (a park with no signal), and every screen needs a connection. Rejected.

For the app itself: a Tauri 2 Android build reusing `src/core` and the desktop's components, with phone-sized screens. (Alternatives: React Native or a home-screen web app; both mean rewriting the UI layer or losing offline use and native share / call / maps intents.)

## Design

### Sync service ("KBSP Sync")

- Node service in this repo (`server/`), published as a Docker image to `ghcr.io/kevismakingthings/kbsp-sync` by the existing release workflow. Kev runs it with a `docker compose` file next to Documenso and adds `studio.kev-bot.me` to the existing Cloudflare Tunnel.
- Stores records in its own SQLite file (a volume): one row per (table, id) holding the record as JSON, its `updated_at`, the device that sent it, and a server sequence number. Deletions are records too (tombstones).
- API (HTTPS, JSON, device token in `Authorization: Bearer`):
  - `POST /pair` with the one-time pairing code -> device token.
  - `POST /push` with changed records since the device's last push -> accepted / superseded per record.
  - `GET /pull?since=<seq>` -> records changed since that sequence number, paged.
  - `GET /health`.
- Auth: the compose file sets an admin password. The first desktop connects with it. After that, new devices pair with a short code (and QR code) shown in the desktop app. Every device has its own revocable token (Settings → Sync lists devices). No Cloudflare Access in front: the app can't pass a browser login, so the token is the lock. Rate-limit pairing attempts.

### Merging

- Unit of merge: one record. The newer `updated_at` wins; ties go to the higher device id. A push is merged onto the server's copy field by field: fields the sender doesn't know (an older app version) are kept, not erased.
- The losing version is appended to a `history` table on the server (last 20 per record), so nothing silently disappears. Phase 1 has no UI for it beyond a support command.
- Clock safety: the server rejects (and the app corrects for) device clocks more than 5 minutes off its own, measured on each request.
- Schema versions: the server stores whatever fields arrive. A device ignores fields it doesn't know, and keeps them in a local side column so re-saving the record doesn't drop them.

### Desktop changes

- New **Settings → Sync** tab: server address, admin password (first time), status, paired devices with **Remove**, and **Add a phone** (pairing code + QR code).
- When connected: after each save, push changed records (debounced); pull every 30 seconds while the app is open and on focus. The data folder, lock and backups stay exactly as they are. Records that arrive from the server are written with their own `updated_at`.
- First connection: the desktop uploads everything. A second computer that connects merges by the rules above.
- Not connected: no change from 1.5.0.

### Android app

- Same repo, Tauri 2 Android target, `src/mobile/` for the phone screens, reusing `src/core` and shared components where they fit a phone.
- Local database: sql.js file in the app's private storage, same schema. Changes are queued and pushed when online; pull on open, on resume and every 30 seconds while open.
- First run: scan the QR code from the desktop (or type the address and code), then a full pull.
- Native bits through Tauri plugins: opening Maps / phone / SMS / email / Instagram links, the share sheet for PDFs, QR scanning.
- Updates: on start, read `latest.json` from GitHub releases. If newer, offer **Update**, which downloads the APK and hands it to Android's installer.

### Notifications and service work (phase 2)

- The server runs the background jobs that need to happen while computers are off: checking Instagram DMs, new inquiries and shoot reminders. It notifies the phone through Home Assistant (`notify.mobile_app_kevphone`); tapping a notification opens the app on that chat or job.
- Actions started on the phone that need a service (sending a DM reply, sending a contract for signature, Google Calendar updates, Home Assistant to-do sync) are run by the server with its own sign-ins. When the server has a service connected, desktops stop running that service's background sync, so it never runs twice.

## Phases

1. **Sync service + desktop Sync tab + Android app** for viewing and editing data offline: Today, Pipeline, job and client pages, new inquiry, payments and receipts, calendar, to-dos. Setup guide in the README.
2. **Server-side services:** DM checks and replies, Home Assistant notifications, Documenso sending, Google Calendar and Home Assistant to-do sync from the server.

## What Kev provides

- Run the sync container on Proxmox (one compose file) and pick its admin password.
- Add `studio.kev-bot.me` to the existing Cloudflare Tunnel.
- Add two repository secrets for signing the Android app (`ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`). The keystore is generated in the session and handed over privately; Kev keeps a backup, since updates must be signed with the same key.
- Phase 2: connect Instagram, Google, Home Assistant and Documenso on the server once.

## Left to the builder

Screen layouts within the tabs above; exact page sizes and paging; how history is stored; the Rust / plugin choices for QR, share and the APK installer; tests (unit tests for merging and the API, an end-to-end test of desktop + phone + server with the existing mocks).
