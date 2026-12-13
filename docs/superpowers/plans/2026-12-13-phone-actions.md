# Phone actions through the server: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reply to Instagram DMs and make, check and send contracts from the phone with every computer closed: the phone queues the request, a worker inside the KBSP Sync container sends it with keys handed over from a computer, and the server also checks for new DMs.

**Architecture:** A new synced table `service_requests` carries requests and their results. The sync server starts a worker in the same process: a headless copy of the app core (its own sql.js `Store`, a node host rooted in `/data/worker/`, a `SyncClient` talking to the server over loopback) that runs the existing `sendInstagramMessage`, `sendForSignature` and `syncInstagramMessages`. Computers hand keys over with the server password; they stand down from DM checks while the worker's check is fresh, and fetch the exact sent contract PDF from the server into the data folder.

**Tech Stack:** Node 22 (`node:http`, `node:sqlite`, `fetch`), sql.js 1.17.0, jspdf 4.2.1, React 19, Tauri 2 Android, Playwright (e2e), Docker.

**Spec:** `docs/superpowers/specs/2026-12-13-phone-actions-design.md` (builds on `2026-12-13-mobile-companion-design.md`)

## Global Constraints

- A reply or contract is never sent a second time automatically. A send the worker can't vouch for becomes `unknown` with "May have been sent: check <Instagram | Documenso | DocuSeal> before trying again."
- Keys never come back out of the server (no endpoint returns them), never reach the phone, never appear in logs or the repo. Handing over or removing keys needs a device token **and** the server password (rate limited like `POST /devices`: 10 tries per minute per IP).
- With the server down or the switches off, the computer works exactly as in 1.7.0. The computer keeps sending its own replies and contracts directly.
- The data folder ends up with the exact PDF bytes the client received.
- Request statuses: `queued` | `sending` | `sent` | `failed` | `unknown`. Kinds: `ig_reply` (payload `{ thread_id, text, retry_of? }`, result `{ messageId }`), `esign_send` (payload `{ contract_id, email, send_email, retry_of? }`, result `{ link, ownerLink }`).
- Worker timing: tick every 30 s and 200 ms after a push brings in a request; DM check every 2 min while Instagram is on and right before each `ig_reply`. Computers skip their DM check while `server.services.instagram.on` and `checkedAt` is under 10 minutes old.
- Phone: while it has a `queued`/`sending` request made in the last 2 minutes, it syncs every 3 s.
- The worker uses the e-sign provider and address handed over with the key, never the synced settings.
- Phone copy (exact): "Sending…", "Waiting for signal", "Sent", "Not sent: <reason>", "Try again", "Reply in Instagram", "Create contract", "Check and send", "Preview", "Send for signature", "Email it to", "I'll text the link myself", "Sent to <email>", "Link ready", "Text the link", "Copy link", "Sign it first". When the service is off on the server: "Turn on Instagram replies in Settings → Sync on the computer to reply from here." / "Turn on E-signing in Settings → Sync on the computer to send from here."
- Computer copy: section "Server services", switches "Instagram replies" and "E-signing", "Running on the server", stale key: "The server has an older key. Turn the switch off and on to update it."
- No version bump or push to main in this plan: the 1.8.0 release happens when Kev asks.
- Commits end with the session's attribution lines; no model names.

## Review Focus

1. **A phone whose clock runs ahead.** Its request's `updated_at` is later than the worker's "sending" patch, so the merge would bring "queued" back and the worker would send again. Expected: sent exactly once; the worker stamps its patches after the request's own `updated_at` and remembers handled ids. Test: Task 4 `phone clock ahead never sends twice`.
2. **The container restarts mid-send.** Expected: `unknown` with the "May have been sent" message, never re-sent. Test: Task 4 `interrupted send becomes unknown`.
3. **A reply queued offline for over a day.** Expected: `failed` with the 24-hour message, after a fresh DM check. Test: Task 4 `window closed while queued`.
4. **The server stops checking DMs while the switch is on.** Expected: computers start checking again after 10 minutes. Test: Task 1 `serverChecksDms goes stale`.
5. **The client signs before any computer fetched the sent copy.** Expected: the computer saves the sent copy first, so the signed copy is named after it. Test: Task 6 `sent copy saved before the signature check`.

