# Client tracker receipts and signed contract: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A client's tracker page links to their deposit receipt, final-payment receipt and signed contract once each exists.

**Architecture:**
- The tracker service (a Cloudflare Worker in the kev-bot.me repo) stores files in an R2 bucket under `<code>/<name>`.
- The app uploads each file before saving the tracker JSON, which carries `docs` links.
- The page shows a done step's doc link.

**Tech Stack:**
- kev-bot.me: Cloudflare Workers (D1 + R2), plain JS page, Python build script.
- kbsp_studio: plain-JS core, node:test, Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-14-tracker-documents-design.md`

**Repos and branches:**
- Tasks 1–2 are in `/home/user/kev-bot.me`, on branch `claude/beautiful-clarke-j25fjw`. Create it from `main`. Push with `git -C /home/user/kev-bot.me -c push.negotiate=true push -u origin claude/beautiful-clarke-j25fjw`.
- Tasks 3–4 are in `/home/user/kbsp_studio`, on branch `claude/beautiful-clarke-j25fjw`.
- Nothing goes to either `main` without Kev's OK.

## Global Constraints

- **File names:** `deposit_receipt`, `final_receipt`, `signed_contract`.
- **Storage:** R2 binding `FILES`, bucket `kbsp-tracker-files`, object key `<code>/<name>`.
- **Accepted types:**
  - The types are `application/pdf`, `image/jpeg`, `image/png` and `image/heic`.
  - Files are at most 20 MB (20 * 1024 * 1024 bytes).
  - Anything else gets a 415 (type) or 413 (size).
- **Serving headers:** GET serves the file inline with `X-Robots-Tag: noindex`, `Cache-Control: private, max-age=300` and `Content-Disposition: inline; filename="<friendly name>"`.
- **The `docs` field:** tracker JSON field `docs: { contract?, deposit?, final_payment? }`, checked like `links`.
- **Doc addresses:**
  - The form is `<trackerApi>/track/<code>/files/<name>?v=<first 8 hex of SHA-256 of the bytes>`.
  - Mapping: contract → `signed_contract`, deposit → `deposit_receipt`, final_payment → `final_receipt`.
- **Page copy (exact):** contract "view signed contract"; deposit "view receipt"; final payment "view receipt".
- **Old-service error (exact):** "Update the tracker service (see the README) to show receipts and signed contracts."
- **Order in a sync:**
  1. Upload new or changed files.
  2. Save the JSON.
  3. Delete unwanted files.
- **Never:** a page links to a file that isn't uploaded, or a file is stored under another page's code.
- **Commits:** every commit ends with the session's attribution lines, and model names appear nowhere else.

## Review Focus

1. **The old tracker service is still deployed:** the file PUT gets 404 or 405. Pages must still update (without `docs`), and `lastError` shows the old-service message. Test: Task 3 `tracker: an old service still updates pages`.
2. **A receipt remade with new bytes:** the file is re-uploaded and the `?v=` changes. Test: Task 3 `tracker: remade receipt is uploaded again`.
3. **A receipt file that isn't on this computer:** it was made on another computer, or deleted. That file is skipped, it isn't deleted from the service, and nothing throws. Test: Task 3 `tracker: a file not on this computer is left alone`.
4. **The contract is voided after signing, or a payment is deleted:** the doc link goes and the file is deleted after the JSON save. Test: Task 3 `tracker: files go when no longer wanted`.
5. **A page is taken down:** its files are deleted on the service. Test: Task 1 `DELETE a tracker deletes its files`.

---

### Task 1: Tracker service: files and docs

**Files:**
- Modify: `cloudflare/tracker-api/worker.js`, `cloudflare/tracker-api/wrangler.toml` (add `[[r2_buckets]] binding = "FILES"`, `bucket_name = "kbsp-tracker-files"`)
- Create: `cloudflare/tracker-api/worker.test.js`. Plain `node --test`, with small in-memory fakes:
  - D1: `prepare(sql).bind(...).first()/run()/all()`, just enough for the routes.
  - R2: `put(key, body, { httpMetadata })`, `get(key)` returning `{ body, httpMetadata, size }` or null, `delete(key | keys[])` and `list({ prefix })` returning `{ objects: [{ key }] }`.

**Interfaces:**
- Produces:
  - `PUT /track/<code>/files/<name>` (key required): stores `<code>/<name>` with the request's content type and an optional `X-File-Name` header as the friendly name (in custom metadata). Answers `{ code, name, size }`.
  - `GET /track/<code>/files/<name>` (public): serves the file with the headers from Global Constraints, or 404.
  - `DELETE /track/<code>/files/<name>` (key required): answers `{ deleted: bool }`.
  - `DELETE /track/<code>`: also deletes every object under `<code>/`.
  - `clean()` keeps `docs`, validated like `links`.
  - A name outside the three gets 404. A bad code gets 404, as today.
  - CORS allows `X-File-Name`.

- [ ] **Step 1:** Write failing tests in `worker.test.js`:
  - `files: put, get and delete with the key`: GET body bytes equal the PUT bytes. Content type and the three headers are as specified.
  - `files: a write without the key is refused` (401).
  - `files: unknown name, bad type and too large are refused` (404, 415, 413).
  - `clean keeps docs like links` (a non-web address is a 400).
  - `DELETE a tracker deletes its files`: R2 has no keys under that code afterwards, and another code's file stays.
- [ ] **Step 2:** Run `node --test cloudflare/tracker-api/worker.test.js`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement in `worker.js`. Update the header comment to list the new routes.
- [ ] **Step 4:** Run the tests again. Expected: PASS.
- [ ] **Step 5:** Commit "Tracker API: receipts and signed contracts as files". Push.

### Task 2: The page shows the docs

**Files:**
- Modify: `tools/build.py` (`TRACK_STEPS` gains a 6th field, `doc`; the config's step objects gain `"doc"`; `TRACK_EXAMPLE` gains `"docs": {"contract": "https://example.com/signed.pdf", "deposit": "https://example.com/receipt.pdf"}` with its step past deposit), `assets/tracker.js`, `track/index.html` (rebuilt), `CUSTOMIZING.md` (tracker section: receipts and the signed contract, the R2 bucket, and the one-time setup: create bucket, binding, `npx wrangler deploy`).

**Interfaces:**
- Consumes: the tracker JSON `docs` from Task 1.
- Produces:
  - On a `done` step with `docs[key]` (passing `safeUrl`), `render()` shows `<a class="track-link" href=… target="_blank" rel="noopener noreferrer">` with the step's `doc` label. This replaces the plain "view" link for that step.
  - `now` and `next` steps are unchanged.

- [ ] **Step 1:** Implement the changes. Rebuild with `python3 tools/build.py`. Expected: it ends without errors and `git diff --stat` shows `track/index.html` changed.
- [ ] **Step 2:** Check in a browser, with a static server on the repo (`python3 -m http.server`) and Playwright on `/track/index.html?c=example`:
  - Contract and deposit show "view signed contract" and "view receipt", with the example's addresses.
  - The current step still shows its action button.
  - The console has no errors.
- [ ] **Step 3:** Commit "Tracker page: receipts and the signed contract". Push.

### Task 3: The app uploads the files

**Files:**
- Modify: `src/core/integrations/tracker.js`, `test/support/mock-apis.js` (file routes on the tracker mock), `test/unit/tracker.test.js`, `README.md` (client tracker section: the receipts and signed contract appear on the page; the tracker service needs updating once).

**Interfaces:**
- Consumes:
  - `host.read(rel): Promise<Uint8Array>` (throws when missing), and `host.stat`.
  - Payments `{ kind: 'retainer' | 'balance', received_at, receipt_path }`.
  - `activeContract(store, jobId)` with `status === 'signed'` and `signed_pdf_path`.
- Produces:
  - `trackerFiles(store, job): { deposit_receipt?, final_receipt?, signed_contract? }`, mapping each name to the data-folder rel path.
    - For each payment kind, it takes the latest received payment of that kind that has a `receipt_path`.
  - `trackerFor(store, job, docs = {})` adds `docs` only when the given addresses are non-empty. `docs` maps step key to address.
  - `syncTracker(ctx)` follows the order in Global Constraints. Its integration state gains `files: { [code]: { [name]: hash } }`, which holds full hex SHA-256 values.
    - Upload sends the content type from the extension (.pdf/.jpg/.jpeg/.png/.heic) and `X-File-Name` set to the file's base name.
    - It returns `{ saved, removed, uploaded, deleted }`.
- Mock tracker state gains `files: Map<'<code>/<name>', { bytes, type, name }>`. The `/__test/tracker-files` control hook (test/bridge-server.js) returns, for each key, `{ type, name, size, sha256 }`.

- [ ] **Step 1:** Write failing tests in `test/unit/tracker.test.js`, using the existing setup and mock.
  - `tracker: receipts and the signed contract reach the page`:
    - Received retainer and balance with receipts, plus a signed contract with a signed copy. All three are uploaded with the exact bytes.
    - The page `docs` hold the three addresses with `?v=`.
  - `tracker: remade receipt is uploaded again`: new bytes give a new upload and a new `?v=`. An unchanged file isn't sent again (count PUT calls).
  - `tracker: a file not on this computer is left alone`:
    - `receipt_path` points at a missing file. Nothing throws, and no doc for it.
    - An already-uploaded file whose local copy went missing isn't deleted.
  - `tracker: files go when no longer wanted`: voiding the contract and deleting the balance payment delete those files after the JSON save (check the mock's call order).
  - `tracker: an old service still updates pages`:
    - The mock answers 404 to file PUTs. The page is still saved, without `docs`.
    - `trackerStatus(ctx).lastError` equals the exact old-service message.
- [ ] **Step 2:** Run `TZ=America/Los_Angeles node --test test/unit/tracker.test.js`. Expected: the new tests FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `npm test`. Expected: all pass.
- [ ] **Step 5:** Commit "Client tracker: receipts and the signed contract on the page".

### Task 4: End to end

**Files:**
- Modify: `test/e2e/run.js` (step `client tracker`), `test/bridge-server.js` (the `tracker-files` control hook, if Task 3 didn't add it).

**Interfaces:**
- Consumes: Task 3's `/__test/tracker-files`. The receipt made in the step `retainer payment and receipt`.

- [ ] **Step 1:** Extend the step `client tracker`. After the key is saved:
  - `pages[code].docs.deposit` matches `/\/track\/<code>\/files\/deposit_receipt\?v=[0-9a-f]{8}$/`.
  - The mock's `deposit_receipt` sha256 equals the SHA-256 of the receipt file in the job's data folder, read the way the step reads other data-folder files.
- [ ] **Step 2:** Run `npm run test:e2e`. Expected: "E2E passed".
- [ ] **Step 3:** Commit "E2E: the deposit receipt reaches the tracker page".
