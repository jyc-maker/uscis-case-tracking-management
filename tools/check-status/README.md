# check-status: USCIS case status checker

check-status was designed and reviewed by Jack ([jyc-maker](https://github.com/jyc-maker)), who owns this fork. Built with Claude Code under Jack's direction. The rest of this repository is the upstream USCIS Case Tracker project.

Looks up USCIS receipt numbers on the public **Case Status Online** page
(<https://egov.uscis.gov/>) the way a person would, and reports what the page
shows as a summary line and a JSON record. Works as a CLI and as a Node module
that other scripts and agents can call. It can run twice a day on a schedule and
report only the cases whose status changed.

## Setup

Node 18 or newer.

It drives the **Microsoft Edge** (default on Windows) or **Google Chrome**
already installed on the computer, in a visible window, so no browser download
is needed. `--browser chromium` uses Playwright's own browser instead (then run
`npx playwright install chromium` once).

Windows Command Prompt (use backslashes, and type the receipt number without `<` `>`):

```
cd tools\check-status
npm install
node bin\check-status.js IOE1234567890
```

macOS / Linux:

```bash
cd tools/check-status
npm install
node bin/check-status.js IOE1234567890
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

Run with `--changed-only` on a schedule, on a computer where someone is
usually signed in during the run times, because a security check needs a person. History is kept in
`~/.uscis-status/history.json` (or the path after `--history`). A failed
lookup never overwrites the last good result, and errors are always reported.

- Linux/macOS: see [`examples/crontab.txt`](examples/crontab.txt) (7:00 AM and 3:00 PM Eastern).
- Windows: run [`examples/register-windows-task.ps1`](examples/register-windows-task.ps1).

At the default pace (5 to 7 seconds between lookups plus page time), 100 cases
take roughly 15 to 20 minutes per run.

## When USCIS shows a security check

egov.uscis.gov sits behind Cloudflare. On 2026-12-07 it showed a "Verify you
are human" check from a firm computer before the form loaded. When the tool
meets a check like that it:

1. brings the browser window to the front,
2. notifies whoever is at the computer (console message, a beep, and a pop-up on Windows),
3. waits, up to `--wait-minutes` (default 10), for **a person** to complete the
   check in that window. The tool never clicks, solves or hides from it,
4. carries on with the batch in the same window once the page moves on.

If nobody completes it in time, that receipt gets `blocked: security check was
not completed ...` and the rest of the batch is skipped. A plain refusal (access
denied, HTTP 429 "too many requests") stops the run at once with no wait.

The browser profile is saved (`--profile`, default `~/.uscis-status/browser-profile`),
so cookies persist between runs as they would in a person's own browser. That
often means the check doesn't come back on the next run, but it may.

For runs with nobody at the computer, the official USCIS Case Status API
(developer.uscis.gov) is the route that allows automated access.

## Rules built in

- **No CAPTCHA or bot-check workarounds.** Security checks are left to a
  person (see above). Anything not cleared marks that record `blocked: ...` and
  the rest `skipped: ...`. Nothing is retried. The browser is the installed Edge
  or Chrome with nothing done to hide that it is automated.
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