---

### Task 1: Requests and server-services state in the core

**Files:**
- Modify: `src/core/schema.js` (table `service_requests: { kind: 'text', payload: 'json', status: 'text', error: 'text', result: 'json', device: 'text', done_at: 'text' }`; column `contracts.sent_copy_on_server: 'int'`)
- Create: `src/core/requests.js`, `src/core/services.js`
- Test: `test/unit/requests.test.js`

**Interfaces:**
- Produces (`requests.js`):
  - `queueRequest(store, kind, payload): row` saves `{ kind, payload, status: 'queued', device: localState(store).deviceId || null }`.
  - `requestView(store, req): { state, label, error }`. `state` is `'waiting'` when `status === 'queued'` and the row is still in `sync_outbox`; labels: waiting "Waiting for signal", queued/sending "Sending…", sent "Sent", failed `Not sent: ${error}`, unknown `error` as written by the worker.
  - `pendingReplies(store, threadId): row[]` — `ig_reply` rows for the thread, not `sent`, and not retried (no other row has `payload.retry_of === row.id`), oldest first.
  - `latestRequest(store, kind, match): row | null` — newest row of `kind` whose payload contains every key/value of `match`.
  - `hasWaitingRequests(store, deviceId, now = Date.now()): boolean` — a row by `deviceId` in `queued`/`sending` created under 2 minutes ago.
- Produces (`services.js`):
  - `SERVER_SERVICES = ['instagram', 'esign']`; `SERVICE_LABELS = { instagram: 'Instagram replies', esign: 'E-signing' }`.
  - `serverServices(store): { instagram?: { on, since, checkedAt, lastError, fingerprint }, esign?: { on, since, provider, baseUrl, lastError, fingerprint } }` from setting `server.services`.
  - `serverRuns(store, name): boolean`.
  - `serverChecksDms(store, now = Date.now()): boolean` — Instagram on and `checkedAt` under 10 minutes old.
  - `fingerprint(secrets: object): Promise<string>` — first 12 hex chars of SHA-256 (`crypto.subtle`) of `JSON.stringify` with sorted keys.

- [ ] **Step 1: Write failing tests:** `queueRequest stamps the device and queues`; `requestView labels each status` (a queued row still in the outbox is "Waiting for signal"; after `markPushed` it is "Sending…"; failed with error "x" is "Not sent: x"); `pendingReplies hides sent and retried`; `latestRequest matches payload`; `hasWaitingRequests only for 2 minutes`; `serverChecksDms goes stale` (checkedAt 9 min ago → true, 11 min ago → false, `on: false` → false); `fingerprint is stable and order-independent`.
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/requests.test.js`. Expected: FAIL (modules missing).
- [ ] **Step 3:** Add the schema columns and implement both modules.
- [ ] **Step 4:** Run the test again, then `npm test`. Expected: PASS, nothing else broken.
- [ ] **Step 5:** Commit: "Phone actions: requests and server services state".

### Task 2: E-signing that can run on the server

**Files:**
- Modify: `src/core/integrations/documenso.js`, `src/core/integrations/docuseal.js`, `src/core/integrations/esign.js`
- Create: `src/core/serverkeys.js`
- Test: `test/unit/integrations.test.js` (add cases)

**Interfaces:**
- Consumes: Task 1 `fingerprint`.
- Produces:
  - Provider objects gain `secretKey` (`'documenso_api_token'`, `'docuseal_api_key'`). Their address is `ctx.pinned?.esign?.baseUrl` when set, else the synced setting as today.
  - `esign.js`: the provider is `ctx.pinned?.esign ? byId(ctx.pinned.esign.provider) : esignProvider(store)`. When `ctx.keepSentCopy` exists, `sendForSignature` calls `await ctx.keepSentCopy(contractId, fileName, bytes)` instead of `writeDoc` and patches `pdf_path: null, sent_copy_on_server: 1`; everything else is unchanged.
  - `serverkeys.js`: `serviceSecrets(ctx, name): Promise<{ secrets, settings }>` — instagram: `{ secrets: { instagram_token }, settings: {} }`; esign: `{ secrets: { [p.secretKey]: key }, settings: { provider: p.id, baseUrl } }`. Throws `IntegrationError('Connect <label> on this computer first.')` when not connected here. `localFingerprint(ctx, name): Promise<string | null>`.

- [ ] **Step 1: Write failing tests:** `pinned address wins over synced settings` (synced `baseUrl` points at a second mock; the request reaches the pinned one); `keepSentCopy receives the exact bytes and nothing is written to the data folder`; `serviceSecrets refuses when not connected`; `serviceSecrets for esign names the provider and address`.
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/integrations.test.js`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "E-signing: pinned address and a sent-copy hook for the server".

