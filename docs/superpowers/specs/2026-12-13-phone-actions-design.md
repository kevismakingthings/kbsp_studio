# Phone actions through the server (phase 2, part 1): design

Date: 2026-12-13. Status: proposed. Builds on `2026-12-13-mobile-companion-design.md` (phase 1 shipped in 1.6.0).

## Why

The phone app (1.6.0) can show Instagram DMs and a job's contract status, but can't act on them: replies and contracts go out from a computer. Kev is often away from both computers (at a shoot, after a consult in a park) exactly when a client is ready: they DM a question, or they want to book on the spot. Kev chose these two actions as the first part of phase 2, ahead of phone notifications.

Success: with both computers closed, new DMs (including first messages from new people) reach the phone within a few minutes, and Kev can reply to them and make, check and send a contract from the phone, and see that it went out (or why it didn't).

## What Kev sees

**On the computer, once:** Settings → Sync gets a **Server services** section with two switches: **Instagram replies** and **E-signing** (Documenso or DocuSeal, whichever is set up). Turning one on asks for the server password, then copies that service's keys from this computer's keychain to the server. The section then shows "Running on the server" and any error the server reports for it. Turning it off removes the keys from the server.

**New DMs with the computers closed:** while Instagram replies run on the server, the server also checks for new DMs every 2 minutes, so new messages and new conversations show up on the phone within a few minutes (no phone notification yet; that's the next part).

**On the phone, a DM:** the conversation screen gets a reply box with the saved replies (snippets) under it, as on the computer. **Send** shows the message at once as a bubble marked "Sending…", then "Sent", or "Not sent: <reason>" with **Try again**. Instagram's 24-hour rule applies as on the computer: once the window has closed, the box is replaced by **Reply in Instagram** (today's button).

**On the phone, a contract (Kev chose "make it and send it from the phone, with a quick check"):**
1. A job with no active contract shows **Create contract** (template picked by the job type, as on the computer). It is filled in from the job, client and package, exactly like the computer's **Create contract**.
2. A **Check** screen shows the parts that change per client: the template's event fields (date, time, location, coverage and the rest of its event rows), the line items with prices and the total, and the deposit percentage. They can be edited. Clauses, wording and the template itself are not editable on the phone; those stay in the computer's contract editor.
3. **Preview** renders the PDF on the phone (with Kev's signature, as when sending) and opens it.
4. **Send for signature:** "Email it to <client email>" (editable) or "I'll text the link myself". The contract shows "Sending…", then "Sent to <email>" or "Link ready" with **Text the link** (opens Messages with the link) and **Copy link**. A failure shows the reason and **Try again**.

A draft contract made on the computer can be checked and sent the same way from the phone.

**With no signal:** both actions are queued on the phone and go out once it's back online. The bubble / contract shows "Waiting for signal".

**When the service isn't running on the server:** the phone keeps today's behaviour (reply in Instagram; "make and send it from the computer") with one line saying it can be turned on in Settings → Sync on the computer.

## Goals

- The two actions work from the phone with every computer off.
- Kev can always tell whether something was sent.
- The computer keeps everything it has today: the data folder holds a copy of exactly the contract PDF that was sent, and the signed copy, as now.

## Non-goals (this part)

- Phone notifications, the server checking signature status, Google Calendar and Home Assistant to-do sync on the server. These are the next parts of phase 2. Until then the computers keep doing the rest of the background syncing exactly as today (including downloading signed contracts, and Instagram posts and insights).
- Editing contract clauses, wording or templates on the phone.
- Sending photos or attachments in DMs.
- Routing the computer's own replies or contracts through the server: the computer keeps sending directly.

## Anti-goals (a failure even if it works)

- **Sending something twice.** A reply or contract is never sent a second time automatically. If the server can't tell whether a send went through (it stopped mid-send), it reports "May have been sent: check Instagram / Documenso" and leaves it to Kev.
- **Keys leaking.** Keys never come back out of the server (no endpoint returns them), never go to the phone, never into the repository or logs. A paired phone alone cannot hand keys to the server or replace them: the server password is required.
- **The computer depending on the server.** With the server down or the switches off, the computer works exactly as in 1.7.0.
- **Losing what was sent.** The data folder must end up with the exact PDF bytes the client received, not a re-rendering.

## Constraints from what exists

- Sync (`server/app.js`, `src/core/sync/`): every device keeps its own sql.js database and exchanges records with the server; newest `updated_at` wins per record. Tables not known to a device are ignored by it (`applyRemote` skips them); the server stores any table.
- The service code (`src/core/integrations/`: `igmessages.js` `sendInstagramMessage`, `esign.js` `sendForSignature`, `documenso.js`, `docuseal.js`) needs only `ctx = { host, store, config }`; the host functions it uses for these two actions are `http`, `secretGet/Set/Delete/JSON`, and (for the sent copy) `write`/`stat`. It already runs in node in the unit tests (`test/support/node-host.js`).
- Integration settings (Documenso address, the chosen e-sign provider, the Instagram account id/username, the business details including the signature image) are in the synced `settings` table, so the server gets them through sync. Only the keychain secrets need copying: `instagram_token`, and the e-sign provider's API key.
- `sendInstagramMessage` saves the sent message locally; the computer's DM polling later matches it to Meta's copy (`claimed`), so a reply sent by the server is not duplicated when a computer polls.
- `sendForSignature` writes the sent PDF into the data folder; the server has no data folder.
- Contract creation (`createContract` / `contractDataFromJob`) and PDF rendering (`renderContractPdf`, jsPDF + embedded fonts) are plain JS and already run on the phone for receipts.
- The phone pushes 2 s after a change and pulls every 30 s.
- The server image (`server/Dockerfile`) currently copies only the sync code; Kev updates it with `docker compose pull && docker compose up -d`.

## Approaches considered

1. **The phone queues the request in its data; a worker on the server sends it. (Chosen.)** Works with no signal (the request waits on the phone), reuses the computer's sending code unchanged, and the worker is what the later parts of phase 2 (DM checks, notifications) need anyway. Cost: the server image grows to include the app's core code and sql.js; results arrive a few seconds later rather than instantly.
2. **The phone calls a server endpoint and waits.** Instant answer, but no signal means no sending, and each action needs its own endpoint. Rejected.
3. **The phone calls Instagram / Documenso itself.** Quickest to build, but the keys would live on the phone (removing a lost phone from Sync wouldn't cut them off), and it doesn't build toward the notifications. Rejected.

Kev picked 1.

## Design

### Requests

A new synced table, `service_requests`: `kind` (`ig_reply` | `esign_send`), `payload` (json), `status` (`queued` | `sending` | `sent` | `failed` | `unknown`), `error` (text), `result` (json), `device` (who asked), `done_at`.

- `ig_reply` payload: `{ thread_id, text }`. Result: the id of the saved `ig_messages` row.
- `esign_send` payload: `{ contract_id, email | null, send_email }`. The contract is read as it is when the server sends it. Result: `{ link, ownerLink }`.
- No saved signature (builder's call, confirmed with the reviewer): as on the computer, Kev is then the first signer. The phone shows **Sign it first** (opens `ownerLink`) next to "Sent"; Documenso / DocuSeal also emails him.
- Requests are records like any other, so an older app version simply ignores them.
- The phone shows the request's state next to the bubble / contract. **Try again** on a `failed` or `unknown` request makes a new request (the old one stays as history).

### The server worker

- Runs inside the sync container, in the same process, as one more sync device ("KBSP Sync server", not shown in the device list and not removable there). It keeps its own sql.js database under `/data/worker/` and syncs with the server like any device (it can go through the same code paths as the phone; loopback HTTP or a direct in-process call is the builder's choice).
- Its host: `http` with `fetch`; secrets in `/data/secrets.json` (file mode 600, written atomically); files under `/data/worker/`.
- Runs at once when a push brings in a `queued` request (and also every 30 s, to catch anything missed). It handles requests one at a time, oldest first.
- For each request: set `sending` and **sync that before calling the service**; call the service; set `sent` with the result, or `failed` with the message from the service code's own error (the same friendly messages the computer shows). On start-up, any request still `sending` becomes `unknown` ("May have been sent: check Instagram / Documenso"), never retried.
- A request for a service that isn't running on the server fails at once with "Turn on <service> in Settings → Sync on the computer."
- **DM checks:** while Instagram is on, the worker runs `syncInstagramMessages` every 2 minutes (with its desktop notification turned off), and once more just before sending an `ig_reply`, so the 24-hour check uses fresh data. Kev agreed to add this after the review found that, without it, the phone never sees DMs that arrive while the computers are closed.
- **The computers stand down:** a computer skips its own DM checks while `server.services.instagram` is on **and** the worker's `checkedAt` (written after each check) is under 10 minutes old. If the server stops checking, the computers start again on their own, so DMs never go unchecked because the server is down. A computer still sends its own replies directly.
- `ig_reply`: `sendInstagramMessage(ctx, thread_id, text)`. The 24-hour window is checked when it actually sends (a reply queued offline for a day fails with the window message).
- `esign_send`: `sendForSignature`, with one change in `esign.js`: where it writes the sent copy, the server keeps the bytes in `/data/worker/files/` instead of the data folder and records on the contract that the sent copy is waiting on the server (see below). The computer path is unchanged.
- The worker writes each service's state to a synced setting `server.services`: `{ instagram: { on, since, checkedAt, lastError }, esign: { on, provider, since, lastError } }`. The phone and the computer read it to decide what to show.

### Handing keys to the server

- New endpoints, both requiring a device token **and** the server password (rate limited like `/devices`):
  - `PUT /services/<instagram|esign>` `{ password, secrets, settings }`: store the secrets, mark the service on. For e-signing, `settings` carries the provider and its address; the worker uses **these**, not the synced settings, so a paired device can't point the server's key at another host (builder's call, from the review). Changing the address on the computer while the switch is on shows "Turn the switch off and on to update the server".
  - `DELETE /services/<name>` `{ password }`: remove its secrets, mark it off.
- The computer's switch reads the secrets from its keychain (`instagram_token`; the current e-sign provider's key) and sends them. If the computer later reconnects Instagram or e-signing with a new key, it shows "The server still has the old key: turn the switch off and on" (or re-sends it automatically when the switch is on and the server password was remembered; builder's choice, but the password must not be stored).
- If the server's copy of an Instagram token stops working, the error shows in `server.services.instagram.lastError`, on the computer's switch and next to the failed reply on the phone.

### The sent contract copy

- When the server sends a contract, it keeps the exact PDF bytes and sets the contract's `pdf_path` to nothing and a new field `sent_copy_on_server` to true.
- A computer that sees such a contract fetches the file (`GET /files/contracts/<contract id>`, device token), writes it to the job folder with the same name `sendForSignature` would have used, sets `pdf_path`, and clears the flag. The server deletes its copy once it sees the flag cleared.
- Signed copies keep working as today: the computer's existing signature check downloads them.

### Phone screens

- `src/mobile/Messages.jsx` (`Thread`): reply box, saved replies, the request's state on the pending bubble. A queued reply is shown as a bubble from the request until the matching `ig_messages` row arrives.
- `src/mobile/Job.jsx` (contract section): **Create contract**, **Check**, **Preview**, **Send for signature**, the request's state, **Text the link** / **Copy link** once `esign_link` is set.
- While the phone has a request `queued` or `sending`, it pulls every 3 s (for up to 2 minutes), then goes back to every 30 s.

### Release

Needs a new desktop app, a new phone app and a new server image together (version 1.8.0). The README's sync section gets a "Server services" part: update the container, then turn the switches on.

## Left to the builder

- Exact phone layouts within the screens above; how the Check screen lays out a template's event rows.
- How the worker talks to the sync server (loopback HTTP or in-process).
- Docker image layout (which parts of `src/` and which npm packages it needs).
- How the computer notices and fetches waiting sent copies (during its normal sync is the obvious place).
- Tests: unit tests for the worker (each status path, the computers standing down and taking over again, the restart → `unknown` rule, never sending twice), the key endpoints (password required, keys never returned), and an end-to-end run (phone queues a reply and a contract → worker sends them to the mock Instagram and Documenso → phone shows "Sent" → computer saves the sent copy) using the existing mocks in `test/support/mock-apis.js`.
