'use strict';

const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { validateReceipt } = require('./receipt');
const { buildRecord } = require('./parse');
const { extractStatus } = require('./extract');

const CASE_STATUS_URL = 'https://egov.uscis.gov/';
const DEFAULT_PROFILE_DIR = path.join(os.homedir(), '.uscis-status', 'browser-profile');
const DEFAULTS = {
  browser: process.platform === 'win32' ? 'msedge' : 'chrome', // msedge | chrome | chromium
  profileDir: DEFAULT_PROFILE_DIR, // saved browser profile, kept between runs
  headless: false, // a visible window, so a person can step in
  waitForPersonMs: 10 * 60 * 1000, // how long to wait for a person to clear a security check (0 = don't wait)
  delayMs: 5000, // pause between lookups in a batch
  jitterMs: 2000, // extra random pause, 0..jitterMs
  timeoutMs: 30000, // page load and result wait
};

class BlockedError extends Error {}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Open the browser. msedge / chrome use the copy installed on the computer
 * (no download), with a saved profile so cookies and settings persist between
 * runs like a person's own browser. chromium uses Playwright's bundled browser.
 * Nothing here hides that the browser is automated.
 */
async function openContext(opts) {
  const { chromium } = require('playwright');
  const launch = { headless: !!opts.headless };
  if (process.env.UPCS_CHROMIUM_PATH) launch.executablePath = process.env.UPCS_CHROMIUM_PATH;
  else if (opts.browser && opts.browser !== 'chromium') launch.channel = opts.browser;
  if (opts.profileDir) return chromium.launchPersistentContext(opts.profileDir, { ...launch, viewport: null });
  const browser = await chromium.launch(launch);
  const ctx = await browser.newContext();
  ctx.on('close', () => browser.close().catch(() => {}));
  return ctx;
}