### Task 3: The worker's host

**Files:**
- Create: `server/worker-host.js`
- Test: `test/unit/worker-host.test.js`

**Interfaces:**
- Produces: `workerHost(dir): host` — `makeHost` (`src/host/host.js`) with an adapter whose commands are: `fs_read`, `fs_read_text`, `fs_write` (atomic), `fs_stat`, `fs_list`, `fs_mkdir`, `fs_remove`, `fs_rename` (all confined to `dir`; a path escaping it throws), `http_request` (fetch, same semantics as `test/support/commands.js`), `secret_get/set/delete` (`dir/secrets.json`, written atomically with mode `0o600`), `config_get/set` (`dir/config.json`), `notify` (no-op), `app_info`. Any other command throws `Not available on the server: <cmd>`.

- [ ] **Step 1: Write failing tests:** `files stay inside the worker folder` (`../x` throws); `secrets file is private` (mode `0o600` after `secretSet`); `http round trip` (against a local `http.createServer`); `unknown command is refused`.
- [ ] **Step 2:** Run `node --test test/unit/worker-host.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run again. Expected: PASS.
- [ ] **Step 5:** Commit: "KBSP Sync: a host for the server worker".

### Task 4: The worker

**Files:**
- Create: `server/worker.js`
- Test: `test/unit/worker.test.js`

**Interfaces:**
- Consumes: Task 1 (`requests.js`, `services.js`), Task 2 (pinned e-sign, `keepSentCopy`), Task 3 `workerHost`, `Store` (`src/core/store.js`), `SyncClient` (`src/core/sync/client.js`), `sendInstagramMessage` and `syncInstagramMessages` (`igmessages.js`), `sendForSignature` (`esign.js`).
- Produces: `createWorker({ dir, SQL, endpoints = {}, now = Date.now }): Promise<Worker>` with:
  - `credentials(): Promise<{ token, deviceId } | null>`, `setCredentials({ token, deviceId })` (token in the worker's secrets as `sync-token`, `deviceId` in `setLocalState`).
  - `start(syncUrl)`, `stop()`, `wake()` (tick after 200 ms, ticks never overlap), `tick(): Promise<void>`.
  - `setService(name, { secrets, settings })`, `removeService(name)` — keep `dir/services.json` (`{ instagram: { on, since }, esign: { on, since, provider, baseUrl } }`) and the secrets; removing deletes that service's secrets.
  - `sentCopy(contractId): { bytes, fileName } | null` from `dir/files/contracts/<id>.pdf` and `<id>.json`.
  - `ctx` (for tests): `{ host, store, config: { endpoints, sync: { url } }, pinned: { esign }, keepSentCopy }`.
- Tick, in order: sync; on the first tick, every `sending` request becomes `unknown`; process requests; the DM check if due; delete sent copies whose contract no longer has `sent_copy_on_server`; write `server.services` (from `services.json` plus `checkedAt`, `lastError`, `fingerprint`) only when it changed; sync.
- Processing one request (oldest `queued` first, skipping ids in the persisted `handled` list, last 500 kept):
  1. Service off → `failed` with the "Turn on … in Settings → Sync on the computer." copy (Global Constraints, minus "to reply/send from here").
  2. Patch `sending` with `updated_at` = later of now and the request's `updated_at` + 1 ms (`_keepUpdatedAt`); sync; if the row is still in `sync_outbox`, put it back to `queued` and end this tick. Otherwise add the id to `handled`.
  3. Send (`ig_reply`: DM check, then `sendInstagramMessage`; `esign_send`: `sendForSignature(ctx, contract_id, { email, sendEmail: send_email })`), then patch `sent` + `result` + `done_at`, or `failed` + `error: e.message`, stamped the same way.

- [ ] **Step 1: Write failing tests** (a real `createSyncServer` without a worker, the worker wired by hand with `setCredentials`, `startMockApis()` from `test/support/mock-apis.js` for Instagram and Documenso, a paired node "phone" as in `test/unit/sync-client.test.js`): `phone reply is sent once and comes back as sent`; `phone clock ahead never sends twice` (the phone's request stamped 4 minutes ahead; two ticks; the mock got one message); `interrupted send becomes unknown` (status `sending` in the worker db, new worker on the same dir, one tick → `unknown` with "May have been sent: check Instagram before trying again.", mock got nothing); `window closed while queued` (thread's last inbound 25 h ago → `failed` with the 24-hour message); `service off fails at once`; `contract sent with the exact bytes kept on the server` (`sentCopy` bytes equal what the Documenso mock received; contract has `sent_copy_on_server: 1` and `esign_link`); `new DMs arrive with checkedAt written`; `keys handed over are used and removed` (after `removeService('instagram')`, the secret is gone and a reply fails with the turn-on message).
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/worker.test.js`. Expected: FAIL.
- [ ] **Step 3:** Implement `server/worker.js`.
- [ ] **Step 4:** Run again, then `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "KBSP Sync: the worker sends replies and contracts and checks DMs".

### Task 5: Server endpoints and starting the worker

**Files:**
- Modify: `server/app.js`, `server/db.js`, `server/index.js`
- Test: `test/unit/sync-server.test.js` (add cases)

**Interfaces:**
- Consumes: Task 4 `createWorker`.
- Produces:
  - `createSyncServer({ dbPath, adminPassword, now, worker })`: `worker` is `undefined` (none: existing tests unchanged) or `{ dir?, endpoints?, SQL }` (`dir` defaults to `<dirname(dbPath)>/worker`). After `listen` resolves, the worker gets credentials (a new device with `kind = 'worker'`, name "KBSP Sync server", made when it has none or its device was revoked) and starts with the listen URL. `close()` stops it first. The returned object also has `worker` (or `null`), so tests can call `worker.tick()`.
  - `devices` gains `kind TEXT` (added with `ALTER TABLE` when missing). `GET /devices` leaves out `kind = 'worker'`; `DELETE /devices/<worker id>` answers 403.
  - Bodies are parsed for `PUT` and `DELETE` as for `POST`.
  - `PUT /services/<instagram|esign>` `{ password, secrets, settings }` and `DELETE /services/<name>` `{ password }`: device token, then the password (rate limited, 401 "Wrong password"), then `worker.setService` / `removeService`; answer `{ ok: true }`. Unknown name 404; no worker 404 `{ error: 'This server has no services' }`.
  - `GET /files/contracts/<id>`: device token; 200 with the bytes, `content-type: application/pdf`, `x-file-name` (URI-encoded); 404 when none.
  - After `POST /push`, when any accepted record has `table === 'service_requests'`, call `worker.wake()`.
  - `server/index.js` passes `worker: { SQL }` (sql.js loaded as in `test/support/node-host.js` `loadSql`).

- [ ] **Step 1: Write failing tests:** `services need the password` (token only → 401; wrong password → 401; right → 200); `keys never come back` (after `PUT`, no response body from any route contains the secret value; `GET /devices` doesn't list the worker); `worker device can't be removed`; `sent copy download` (200 with the bytes and name; 404 for another id; 401 without token); `a pushed request wakes the worker` (the reply is `sent` within 2 s with no tick timer).
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/sync-server.test.js`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "KBSP Sync: server services, sent copies and the worker device".

### Task 6: The computer: switches, standing down, sent copies

**Files:**
- Modify: `src/core/sync/client.js`, `src/App.jsx`, `src/views/SyncSettings.jsx`
- Create: `src/core/sync/files.js`
- Test: `test/unit/sync-client.test.js` (add cases)

**Interfaces:**
- Consumes: Task 1 (`serverServices`, `serverChecksDms`, `SERVICE_LABELS`), Task 2 (`serviceSecrets`, `localFingerprint`), Task 5 endpoints.
- Produces:
  - `SyncClient.setServerService(name, { password, secrets, settings })`, `removeServerService(name, password)`, `fetchFile(path): Promise<{ bytes, fileName } | null>` (binary GET; 404 → null).
  - `fetchSentCopies(ctx, sync): Promise<number>` in `files.js`: for each contract with `sent_copy_on_server`, fetch `/files/contracts/<id>`, `writeDoc(host, jobFolder(client, job), fileName, bytes)`, patch `{ pdf_path, sent_copy_on_server: 0 }`.
  - `App.jsx`: the `igmessages` step is skipped while `serverChecksDms(store)`. When sync is connected, `fetchSentCopies` runs before `checkAllPending` in `syncIntegrations`.
  - `SyncSettings.jsx`: a "Server services" card, shown when connected: per service its switch, "Running on the server", `lastError`, and the stale-key line when `localFingerprint` differs from the server's `fingerprint`. Switching on or off opens a dialog asking for the server password (not stored), then calls `serviceSecrets` + `setServerService`, or `removeServerService`.

- [ ] **Step 1: Write failing tests:** `handing keys over and taking them back` (via `SyncClient` against a server with a worker); `sent copy saved before the signature check` (the worker sends a contract; the Documenso mock completes it; one desktop `syncIntegrations`-equivalent pass of `fetchSentCopies` then `checkAllPending` leaves `<name>.pdf` with the exact bytes and `<name>_SIGNED.pdf` in the job folder); `fetchSentCopies does nothing without a flag`.
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/sync-client.test.js`. Expected: the new cases FAIL.
- [ ] **Step 3:** Implement the client methods and `files.js`, then the `App.jsx` and `SyncSettings.jsx` changes.
- [ ] **Step 4:** Run `npm test`. Expected: PASS.
- [ ] **Step 5:** Commit: "Settings → Sync: server services; the computer saves contracts sent from the phone".

