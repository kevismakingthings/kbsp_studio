# KBSP Studio for Android, phase 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A sync service on Proxmox, a Settings → Sync tab on the desktop, and an Android app that views and edits the studio data offline and syncs it with the desktops.

**Architecture:** Every device keeps its own sql.js database. Writes are queued in a device-local outbox and exchanged record by record with a small Node service ("KBSP Sync", node:sqlite). The newer `updated_at` wins and the loser goes to history. The Android app is a Tauri 2 Android build of this repo with phone screens in `src/mobile/`, reusing `src/core`.

**Tech Stack:** Node 22 (`node:sqlite`, `node:http`, no framework), sql.js, React 19, Tauri 2 (Android target, `tauri-plugin-barcode-scanner`), `qrcode` (npm), Docker, GitHub Actions (ghcr.io).

**Spec:** `docs/superpowers/specs/2026-12-13-mobile-companion-design.md`

## Global Constraints

- With no sync configured, or the server unreachable, the desktop behaves exactly as 1.5.0. No sync error ever blocks a save.
- Merge unit is one record; newer `updated_at` wins; ties go to the higher device id. Server merge overlays only the fields sent, so fields unknown to an older app are kept. (This replaces the spec's "local side column": the server keeps unknown fields, so the device doesn't need to.)
- Losing versions go to server history, last 20 per record.
- Requests from a device whose clock is more than 5 minutes off the server's are rejected with 409 and `serverTime`. The client then stores the offset and corrects its `updated_at` stamps.
- Not synced: `notifications_sent`, `sync_outbox`, `sync_local`.
- Every device has its own revocable bearer token. Pairing codes are 8 characters, single use and expire after 10 minutes. Pairing attempts are limited to 10 per minute per IP.
- Desktop syncs: push debounced 2 s after a write; pull every 30 s while open and on window focus. The phone does the same, plus on resume.
- Server address default `https://studio.kev-bot.me`; image `ghcr.io/kevismakingthings/kbsp-sync`.
- No personal details or keys in the repo. The Android keystore never gets committed (`*.jks`, `*.keystore` gitignored).
- Commits end with the session's attribution lines; no model names.

## Review Focus

1. **The same job edited on phone (offline) and desktop.** The later edit wins on both, and the other one is in history. Test: Task 4 `concurrent edits converge`.
2. **Delete on one device, edit on another.** Whichever is newer wins: a newer edit brings the record back; a newer delete removes it everywhere. Test: Task 1 `delete vs edit`.
3. **A phone with the wrong clock** (set by hand, wrong time zone). Its writes are not stamped hours in the future. Test: Task 4 `clock offset is corrected`.
4. **Token revoked or server gone.** The client stops retrying every 30 s with errors, shows "Disconnected: <reason>" in Settings → Sync, and the desktop keeps saving locally. Test: Task 4 `revoked token stops sync`.
5. **First upload of a big database** (years of messages). Push and pull are paged (500 records per request), and an interrupted first sync resumes. Test: Task 4 `large first sync is paged and resumes`.

---

### Task 1: Merge rules

**Files:**
- Create: `src/core/sync/merge.js`
- Test: `test/unit/sync-merge.test.js`

**Interfaces:**
- Produces:
  - `SYNC_EXCLUDED = ['notifications_sent', 'sync_outbox', 'sync_local']`.
  - `syncTables(): string[]` is every table in `TABLES` minus the excluded ones.
  - `newer(a, b): boolean` compares `{updated_at, device}`: later `updated_at` first, then the higher device.
  - `mergeRecord(current, incoming): { record, accepted: boolean, loser }`. Records are `{ table, id, updated_at, device, deleted: 0|1, data: object }`. When accepted, `record.data = { ...current.data, ...incoming.data }` (a delete keeps no data).

