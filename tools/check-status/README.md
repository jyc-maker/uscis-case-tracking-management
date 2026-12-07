# check-status: USCIS case status checker

Looks up USCIS receipt numbers on the public **Case Status Online** page
(<https://egov.uscis.gov/>) the way a person would, and reports what the page
shows as a summary line and a JSON record. Works as a CLI and as a Node module
that other scripts and agents can call. It can run twice a day on a schedule and
report only the cases whose status changed.

## Setup

Node 18 or newer.

```bash
cd tools/check-status
npm install
npx playwright install chromium   # one time, downloads the browser
```

Windows Command Prompt (use backslashes, and type the receipt number without `<` `>`):

```
cd tools\check-status
npm install
npx playwright install chromium
node bin\check-status.js IOE1234567890
```

## Use

```bash
node bin/check-status.js IOE0000000000
# IOE0000000000 | I-526E | USCIS Is currently Processing the Case | as of 2026-03-03
# { "receipt_number": "IOE0000000000", "status_title": "...", ... }

node bin/check-status.js --file receipts.txt                     # batch, one lookup at a time
node bin/check-status.js --file receipts.txt --changed-only      # only changes since last run
```

`npm link` (or `npm install -g .`) puts a `check-status` command on your PATH.

Receipt numbers are normalized (uppercase, spaces and dashes removed) and must be
3 letters plus 10 digits. A bad one gets an `error` and is never sent to USCIS.

### Output record

```json
{
  "receipt_number": "IOE0000000000",
  "status_title": "USCIS Is currently Processing the Case",
  "status_detail": "As of March 3, 2026, USCIS is still processing your Form I-526E, ...",
  "as_of_date": "2026-03-03",
  "form_type": "I-526E",
  "form_name": "Immigrant Petition by Regional Center Investor",
  "checked_at": "2026-12-07T20:00:00.000Z",
  "error": null
}
```

`as_of_date`, `form_type` and `form_name` are null when the paragraph doesn't
contain them; the raw paragraph is always in `status_detail`. With `--history`
or `--changed-only` each record also has `changed`, `previous_title` and
`previous_as_of_date`.

### From code

```js
const { checkStatus, checkReceipts } = require('./tools/check-status/src');

const rec = await checkStatus('IOE0000000000');
const recs = await checkReceipts(['IOE0000000000', 'EAC0000000001'], { delayMs: 5000 });
```

Neither function throws for a bad receipt, a page error, a timeout or a block:
each record carries its own `error`.

## Twice a day

Run with `--changed-only` on a schedule. History is kept in
`~/.uscis-status/history.json` (or the path after `--history`). A failed
lookup never overwrites the last good result, and errors are always reported.

- Linux/macOS: see [`examples/crontab.txt`](examples/crontab.txt) (7:00 AM and 3:00 PM Eastern).
- Windows: run [`examples/register-windows-task.ps1`](examples/register-windows-task.ps1).

At the default pace (5 to 7 seconds between lookups plus page time), 100 cases
take roughly 15 to 20 minutes per run.

## Known blocker (2026-12-07)

On a live check from a firm computer, egov.uscis.gov answered with HTTP 403 and a
Cloudflare "Performing security verification" page with a "Verify you are human"
checkbox, before any receipt was entered. This tool does not try to get past
that page, so for now every run ends with `blocked: ...`. Unattended
twice-daily checks need a source that allows automated access, such as the
official USCIS Case Status API (developer.uscis.gov).

## Rules built in

- **No CAPTCHA or bot-check workarounds.** A 403 or 429 response, an
  access-denied page or a CAPTCHA marks that record `blocked: ...`, and the rest
  of the batch is marked `skipped: ...`. Nothing is retried. The browser is
  stock Playwright Chromium with no disguise.
- **Throttled:** one lookup at a time, 5 seconds plus up to 2 random seconds
  between lookups (`--delay` to change).
- **No login.** Only the public lookup is used.
- **Client data stays local.** Receipt numbers go only to egov.uscis.gov. The
  history file is written with owner-only permissions. Don't commit receipt
  lists or history; `.gitignore` here covers the default names. Tests use
  `IOE0000000000` and saved snapshots.

## How it reads the page

The page updates in place after "Check Status" with no new URL, so a plain HTTP
form post isn't enough and a browser is used. Selectors use text, not generated
class names:

- the box labelled "Enter a Receipt Number" (or placeholder `EAC1234567890`),
- the button whose accessible name is "Check Status" (the click waits for it to
  become enabled),
- the result is the smallest element containing "Receipt Number" plus the
  receipt being checked; the title is the element just above it, or the nearest
  heading before it. The ALERT banner, the "Enter Another Receipt Number" box and
  the "Related Tools" cards never contain the receipt number, so they're skipped,
- an error is the element whose text starts with `Error:`.

It waits for one of these to appear (up to `--timeout`, default 30 seconds), not
for a fixed time.

## Tests

```bash
npm test
```

Runs offline. Parsing tests use text; the snapshot tests load the HTML in
`test/fixtures/` in headless Chromium, and the end-to-end tests answer every
request to egov.uscis.gov from those files. The snapshots are synthetic for now;
see `test/fixtures/README.md`.