### Task 7: Phone: replies

**Files:**
- Modify: `src/mobile/Messages.jsx`, `src/mobile/App.jsx`, `src/mobile/mobile.css`

**Interfaces:**
- Consumes: Task 1 (`queueRequest`, `pendingReplies`, `requestView`, `hasWaitingRequests`, `serverRuns`), `replyWindow`, the `snippets` table.
- Produces: in `Thread`, when `serverRuns(store, 'instagram')` and the window is open: a reply box (label "Reply"), saved-reply chips under it that put the snippet's body in the box, **Send** → `queueRequest(store, 'ig_reply', { thread_id, text })`. Pending replies show as `.m-msg.mine.pending` bubbles with `requestView(...).label`; `failed`/`unknown` add **Try again** (queues a new request with `retry_of`). Window closed → today's **Reply in Instagram** button. Service off → today's text plus the turn-on line. `App.jsx`: an effect that calls `sync.syncOnce()` every 3 s while `hasWaitingRequests(store, deviceId)`.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Run `npm run build:ui`. Expected: builds with no errors. (Covered end to end in Task 9.)
- [ ] **Step 3:** Commit: "Phone: reply to DMs through the server".

### Task 8: Phone: create, check and send a contract

**Files:**
- Create: `src/mobile/Contract.jsx`
- Modify: `src/mobile/Job.jsx`, `src/mobile/App.jsx` (route `contract`), `src/mobile/mobile.css`