- [ ] **Step 1: Write failing tests** `newer wins`, `tie goes to higher device`, `unknown fields kept` (current `{a:1,b:2}` + incoming `{a:3}` gives `{a:3,b:2}`), `older incoming rejected and returned as loser`, `delete vs edit` (a newer delete wins, `data` is `{}`; a newer edit after a delete wins, `deleted:0`), `excluded tables`.
- [ ] **Step 2:** Run `node --test test/unit/sync-merge.test.js`. Expected: FAIL (module missing).
- [ ] **Step 3:** Implement `src/core/sync/merge.js`.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: "Sync: merge rules".

### Task 2: Outbox and applying remote changes in the Store

**Files:**
- Modify: `src/core/schema.js` (tables `sync_outbox: { table_name, entity_id, at }` and `sync_local: { value: 'json' }`)
- Modify: `src/core/store.js`
- Create: `src/core/sync/local.js`
- Test: `test/unit/sync-local.test.js`

**Interfaces:**
- Consumes: `syncTables`, `newer` (Task 1).
- Produces:
  - `Store#save` and `Store#remove` add a row to `sync_outbox` (`id = table:id`) for synced tables, unless `opts.fromSync`.
  - `pendingChanges(store, { limit = 500 }) -> record[]` builds records from the outbox (current row, or a delete).
  - `markPushed(store, records)` clears those outbox rows only if the row's `updated_at` hasn't changed since.
  - `applyRemote(store, records) -> { applied, skipped }` saves with `_keepUpdatedAt` and `fromSync`, skipping records older than the local row (local wins until it's pushed).
  - `localState(store)` / `setLocalState(store, patch)` read and write `sync_local` id `state`: `{ deviceId, cursor, clockOffsetMs, status }`.

- [ ] **Step 1: Write failing tests:**
  - `writes queue in the outbox`
  - `notifications_sent is not queued`
  - `applyRemote does not queue and keeps updated_at`
  - `older remote record skipped`
  - `remote delete removes the row`
  - `markPushed keeps a row edited after the push started`
- [ ] **Step 2:** Run `node --test test/unit/sync-local.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep `opts.fromSync` out of `store.save`'s data columns.
- [ ] **Step 4:** Run `npm test`. Expected: all pass (existing tests unchanged).
- [ ] **Step 5:** Commit: "Sync: outbox and remote changes".

### Task 3: The sync service

**Files:**
- Create: `server/package.json` (type module, no dependencies, `"start": "node index.js"`), `server/index.js` (reads env `KBSP_SYNC_DB=/data/sync.db`, `KBSP_SYNC_PASSWORD`, `PORT=8787`), `server/app.js`, `server/db.js`
- Test: `test/unit/sync-server.test.js`

**Interfaces:**
- Consumes: `mergeRecord` (Task 1). The server imports `../src/core/sync/merge.js`, and the Docker build copies `src/core/sync` and `src/core/schema.js`.
- Produces: `createSyncServer({ dbPath, adminPassword, now = Date.now }) -> { listen(port) -> Promise<url>, close() }`. HTTP API (JSON):
  - `GET /health` returns `{ ok: true, serverTime }`.
  - `POST /devices` with `{ password, name }` returns `{ token, deviceId }`, or 401. Used by the first desktop.
  - `POST /pairing-codes` (bearer) returns `{ code, expiresAt }`.
  - `POST /pair` with `{ code, name }` returns `{ token, deviceId }`. A bad or expired code gives 401; more than 10 tries a minute gives 429.
  - `GET /devices` (bearer) returns `[{ deviceId, name, lastSeen }]`. `DELETE /devices/:id` (bearer) revokes.
  - `POST /push` (bearer, header `X-Client-Time`) with `{ records }` returns `{ results: [{ table, id, accepted }] }`. More than 5 minutes off gives 409 `{ serverTime }`.
  - `GET /pull?since=<seq>&limit=500` (bearer) returns `{ records: [{...record, seq}], next: seq, more: bool }`.
  - Unknown token gives 401 `{ error: 'revoked' }`.
- Storage (`db.js`, node:sqlite):
  - `records(tbl, id, updated_at, device, deleted, data JSON, seq, PRIMARY KEY(tbl,id))`
  - `history(tbl, id, record JSON, at)`, trimmed to 20 per record
  - `devices(id, name, token_hash sha256, created_at, last_seen, revoked_at)`
  - `codes(code, expires_at, used_at)`
  - `seq` is a single counter row.

- [ ] **Step 1: Write failing tests** (server on port 0, `fetch`):
  - `first device with password`
  - `wrong password 401`
  - `pairing code works once and expires after 10 minutes` (inject `now`)
  - `pairing is rate limited`
  - `push then pull returns the record with seq`
  - `older push rejected and kept in history`
  - `pull pages by 500`
  - `revoked device gets 401 revoked`
  - `clock 6 minutes off gives 409 with serverTime`
  - `tokens stored hashed` (read the sqlite file, no raw token)
- [ ] **Step 2:** Run `node --test test/unit/sync-server.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement `server/db.js` and `server/app.js`. Bodies are capped at 10 MB.
- [ ] **Step 4:** Run again. Expected: PASS. Add `test/unit/sync-*.test.js` to `npm test` (already matched by the glob).
- [ ] **Step 5:** Commit: "KBSP Sync service".

### Task 4: Sync client

**Files:**
- Create: `src/core/sync/client.js`
- Test: `test/unit/sync-client.test.js` (two node Sessions plus a real server from Task 3)

**Interfaces:**
- Consumes: Task 2 (`pendingChanges`, `markPushed`, `applyRemote`, `localState`), Task 3 API, `host.http`, `host.secretGet/secretSet/secretDelete` (secret name `sync-token`), `host.configGet/configSet` (key `sync: { url, deviceName }`).
- Produces: `class SyncClient extends Emitter` with:
  - `constructor(ctx, { pushDelayMs = 2000, pullEveryMs = 30000 })`
  - `connect({ url, password, deviceName })` for the first desktop, and `pair({ url, code, deviceName })` for other devices
  - `disconnect()`
  - `syncOnce() -> { pushed, pulled }`
  - `start()` (watches `store` 'change' and timers), `stop()`
  - `status` = `{ state: 'off'|'ok'|'syncing'|'offline'|'disconnected', lastSyncAt, error }`, emitting `'status'`
  - `newPairingCode()`, `devices()`, `revoke(deviceId)`
  - static `configured(ctx)`
- Clock: on a 409, `clockOffsetMs = serverTime - Date.now()` is stored and the request retried once. `Store` stamps `updated_at` with `nowIso()` shifted by the offset (`store.clockOffsetMs`).

- [ ] **Step 1: Write failing tests:**
  - `desktop uploads everything on connect`
  - `phone pairs and pulls everything`
  - `concurrent edits converge` (both edit job notes offline; the later one is on both; history has the other)
  - `clock offset is corrected` (phone `Date.now` +2 h: after sync, its new rows have `updated_at` within a minute of the server's)
  - `revoked token stops sync` (status `disconnected`, error "This device was removed", no further requests, local saves still work)
  - `large first sync is paged and resumes` (1,200 rows; stop after the first page; the next `syncOnce` finishes; no duplicates)
  - `server down: status offline, nothing lost, catches up`
- [ ] **Step 2:** Run `node --test test/unit/sync-client.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement. Pull applies via `applyRemote` then advances `cursor`. Push sends `pendingChanges` in pages and then `markPushed`.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: "Sync client".

### Task 5: Desktop Settings → Sync

**Files:**
- Create: `src/views/SyncSettings.jsx`
- Modify: `src/views/Settings.jsx` (tab `['sync', 'Sync']` after Photos), `src/App.jsx` (start/stop one `SyncClient` with the session; sidebar footer shows "Synced 1 min ago" / "Sync offline"), `package.json` (`qrcode` dependency), `test/bridge-server.js` (option `syncServer: true` starts a Task 3 server on port 0 and sets the default URL in the test config), `test/e2e/run.js`
- Test: e2e step `sync and add a phone`

**Interfaces:**
- Consumes: `SyncClient` (Task 4).
- Produces: UI. Not connected: server address (default `https://studio.kev-bot.me`), password, **Connect**. Connected: status, **Sync now**, device list with **Remove**, **Add a phone** (shows the code and a QR code holding `kbsp-sync:<url>#<code>`, with a countdown), **Disconnect**.

- [ ] **Step 1: Write the e2e step:**
  - connect with the password (toast "Connected")
  - **Add a phone** shows an 8-character code and a QR `<canvas>`
  - pair a node `SyncClient` with that code
  - the node client edits a job's notes and syncs; within 35 s the desktop's job page shows the new notes
  - **Remove** the phone, and its next sync is `disconnected`
- [ ] **Step 2:** Run `npm run test:e2e`. Expected: FAIL at the new step.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm run test:e2e` and `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit: "Desktop: Settings → Sync".

### Task 6: Server image, compose file, CI, setup guide

**Files:**
- Create: `server/Dockerfile` (`node:22-slim`, copies `server/`, `src/core/sync/`, `src/core/schema.js`, `src/core/util.js`; `VOLUME /data`; `EXPOSE 8787`; healthcheck `GET /health`), `server/compose.yml` (service `kbsp-sync`, image `ghcr.io/kevismakingthings/kbsp-sync:latest`, `restart: unless-stopped`, env `KBSP_SYNC_PASSWORD`, volume `./kbsp-sync:/data`, port `127.0.0.1:8787:8787`)
- Modify: `.github/workflows/build.yml` (job `server-image` after `test` on a version change: `docker/build-push-action` to ghcr with tags `latest` and the version; `permissions: packages: write`), `README.md` (section "Phone app and sync")

- [ ] **Step 1:** Run `docker build -f server/Dockerfile .` if Docker is available here. Otherwise, check the build context by running `node server/index.js` with `KBSP_SYNC_DB` in a temp folder and `curl /health`. Expected: `{"ok":true,...}`.
- [ ] **Step 2:** Write the README section:
  - run the compose file on Proxmox next to Documenso (pick a long password)
  - add the public hostname `studio.kev-bot.me` → `http://localhost:8787` to the existing tunnel
  - Settings → Sync on each computer
  - installing the phone app and scanning the code
  - what isn't on the phone
  - removing a lost phone
- [ ] **Step 3:** Commit: "Sync server image and setup guide".

### Task 7: Android shell

**Files:**
- Create: `src-tauri/gen/android/` (from `npx tauri android init`, committed), `mobile.html`, `src/mobile/main.jsx`, `src/host/tauri-mobile.js` (host adapter: data folder = app data dir, secrets in a 0600 file under it, `photos` absent)
- Modify: `src-tauri/Cargo.toml` (`tauri-plugin-barcode-scanner` behind `cfg(mobile)`), `src-tauri/src/lib.rs` (`#[cfg_attr(mobile, tauri::mobile_entry_point)]`; desktop-only commands (photos, keychain, Google loopback listener, eject) behind `#[cfg(desktop)]`), `src-tauri/tauri.conf.json` (Android `identifier` `me.kevbot.kbspstudio`, `minSdkVersion` 26), `vite.config.js` (second input `mobile.html`), `.gitignore` (`*.jks`, `*.keystore`)
- Test: `cargo test` and `cargo check` (desktop) still pass. The Android build runs in CI (GitHub's Ubuntu runners have the Android SDK and NDK; this container can't download them).

**Interfaces:**
- Produces: `makeHost(mobileAdapter)` with the same surface as desktop minus `photos`, `pickFolder` and the updater. Also `host.openUrl(url)` (Maps / `tel:` / `sms:` / `mailto:` / Instagram), `host.share({ path, title })` and `host.scanQr() -> string`.

- [ ] **Step 1:** Run `cargo test` and `cargo check --manifest-path src-tauri/Cargo.toml` after the cfg split. Expected: pass, no warnings.
- [ ] **Step 2:** Add a CI job `android` (Ubuntu, `actions/setup-java` 17, `rustup target add aarch64-linux-android`, `npx tauri android build --apk --target aarch64`). Push a branch and check the job builds an unsigned APK. Expected: job success.
- [ ] **Step 3:** Commit: "Android shell".

### Task 8: Phone screens

**Files:**
- Create: `src/mobile/App.jsx` (bottom tabs Today / Messages / Pipeline / Calendar / To-do, header with sync status), `src/mobile/Today.jsx`, `src/mobile/Messages.jsx` (read-only in phase 1: thread list, messages, **Reply in Instagram** opens the app), `src/mobile/Pipeline.jsx` (by stage, search, opens Job), `src/mobile/Job.jsx` (stage select, shoot details, tap-to-call/text/email/Instagram/Maps, contract status, payments with **Record payment**, **Share receipt**), `src/mobile/Client.jsx`, `src/mobile/Calendar.jsx` (agenda list by day), `src/mobile/Todo.jsx`, `src/mobile/NewInquiry.jsx`, `src/mobile/Pair.jsx` (first run: **Scan code** or type address + code), `src/mobile/mobile.css`
- Modify: `test/bridge-server.js` (serve `mobile.html`), `test/e2e/run.js`
- Test: e2e step `phone screens` (Playwright `devices['Pixel 7']`)

**Interfaces:**
- Consumes: `src/core` (automation `setStage`, payments and receipts, `QuickInquiry`'s create logic moved to `src/core/inquiry.js` `createInquiry(store, fields) -> { client, job }` and used by both apps), `SyncClient`, Task 7 host.

- [ ] **Step 1: Write the e2e step** against the bridge with a second data folder:
  - pair with a code from the desktop session
  - Today shows Nathan's shoot with a Maps link
  - change Nathan's stage to Shot
  - record a $120 Zelle payment
  - add a to-do
  - new inquiry "Ana Ruiz"
  - all of it appears on the desktop within 35 s
  - nothing overflows at 412 px wide (no horizontal scroll)
- [ ] **Step 2:** Run `npm run test:e2e`. Expected: FAIL at the new step.
- [ ] **Step 3:** Implement the screens.
- [ ] **Step 4:** Run `npm run test:e2e` and `npm test`. Expected: all pass. Screenshot each tab at Pixel 7 size and look at them.
- [ ] **Step 5:** Commit: "Phone screens".

### Task 9: Signed APK in releases, in-app update

**Files:**
- Modify: `.github/workflows/build.yml` (the `android` job on a version change: decode `ANDROID_KEYSTORE_B64`, sign with `ANDROID_KEYSTORE_PASSWORD`, alias `kbsp`; attach `KBSP.Studio_<version>.apk` and `latest-android.json` `{ version, url, notes }` to the release; skip signing with a warning if the secrets are missing)
- Create: `src/mobile/updates.js` (`checkAndroidUpdate(host, current) -> { version, url, notes } | null`, read from `releases/latest/download/latest-android.json`)
- Modify: `src/mobile/App.jsx` (banner "Version X is ready: **Update**", which opens the APK URL; Android's downloader then offers to install)
- Test: `test/unit/updates.test.js` (`android update check`: newer → offer, same → null, bad JSON → null)

- [ ] **Step 1:** Write the failing unit test, then run `npm test`. Expected: FAIL.
- [ ] **Step 2:** Implement, then run `npm test`. Expected: PASS.
- [ ] **Step 3:** Generate the keystore in the scratchpad (`keytool -genkeypair -alias kbsp -keyalg RSA -keysize 4096 -validity 36500`). Hand Kev the base64 and password privately (file paths in the scratchpad, never in chat or the repo).
- [ ] **Step 4:** Commit: "Android releases and updates".

### Task 10: Release 1.6.0

- [ ] **Step 1:** Bump to 1.6.0 (`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml`), run `npm install` and `cargo test`, then `npm test`, `npm run test:e2e` and `npm run test:rust`. Expected: all pass.
- [ ] **Step 2:** Commit with release notes, then push to main. Watch the run: `test`, `version`, three desktop builds, `server-image` and `android` all succeed, and the release has the APK. (Without the keystore secrets, the APK is skipped with a warning: tell Kev.)
- [ ] **Step 3:** Report to Kev:
  - what he can do on the phone
  - his setup steps (container, tunnel hostname, two secrets, Settings → Sync, install the APK, scan)
  - that the APK hasn't been run on a real phone
