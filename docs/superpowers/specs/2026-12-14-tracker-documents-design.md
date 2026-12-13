# Client tracker: receipts and the signed contract (1.8.1)

Approved by Kev on 2026-12-14 (option A).

## Intent

A client's tracker page (kev-bot.me/track/<code>/) is where they follow their shoot. Kev wants their
paperwork there too, so they don't have to dig through emails: once a deposit or the final payment
has a receipt, that step links to it; once the contract is signed, the contract step links to the
signed copy.

## Goals

- **Deposit step:** once a received retainer payment has a receipt made, its done line shows
  **view receipt**, which opens that receipt.
- **Final payment step:** the same for the balance payment.
- **Contract step:** once the active contract is signed, its done line shows
  **view signed contract**. This works for e-signed contracts and for paper ones attached as a scan
  or photo.
- **Files follow the job:**
  - Re-making a receipt replaces the uploaded file.
  - Deleting a payment removes its file. So does un-receiving it, or voiding the contract.
  - Taking the page down deletes all of that page's files.

## Non-goals

- No receipts for extra payments or tips.
- No other documents (the quote, the invoices).
- No upload from the phone. Its "Share receipt" copies aren't recorded on the payment.

## Anti-goals (a failure even if it works)

- **A file on the wrong page:** a client sees another client's file.
- **Breaking the tracker for an old service:** an old tracker service, before the one-time Cloudflare
  setup, must not stop tracker pages from updating. If file uploads fail, pages still update, and
  Kev sees one plain error.
- **Search engines:** the files are never indexed.

## Approaches

- **A, picked:** store the files with the tracker service on Cloudflare, in an R2 bucket next to the
  D1 database. It handles PDFs and large photos, and the files are deleted with the page. The cost is
  a one-time bucket setup and a redeploy.
- **B:** use Documenso/DocuSeal's own link for the signed contract. Ruled out: it has no place for
  receipts and doesn't cover paper contracts.
- **C:** store the files as blobs in the existing D1 database. Ruled out: about 2 MB per row, and a
  photo of a paper contract can be bigger.

## The design

**Tracker service** (kev-bot.me repo, `cloudflare/tracker-api/worker.js`, R2 binding `FILES`,
bucket `kbsp-tracker-files`):

- `PUT /track/<code>/files/<name>`: needs the key.
  - The body is the file's bytes.
  - `Content-Type` is one of application/pdf, image/jpeg, image/png or image/heic.
  - The file is at most 20 MB.
  - It is stored under `<code>/<name>`.
- `GET /track/<code>/files/<name>`: public, like the page.
  - It serves the file inline with its type, plus `X-Robots-Tag: noindex`, `Cache-Control: private,
    max-age=300`, and `Content-Disposition: inline; filename="<a friendly name>"`.
  - A file that doesn't exist answers 404.
- `DELETE /track/<code>/files/<name>`: needs the key.
- `DELETE /track/<code>` also deletes every file under `<code>/`.
- `<name>` is one of `deposit_receipt`, `final_receipt` or `signed_contract`.
- The tracker JSON gains `docs: { contract?, deposit?, final_payment? }`, checked like `links`:
  known steps only, web addresses only.

**Page** (kev-bot.me repo):

- `TRACK_STEPS` in `tools/build.py` gains each step's doc label:
  - contract: "view signed contract"
  - deposit: "view receipt"
  - final payment: "view receipt"
- On a done step, `assets/tracker.js` shows the doc link in place of the plain "view" link. A step that
  is "now" keeps its action button.
- The example page shows one receipt.
- Rebuild `track/index.html`.
- Document it in CUSTOMIZING.md.

**App** (kbsp_studio, `src/core/integrations/tracker.js`):

- **Which files:**
  - The deposit is the latest received `retainer` payment with a `receipt_path`.
  - The final payment is the latest received `balance` payment with a `receipt_path`.
  - The contract is the active contract when its status is `signed` and it has a `signed_pdf_path`.
  - The file is read from the data folder. A file that isn't on this computer is skipped and left
    as it is on the service.
- **Order in `syncTracker`, so the page never links to a missing file:**
  1. Upload new or changed files. A change is spotted by a SHA-256 of the bytes, remembered per page
     and per file in the integration state.
  2. Save the tracker JSON. Its `docs` addresses carry `?v=<first 8 hex of the hash>`, so a remade
     receipt is never served stale.
  3. Delete files that are no longer wanted.
- **An old service:** when a file upload gets 404 or 405, file syncing stops for that run. The JSON is
  saved without `docs`, and `lastError` says "Update the tracker service (see the README) to show
  receipts and signed contracts."
- Test mock: `test/support/mock-apis.js` gets the file endpoints.
- e2e: the client-tracker step checks the deposit receipt link and its bytes.

**Rollout:** the app copes with the old service, so the order doesn't matter. The one-time Cloudflare
setup is:
1. Create the R2 bucket.
2. Add the binding to `wrangler.toml`.
3. Run `npx wrangler deploy`.

With Kev's OK, Claude can do these through the Cloudflare tools. The kev-bot.me changes go to main
(Netlify publishes the page) only with Kev's OK.

## Left to the builder

- The friendly file names, for example `KBSP_RECEIPT_….pdf`, or the app's own file name, sent as a header.
- How the worker tests run: plain `node --test`, with fakes for D1 and R2.
