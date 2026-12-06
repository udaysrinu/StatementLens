# StatementLens on the web: design

Status: milestones 1 and 2 are built and live at https://statementlens-app.vercel.app (also reachable at the first address, https://statementlens-six.vercel.app) (Vercel project `statementlens`, deployed 6 Dec 2026 with `vercel deploy --prod`; the six e2e checks pass against it with `SL_SITE=<address>`). Milestones 2 and 3 are still a proposal. See "Milestone 1 as built" at the end.

## Goal

Anyone opens a web page, connects their Gmail, and gets the StatementLens dashboard for their own
statements. Their statements, passwords and transactions never reach a server we run.

## The decision already made

The page is hosted on Vercel as static files. All the work happens in the visitor's browser. There are
no accounts, no database and no server functions. The alternative (server-side accounts) would make
the operator the custodian of every user's bank data and require Google's annual security assessment.

## How it works

| Step | Where it runs | What does it |
|---|---|---|
| Sign in to Google, read-only Gmail | browser | Google Identity Services, scope `gmail.readonly`; the access token stays in memory |
| Find and download statement PDFs | browser | Gmail REST API called with `fetch` |
| Check the sender | browser, Python | `inboxkit` `Document.authenticated()` on the headers Gmail returns, against `TRUSTED_SENDERS` |
| Unlock and read the PDF | browser, Python | `pdfplumber` on `pdfminer` (pure Python); passwords derived from the unlock details |
| Parse, de-duplicate, categorise | browser, Python | the same `statementlens` package as the desktop app, unchanged |
| Store | browser | the same SQLite store, as a file kept in the browser's own storage |
| Dashboard | browser | the same React + NeoPOP page |

Python runs in the browser through Pyodide (CPython compiled to WebAssembly), inside a Web Worker so
the page stays responsive. Pyodide and its packages are served from the same site, not a CDN, so the
page loads nothing from a third party except Google's sign-in script.

## Feasibility: tested

`spike/pyodide/spike.html` loads the unchanged `statementlens` and `inboxkit` sources into Pyodide
0.26.4 in headless Chrome and reads made-up, password-locked statements.

| Check | Result |
|---|---|
| AES-256 and AES-128 locked PDFs, password found from hints | opened on the 6th derived candidate, as on desktop |
| Transactions and totals against the desktop app | identical |
| One-page statement | 0.03 to 0.17 s |
| 15 pages, 600 rows | 1.16 s in the browser, 0.51 s on desktop |
| Python and packages ready (warm cache) | about 1 to 3 s |

Only one piece had to change: the desktop app unlocks PDFs with `pikepdf`, a native library a browser
cannot load. The browser opens them with `pdfminer` directly. The text extracted is the same, because
`pdfplumber` reads it in both.