/** Default way to get a person's attention: console line, plus a Windows pop-up. */
function defaultNotify(message) {
  console.error(`\n*** ${message} ***\n`);
  process.stderr.write('\x07');
  if (process.platform === 'win32') {
    const text = message.replace(/'/g, "''");
    const ps = `(New-Object -ComObject WScript.Shell).Popup('${text}', 600, 'USCIS status check', 0x40) | Out-Null`;
    try {
      spawn('powershell.exe', ['-NoProfile', '-WindowStyle', 'Hidden', '-Command', ps], { detached: true, stdio: 'ignore' }).unref();
    } catch (_) {
      /* console message is enough */
    }
  }
}

const isChallenge = (found) => found && found.kind === 'blocked' && found.challenge;

async function readPage(page, receipt) {
  return page.evaluate(extractStatus, receipt || '');
}

/**
 * A security check (CAPTCHA / "Verify you are human") is on screen. The tool
 * never touches it. Bring the window forward, tell a person, and wait for the
 * page to move on by itself. Returns true when it cleared.
 */
async function stillChallenged(page, receipt) {
  try {
    return isChallenge(await readPage(page, receipt));
  } catch (_) {
    return true; // page is navigating; look again
  }
}

async function waitForPerson(page, receipt, opts) {
  // Many checks pass by themselves within a few seconds ("Just a moment...").
  // Wait quietly first, and only call a person if it is still there.
  const graceEnd = Date.now() + (opts.graceMs == null ? 8000 : opts.graceMs);
  while (Date.now() < graceEnd) {
    await sleep(Math.min(opts.pollMs || 2000, 1000));
    if (!(await stillChallenged(page, receipt))) return true;
  }
  if (!opts.waitForPersonMs || (opts.headless && !opts._waitWhenHeadless)) return false;
  await page.bringToFront().catch(() => {});
  const minutes = Math.round(opts.waitForPersonMs / 60000) || 1;
  (opts.notify || defaultNotify)(
    `USCIS security check is waiting in the browser window. Please complete it yourself; the status check continues on its own afterwards (waiting up to ${minutes} min).`
  );
  const deadline = Date.now() + opts.waitForPersonMs;
  while (Date.now() < deadline) {
    await sleep(opts.pollMs || 2000);
    if (!(await stillChallenged(page, receipt))) return true;
  }
  return false;
}

/** Make sure we're past any security check. Throws BlockedError if not. */
async function passGate(page, receipt, opts, httpStatus) {
  let found = await readPage(page, receipt);
  // Cloudflare serves its check page with a 403 and draws the check with
  // JavaScript a moment later (or passes it by itself and reloads into the real
  // page). Give the page time to settle before deciding.
  if ((httpStatus === 403 || httpStatus === 429) && found.kind !== 'blocked') {
    await page.waitForLoadState('load', { timeout: opts.settleMs || 15000 }).catch(() => {});
    const deadline = Date.now() + (opts.settleMs || 15000);
    for (;;) {
      try {
        found = await readPage(page, receipt);
        if (found.kind === 'blocked') break;
        const formReady = await page.getByPlaceholder('EAC1234567890').or(page.getByLabel(/Enter a Receipt Number/i)).first().isVisible();
        if (formReady) return; // the check passed by itself
      } catch (_) {
        /* page is navigating */
      }
      if (Date.now() > deadline) break;
      await sleep(500);
    }
  }
  if (isChallenge(found)) {
    if (await waitForPerson(page, receipt, opts)) {
      await page.waitForLoadState('domcontentloaded').catch(() => {});
      return;
    }
    throw new BlockedError(
      opts.waitForPersonMs && (!opts.headless || opts._waitWhenHeadless)
        ? `blocked: security check was not completed within ${Math.round(opts.waitForPersonMs / 1000)} s`
        : 'blocked: CAPTCHA or bot check shown'
    );
  }
  if (httpStatus === 403 || httpStatus === 429) {
    const said = found.kind === 'blocked' ? ` (page says: ${found.message.slice(0, 120)})` : '';
    throw new BlockedError(`blocked: HTTP ${httpStatus} from ${CASE_STATUS_URL}${said}`);
  }
  if (found.kind === 'blocked') throw new BlockedError(`blocked: ${found.message}`);
}

/**
 * Look up one already-validated receipt on an open page.
 * Throws BlockedError on a block nobody cleared, so the batch stops.
 */
async function lookupOnPage(page, receipt, opts) {
  let resp;
  try {
    resp = await page.goto(CASE_STATUS_URL, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
  } catch (e) {
    return buildRecord({ receipt, error: `page load failed: ${e.message.split('\n')[0]}` });
  }
  const status = resp ? resp.status() : 0;
  await passGate(page, receipt, opts, status);
  if (status >= 400 && status !== 403 && status !== 429) {
    return buildRecord({ receipt, error: `page load failed: HTTP ${status}` });
  }

  // Inputs found by label / placeholder / accessible name, not generated ids.
  const input = page.getByLabel(/Enter a Receipt Number/i).or(page.getByPlaceholder('EAC1234567890')).first();
  const button = page.getByRole('button', { name: /check status/i }).first();
  try {
    await input.fill(receipt, { timeout: opts.timeoutMs });
    await button.click({ timeout: opts.timeoutMs }); // waits for the button to become enabled
  } catch (e) {
    return buildRecord({ receipt, error: `could not use the lookup form: ${e.message.split('\n')[0]}` });
  }

  const waitResult = async () => {
    const handle = await page.waitForFunction(
      (rn) => {
        // eslint-disable-next-line no-undef
        const r = window.__upcsExtract(rn);
        return r.kind === 'none' ? null : r;
      },
      receipt,
      { timeout: opts.timeoutMs, polling: 250 }
    );
    return handle.jsonValue();
  };

  let found;
  try {
    found = await waitResult();
    // A security check can also appear after clicking. Hand it to a person, then read the result.
    if (isChallenge(found)) {
      await passGate(page, receipt, opts, 0);
      found = await waitResult();
    }
  } catch (e) {
    if (e instanceof BlockedError) throw e;
    return buildRecord({ receipt, error: `timed out after ${opts.timeoutMs} ms waiting for a result` });
  }

  if (found.kind === 'blocked') {
    if (isChallenge(found)) throw new BlockedError('blocked: security check shown again after it was completed');
    throw new BlockedError(`blocked: ${found.message}`);
  }
  if (found.kind === 'error') return buildRecord({ receipt, error: `USCIS: ${found.message}` });
  return buildRecord({ receipt, title: found.title, detail: found.detail });
}

/**
 * Check a list of receipt numbers, one at a time, with a pause between lookups.
 * Never throws for per-receipt problems: each record carries its own `error`.
 * If a security check isn't cleared by a person, or USCIS refuses access, the
 * remaining receipts are skipped instead of retried.
 *
 * @param {string[]} receipts
 * @param {object} [options] see DEFAULTS, plus onRecord(record), notify(message), openContext(opts)
 * @returns {Promise<object[]>}
 */
async function checkReceipts(receipts, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const records = [];
  const emit = (rec) => {
    records.push(rec);
    if (opts.onRecord) opts.onRecord(rec);
  };

  const valid = [];
  for (const raw of receipts) {
    const { receipt, error } = validateReceipt(raw);
    if (error) emit(buildRecord({ receipt, error }));
    else valid.push(receipt);
  }
  if (!valid.length) return records;

  let context;
  try {
    context = await (opts.openContext || openContext)(opts);
    await context.addInitScript(`window.__upcsExtract = ${extractStatus.toString()};`);
  } catch (e) {
    const hint = /executable doesn't exist|is not found|distribution/i.test(e.message)
      ? ` (is ${opts.browser === 'msedge' ? 'Microsoft Edge' : 'Google Chrome'} installed? try --browser chrome, msedge or chromium)`
      : '';
    for (const r of valid) emit(buildRecord({ receipt: r, error: `browser failed to start: ${e.message.split('\n')[0]}${hint}` }));
    if (context) await context.close().catch(() => {});
    return records;
  }

  let blocked = null;
  try {
    const page = context.pages()[0] || (await context.newPage());
    for (let i = 0; i < valid.length; i++) {
      const receipt = valid[i];
      if (blocked) {
        emit(buildRecord({ receipt, error: `skipped: stopped after an earlier lookup was blocked (${blocked})` }));
        continue;
      }
      if (i > 0) await sleep(opts.delayMs + Math.floor(Math.random() * (opts.jitterMs + 1)));
      try {
        emit(await lookupOnPage(page, receipt, opts));
      } catch (e) {
        if (e instanceof BlockedError) {
          blocked = e.message;
          emit(buildRecord({ receipt, error: e.message }));
        } else {
          emit(buildRecord({ receipt, error: `unexpected failure: ${e.message.split('\n')[0]}` }));
        }
      }
    }
  } finally {
    await context.close().catch(() => {});
  }
  return records;
}

/** Check one receipt number. Resolves to a single record. */
async function checkStatus(receipt, options = {}) {
  const [rec] = await checkReceipts([receipt], options);
  return rec;
}

module.exports = { checkStatus, checkReceipts, openContext, CASE_STATUS_URL, DEFAULTS, DEFAULT_PROFILE_DIR };
