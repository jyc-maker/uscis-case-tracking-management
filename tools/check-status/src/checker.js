'use strict';

const { validateReceipt } = require('./receipt');
const { buildRecord } = require('./parse');
const { extractStatus } = require('./extract');

const CASE_STATUS_URL = 'https://egov.uscis.gov/';
const DEFAULTS = {
  delayMs: 5000, // pause between lookups in a batch
  jitterMs: 2000, // extra random pause, 0..jitterMs
  timeoutMs: 30000, // page load and result wait
  headless: true,
};

class BlockedError extends Error {}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function launchBrowser(opts) {
  const { chromium } = require('playwright');
  const launchOpts = { headless: opts.headless !== false };
  if (process.env.UPCS_CHROMIUM_PATH) launchOpts.executablePath = process.env.UPCS_CHROMIUM_PATH;
  return chromium.launch(launchOpts);
}

/**
 * Look up one already-validated receipt on an open page.
 * Throws BlockedError on 403/429/CAPTCHA/bot check so the batch stops.
 */
async function lookupOnPage(page, receipt, opts) {
  let blockedStatus = null;
  const onResponse = (resp) => {
    const s = resp.status();
    if ((s === 403 || s === 429) && /(^|\.)uscis\.gov$/.test(new URL(resp.url()).hostname)) {
      blockedStatus = blockedStatus || s;
    }
  };
  page.on('response', onResponse);
  try {
    let resp;
    try {
      resp = await page.goto(CASE_STATUS_URL, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
    } catch (e) {
      return buildRecord({ receipt, error: `page load failed: ${e.message.split('\n')[0]}` });
    }
    if (resp && (resp.status() === 403 || resp.status() === 429)) {
      throw new BlockedError(`blocked: HTTP ${resp.status()} from ${CASE_STATUS_URL}`);
    }
    if (resp && resp.status() >= 400) {
      return buildRecord({ receipt, error: `page load failed: HTTP ${resp.status()}` });
    }

    const pre = await page.evaluate(extractStatus, '');
    if (pre.kind === 'blocked') throw new BlockedError(`blocked: CAPTCHA or bot check shown (${pre.message})`);

    // Inputs found by label / placeholder / accessible name, not generated ids.
    const input = page
      .getByLabel(/Enter a Receipt Number/i)
      .or(page.getByPlaceholder('EAC1234567890'))
      .first();
    const button = page.getByRole('button', { name: /check status/i }).first();
    try {
      await input.fill(receipt, { timeout: opts.timeoutMs });
      // click() waits for the button to become enabled.
      await button.click({ timeout: opts.timeoutMs });
    } catch (e) {
      if (blockedStatus) throw new BlockedError(`blocked: HTTP ${blockedStatus}`);
      return buildRecord({ receipt, error: `could not use the lookup form: ${e.message.split('\n')[0]}` });
    }

    let found;
    try {
      const handle = await page.waitForFunction(
        (rn) => {
          // eslint-disable-next-line no-undef
          const r = window.__upcsExtract(rn);
          return r.kind === 'none' ? null : r;
        },
        receipt,
        { timeout: opts.timeoutMs, polling: 250 }
      );
      found = await handle.jsonValue();
    } catch (e) {
      if (blockedStatus) throw new BlockedError(`blocked: HTTP ${blockedStatus}`);
      return buildRecord({ receipt, error: `timed out after ${opts.timeoutMs} ms waiting for a result` });
    }

    if (found.kind === 'blocked') throw new BlockedError(`blocked: CAPTCHA or bot check shown (${found.message})`);
    if (found.kind === 'error') return buildRecord({ receipt, error: `USCIS: ${found.message}` });
    if (blockedStatus) throw new BlockedError(`blocked: HTTP ${blockedStatus}`);
    return buildRecord({ receipt, title: found.title, detail: found.detail });
  } finally {
    page.off('response', onResponse);
  }
}

async function newPage(browser) {
  const context = await browser.newContext();
  // Expose the extractor in every page so waitForFunction can call it.
  await context.addInitScript(`window.__upcsExtract = ${extractStatus.toString()};`);
  return context.newPage();
}

/**
 * Check a list of receipt numbers, one at a time, with a pause between lookups.
 * Never throws for per-receipt problems: each record carries its own `error`.
 * If USCIS blocks a request (403/429/CAPTCHA), the remaining receipts are
 * skipped instead of retried.
 *
 * @param {string[]} receipts
 * @param {object} [options] { delayMs, jitterMs, timeoutMs, headless, onRecord }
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

  let browser;
  try {
    browser = await (opts.launchBrowser || launchBrowser)(opts);
  } catch (e) {
    for (const r of valid) emit(buildRecord({ receipt: r, error: `browser failed to start: ${e.message.split('\n')[0]}` }));
    return records;
  }

  let blocked = null;
  try {
    const page = await newPage(browser);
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
    await browser.close().catch(() => {});
  }
  return records;
}

/** Check one receipt number. Resolves to a single record. */
async function checkStatus(receipt, options = {}) {
  const [rec] = await checkReceipts([receipt], options);
  return rec;
}

module.exports = { checkStatus, checkReceipts, CASE_STATUS_URL, DEFAULTS, _lookupOnPage: lookupOnPage, _newPage: newPage };