Not tested yet: Gmail sign-in from a browser (needs a Google OAuth client for the site's address), a
first download of Pyodide on a slow connection (about 10 MB), a phone, and real statements.

## Onboarding

1. **Connect.** One button: "Connect Gmail (read-only)". Beside it: "or drop statement PDFs here",
   which needs no Google sign-in at all.
2. **Unlock details.** Name, date of birth, mobile, card last four digits. Bank PDFs are locked with
   passwords built from these. They are kept in memory for the session and never stored unless the
   user ticks "remember on this device".
3. **Reading your statements.** A count that moves: found, unlocked, read. Anything not read is listed
   with its reason (sender not verified, password not found, not a statement).
4. **The dashboard.**

## What the page needs changed

The dashboard gets its data from the local server today and posts corrections to it (`/api/tag`,
`/api/note`, `/api/split`, `/api/tag-many`, `/api/similar`, `/api/refresh`). On the web those six calls
go to the Python worker instead, which calls the same `App` methods. The screens do not change.

## What does not come along

- Live bank SMS: that reads a Mac's Messages database.
- IMAP mailboxes: a browser cannot open an IMAP connection.
- Sync across devices: the data lives in one browser. A backup file can be exported and imported.

## Risks

| Risk | Handling |
|---|---|
| Safari deletes a site's stored data after 7 days without a visit | Offer "install to home screen" (installed web apps are exempt); everything can be rebuilt from Gmail; tags and notes go into the backup file |
| Pyodide uses a lot of memory on phones | Test on an iPhone before promising phone support; the desktop browser is the first target |
| Google verification takes weeks | The drop-PDFs path works without it; Gmail sign-in opens to the public when approved |
| Unlock details in browser storage | Not stored by default |

## Google's requirements (from their restricted-scope page, read 5 Dec 2026)

- Reading Gmail is a restricted scope: verification is required before public use.
- Verification needs a public home page, a privacy policy on the same domain, a verified domain, and a
  demo video of the consent flow.
- A third-party security assessment is required "if you store or transmit restricted scope data on
  servers". This design does neither. Google's page does not state an exemption for browser-only apps
  in so many words, so confirm it during verification.
- Until verified, Google caps how many accounts can connect. Their page did not give the number.

## Milestones

1. **Drop PDFs in the browser.** The hosted page, Pyodide worker, unlock details, progress screen and
   dashboard, on files the visitor drops in. Needs no Google approval. Deployed to Vercel.
2. **Connect Gmail.** Sign-in, download, sender check. Works for the owner and test users first.
3. **Public Gmail sign-in.** Privacy policy, home page, demo video, Google verification.

## Needed from the owner

- A domain (or the Vercel address to start), and a Vercel project.
- A Google Cloud OAuth client of type "Web application" with the site's address as an allowed origin.
- A decision on the product name shown on Google's consent screen.

## Milestone 1 as built

### What is built

- **The page** (`web/hosted/`): choose or drop PDFs, enter the unlock details, a progress screen that
  answers for every file, then the same dashboard the desktop app serves. "add statements" on the
  dashboard returns to the first screen, where "delete my data" empties the browser's store.
- **The reader** (`web/hosted/public/worker.js`): Pyodide 0.26.4 in a Web Worker runs the unchanged
  Python pipeline. `src/statementlens/hosted.py` is the one object the worker talks to;
  `adapters/crypto/pure_pdf.py` opens locked PDFs with pdfplumber alone, because pypdfium2 has no
  browser build.
- **Storage**: the SQLite store lives in the browser's IndexedDB (database `/data`). The unlock
  details are passed to the reader for one import and are never written anywhere.
- **Corrections**: category, note and split edits go to the worker through the same handlers the local
  server uses (`adapters/web/api.py`), and survive a reload.
- **Nothing leaves the browser**: every file, Python and fonts included, is served from the site
  itself. `vercel.json` sends a Content-Security-Policy that refuses requests to any other host and
  every inline script.

### Build and run

```
cd web
npm ci
npm run build:hosted          # writes web/hosted-dist (33.6 MB); needs network on the first run
python3 -m http.server -d hosted-dist 8900    # then open http://127.0.0.1:8900
```

The build downloads Pyodide's packages, two PyPI wheels and inboxkit's sources, and refuses any file
whose SHA-256 differs from `pyodide-lock.json` or `web/hosted/runtime.lock.json`.
`node hosted/build.mjs --update-lock` re-pins after a version change. The plain Python server above
does not send the security headers; the checks below do.

### Checks

```
PYTHONPATH=src python3 tests/run.py test_browser_host     # the reader against the desktop pipeline
node web/hosted/checks/verify-build.mjs                   # clean build, hashes, no third-party URL
node web/hosted/checks/verify-vercel.mjs                  # vercel.json names that build
node web/hosted/checks/e2e.mjs import|persist|correct|network|failures|wipe
node web/hosted/checks/shots.mjs <dir>                    # screenshots, 390 and 1440, light and dark
```

The e2e checks drive a real headless Chrome under the headers from `vercel.json`, on made-up PDFs
(`web/hosted/checks/fixtures.py`), and compare the page with what the desktop pipeline reads from the
same files.

### Connect Gmail (milestone 2, built 6 Dec 2026)

Shown only when the build has `SL_GOOGLE_CLIENT_ID` (a Vercel environment variable; the build writes it
to `config.json`). The id is public by nature and there is no client secret anywhere.

1. "connect Gmail" sends the visitor to Google's own sign-in page asking for `gmail.readonly`. No
   Google script is loaded in this page.
2. Google sends them back with a token in the address's fragment. The page takes it into memory, cleans
   the address, and ignores a token whose `state` this tab did not issue. The token is never stored; it
   lasts about an hour.
3. The worker lists the statement emails with the desktop app's query (`DEFAULT_QUERY`) and reads them
   one email at a time through `GmailStatementSource`, so the sender check is the desktop one.
   `adapters/sources/browser_gmail.py` is Gmail's read API over the browser's XMLHttpRequest.
4. The policy in `vercel.json` now allows one other host, for requests only: `https://gmail.googleapis.com`.

Checked by `e2e.mjs gmail`, which answers Google's sign-in page and Gmail's API from a made-up mailbox.
Live since 6 Dec 2026: the OAuth client "StatementLens web" (type Web application, in Google Cloud
project `expensifyai-504619`) allows two origins, `https://statementlens-app.vercel.app` and
`https://statementlens-six.vercel.app`, each with its return address (the same, ending in `/`), and its
id is the Vercel production variable `SL_GOOGLE_CLIENT_ID`. `google-accepts.mjs` clicks "connect Gmail"
on the live site in a signed-out browser and reads Google's own page: for both addresses it answered
"Sign in to continue to <the address>" (7 Dec 2026), which Google shows only after accepting the client
id and the return address. The browser's store is per address, so data imported at one is not at the other.

Not tested: completing a real Google sign-in, and a real mailbox. Known limits: reconnecting fetches
every email again (answered "already imported"); a refused sender's PDF is downloaded before it is
refused, as on the desktop, and never opened; the Google app is unverified, so visitors see Google's
warning, and Google caps how many accounts can connect until verification (milestone 3). A changed site
address needs the new origin and return address added to the client; both addresses above are on it.

### Not built

- Everything Google verification needs (milestone 3): privacy policy, home page, demo video.
- SMS, the in-app refresh and the net-worth positions view: the page has no mailbox and no Mac.
- Scanned or image-only PDFs: they are listed as not read, with the reason.
- Moving data between browsers or devices. Clearing site data deletes the store; there is no export.

### Not tested

Real bank statements in the browser (only made-up ones), a phone, a slow connection's first load
(the whole site is 33.6 MB, about 17 MB gzipped, and most of it loads before the first file can be read), Safari and Firefox.

### To deploy (the owner's steps)

1. Push the branch. Create a Vercel project from the repository with the root directory left at the
   repository root; `vercel.json` already names the install command, build command and output folder.
2. Open the deployed address, drop one real statement, and check the figures against the desktop app.
3. For milestone 2: a Google Cloud OAuth client of type "Web application" with that address as an
   allowed origin, and the name to show on the consent screen.