**Interfaces:**
- Consumes: `createContract`, `allFields`, `renderContractPdf`, `contractFileName` (`contracts.js`), `getBusiness`, Task 1 (`queueRequest`, `latestRequest`, `requestView`, `serverRuns`).
- Produces:
  - `Job.jsx` contract section, when `serverRuns(store, 'esign')`: no active contract → **Create contract** (`createContract(store, job)`, then route `contract`); a draft → **Check and send**; sent → the latest `esign_send` request's label, "Sent to <email>" or "Link ready" with **Text the link** (`sms:<client phone>?body=<link>`) and **Copy link**, **Sign it first** when `result.ownerLink`, **Try again** on failed/unknown. Service off → today's text plus the turn-on line.
  - `Contract.jsx` (`ContractCheck({ id })`): inputs for the template's event fields of type text, date and time (`allFields(data.template)`; others shown read-only), each line item's description and price with the total, the deposit percentage (`data.retainerPct`); edits patch `contracts.data`. **Preview** renders with the signature stamp as `sendForSignature` does, writes `Phone/Contracts/<fileName>` and calls `host.share`. **Send for signature**: "Email it to" (defaults to the client's email, editable) or "I'll text the link myself", then `queueRequest(store, 'esign_send', { contract_id, email, send_email })` and back to the job.

- [ ] **Step 1:** Implement.
- [ ] **Step 2:** Run `npm run build:ui`. Expected: builds with no errors.
- [ ] **Step 3:** Commit: "Phone: create, check and send a contract through the server".

### Task 9: End to end

**Files:**
- Modify: `test/e2e/run.js`

**Interfaces:**
- Consumes: everything above; `startBridge` returns `mocks` (its `endpoints` go to the sync server's worker).

- [ ] **Step 1:** Create the e2e sync server with `worker: { SQL: await loadSql(), endpoints: bridge.mocks.endpoints }`. Add a step `phone actions through the server`, after `phone screens`, on the paired phone page: on the computer, Settings → Sync → switch on Instagram replies and E-signing with the server password ("Running on the server" shows for both); the mock Instagram gets a new inbound DM from a new person and it appears on the phone within one worker tick (call `tick` through a test hook rather than waiting 2 minutes); reply from the phone → bubble shows "Sent" and the mock received it once; create a contract on the phone for a new inquiry (made on the phone with an email), change the price on Check, send by email → "Sent to <email>"; on the computer, one sync leaves the sent PDF in that job's folder with the bytes the Documenso mock received; turning Instagram replies off on the computer removes it from the server (the phone shows the turn-on line). `noOverflow` on the thread, contract check and job screens.
- [ ] **Step 2:** Run `npm run test:e2e`. Expected: "E2E passed" with the new step.
- [ ] **Step 3:** Commit: "E2E: phone actions through the server".

### Task 10: Server image and README

**Files:**
- Modify: `server/Dockerfile`, `server/package.json`, `README.md`

**Interfaces:**
- Produces: `server/package.json` dependencies `"sql.js": "1.17.0"`, `"jspdf": "4.2.1"` (the root's versions). The Dockerfile copies `server/`, `src/core/`, `src/contract/` and installs those dependencies at `/app` (so `src/core` resolves them). README: under the sync section, "Server services": update the container, then turn the switches on in Settings → Sync; what each does; that the server keeps the keys in its data volume; that the computer still sends its own replies and contracts.

- [ ] **Step 1:** Update the Dockerfile and `server/package.json`.
- [ ] **Step 2:** Verify the image's files are enough: copy exactly the Dockerfile's `COPY` set into a temp folder, `npm install --omit=dev` there, and run `node -e "import('./server/worker.js').then(() => console.log('ok'))"`; if Docker is available, also `docker build -f server/Dockerfile .` and `curl /health` on a run with `KBSP_SYNC_PASSWORD` set. Expected: `ok` (and `{"ok":true,...}`).
- [ ] **Step 3:** Write the README section.
- [ ] **Step 4:** Run `npm test` and `npm run test:e2e`. Expected: both pass.
- [ ] **Step 5:** Commit: "KBSP Sync image runs the worker; README: server services".
