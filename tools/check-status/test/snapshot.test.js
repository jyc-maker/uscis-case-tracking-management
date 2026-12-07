'use strict';
// Runs the in-page extractor and the full lookup flow against saved HTML
// snapshots in a real headless browser. No request leaves the machine: every
// request to egov.uscis.gov is answered from test/fixtures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { extractStatus } = require('../src/extract');
const { checkReceipts, checkStatus } = require('../src/checker');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

let browser;
test.before(async () => {
  browser = await chromium.launch(process.env.UPCS_CHROMIUM_PATH ? { executablePath: process.env.UPCS_CHROMIUM_PATH } : {});
});
test.after(async () => {
  if (browser) await browser.close();
});

async function extractFrom(html, receipt) {
  const page = await browser.newPage();
  try {
    await page.setContent(html);
    return await page.evaluate(extractStatus, receipt);
  } finally {
    await page.close();
  }
}

test('extracts title and paragraph from a result page, ignoring the alert and extra boxes', async () => {
  const r = await extractFrom(fixture('result.html'), 'IOE0000000000');
  assert.equal(r.kind, 'result');
  assert.equal(r.title, 'USCIS Is currently Processing the Case');
  assert.match(r.detail, /^As of March 3, 2026, USCIS is still processing your Form I-526E/);
  assert.doesNotMatch(r.detail, /ALERT|Related Tools|Enter Another/);
});

test('reads the result area as structured on the live site (2026-12-07)', async () => {
  const r = await extractFrom(fixture('live-result.html'), 'IOE0000000000');
  assert.equal(r.kind, 'result');
  assert.equal(r.title, 'USCIS Is currently Processing the Case');
  assert.match(r.detail, /^As of March 3, 2026, USCIS is still processing your Form I-526E, Immigrant Petition by Regional Center Investor, Receipt Number IOE0000000000\./);
  assert.match(r.detail, /new mailing address\.$/);
});

test('extracts the page error message', async () => {
  const r = await extractFrom(fixture('error.html'), 'IOE0000000000');
  assert.deepEqual(r, { kind: 'error', message: 'Error: Please enter an application receipt number.' });
});

test('recognises an access-denied page', async () => {
  const r = await extractFrom(fixture('blocked.html'), 'IOE0000000000');
  assert.equal(r.kind, 'blocked');
});

test('recognises the Cloudflare security check egov.uscis.gov shows', async () => {
  const r = await extractFrom(fixture('cloudflare-challenge.html'), 'IOE0000000000');
  assert.equal(r.kind, 'blocked');
});

test('Cloudflare check served with HTTP 200 still stops the run', async () => {
  const recs = await checkReceipts(['IOE0000000000', 'IOE0000000001'], {
    ...base,
    openContext: routedLauncher(() => html(fixture('cloudflare-challenge.html'))),
    delayMs: 0,
    timeoutMs: 10000,
  });
  assert.match(recs[0].error, /^blocked: CAPTCHA or bot check shown/);
  assert.match(recs[1].error, /^skipped:/);
});

test('a page without a result yet reads as none', async () => {
  const r = await extractFrom(fixture('app.html'), 'IOE0000000000');
  assert.equal(r.kind, 'none');
});

// Fake site: decides per test what egov.uscis.gov answers. Runs Playwright's
// bundled Chromium headless with no saved profile.
function routedLauncher(respond) {
  return async () => {
    const b = await chromium.launch(process.env.UPCS_CHROMIUM_PATH ? { executablePath: process.env.UPCS_CHROMIUM_PATH } : {});
    const ctx = await b.newContext();
    ctx.on('close', () => b.close().catch(() => {}));
    await ctx.route('**/*', (route) => {
      const url = route.request().url();
      if (!url.startsWith('https://egov.uscis.gov/')) return route.abort();
      return route.fulfill(respond(url));
    });
    return ctx;
  };
}
const html = (body, status = 200) => ({ status, contentType: 'text/html', body });
const base = { headless: true, profileDir: null };

test('end to end: fills the form, waits for the in-place result, parses it', async () => {
  const rec = await checkStatus('ioe-000-000-0000', {
    ...base,
    openContext: routedLauncher(() => html(fixture('app.html'))),
    timeoutMs: 10000,
  });
  assert.equal(rec.error, null);
  assert.equal(rec.receipt_number, 'IOE0000000000');
  assert.equal(rec.status_title, 'Case Was Approved');
  assert.equal(rec.as_of_date, '2026-11-20');
  assert.equal(rec.form_type, 'I-765');
  assert.equal(rec.form_name, 'Application for Employment Authorization');
});

test('batch: invalid input and page errors become records, not crashes', async () => {
  const seen = [];
  const recs = await checkReceipts(['bogus', 'IOE0000000000', 'IOE0000000009'], {
    ...base,
    openContext: routedLauncher(() => html(fixture('app.html'))),
    delayMs: 200,
    jitterMs: 0,
    timeoutMs: 10000,
    onRecord: (r) => seen.push(r.receipt_number),
  });
  assert.equal(recs.length, 3);
  assert.match(recs[0].error, /invalid receipt number/);
  assert.equal(recs[1].status_title, 'Case Was Approved');
  assert.equal(recs[2].error, 'USCIS: Error: The receipt number entered is invalid.');
  assert.deepEqual(seen, ['BOGUS', 'IOE0000000000', 'IOE0000000009']);
});

test('batch: a 403 stops the run and skips the rest without retrying', async () => {
  let hits = 0;
  const recs = await checkReceipts(['IOE0000000000', 'IOE0000000001'], {
    ...base,
    openContext: routedLauncher(() => {
      hits++;
      return html(fixture('blocked.html'), 403);
    }),
    delayMs: 0,
    timeoutMs: 10000,
  });
  assert.equal(hits, 1);
  assert.match(recs[0].error, /^blocked: HTTP 403/);
  assert.match(recs[1].error, /^skipped: stopped after an earlier lookup was blocked/);
});

test('batch: a bot-check page served with 200 also stops the run', async () => {
  const recs = await checkReceipts(['IOE0000000000', 'IOE0000000001'], {
    ...base,
    openContext: routedLauncher(() => html('<html><body><h1>Please verify you are a human</h1><iframe title="captcha challenge"></iframe></body></html>')),
    delayMs: 0,
    timeoutMs: 10000,
  });
  assert.match(recs[0].error, /^blocked: CAPTCHA or bot check shown/);
  assert.match(recs[1].error, /^skipped:/);
});

test('a result that never appears times out with a clear error', async () => {
  const rec = await checkStatus('IOE0000000000', {
    ...base,
    openContext: routedLauncher(() => html(fixture('error.html').replace(/<div class="css-err">.*?<\/div>/, '').replace(' disabled', ''))),
    timeoutMs: 1500,
  });
  assert.match(rec.error, /^timed out after 1500 ms/);
});

test('security check: notifies a person, waits, never touches it, then continues', async () => {
  let personDone = false;
  const notes = [];
  const challengeThatReloads = fixture('cloudflare-challenge.html').replace(
    '</body>',
    '<script>setInterval(() => location.reload(), 300);</script></body>'
  );
  const recs = await checkReceipts(['IOE0000000000', 'IOE0000000001'], {
    ...base,
    _waitWhenHeadless: true,
    pollMs: 100,
    graceMs: 500,
    waitForPersonMs: 10000,
    delayMs: 0,
    jitterMs: 0,
    timeoutMs: 10000,
    openContext: routedLauncher(() => (personDone ? html(fixture('app.html')) : html(challengeThatReloads, 403))),
    notify: (msg) => {
      notes.push(msg);
      setTimeout(() => (personDone = true), 500); // the person completes the check
    },
  });
  assert.equal(notes.length, 1);
  assert.match(notes[0], /complete it yourself/);
  assert.equal(recs[0].error, null);
  assert.equal(recs[0].status_title, 'Case Was Approved');
  assert.equal(recs[1].error, null);
});

test('security check nobody completes: stops after the wait, skips the rest', async () => {
  let notified = 0;
  const recs = await checkReceipts(['IOE0000000000', 'IOE0000000001'], {
    ...base,
    _waitWhenHeadless: true,
    pollMs: 100,
    graceMs: 300,
    waitForPersonMs: 800,
    delayMs: 0,
    timeoutMs: 10000,
    openContext: routedLauncher(() => html(fixture('cloudflare-challenge.html'), 403)),
    notify: () => notified++,
  });
  assert.equal(notified, 1);
  assert.match(recs[0].error, /^blocked: security check was not completed within 1 s/);
  assert.match(recs[1].error, /^skipped:/);
});

test('403 check page drawn late by JavaScript is still handed to a person', async () => {
  let personDone = false;
  let notified = 0;
  const late = '<html><head><title>Loading</title></head><body><div id="x"></div><script>' +
    'setTimeout(() => { document.title = "Just a moment..."; document.getElementById("x").innerHTML = ' +
    '"<h2>Performing security verification</h2><input type=hidden name=cf-turnstile-response>"; }, 1200);' +
    'setInterval(() => location.reload(), 2500);</script></body></html>';
  const recs = await checkReceipts(['IOE0000000000'], {
    ...base,
    _waitWhenHeadless: true,
    pollMs: 100,
    settleMs: 5000,
    graceMs: 500,
    waitForPersonMs: 15000,
    timeoutMs: 10000,
    openContext: routedLauncher(() => (personDone ? html(fixture('app.html')) : html(late, 403))),
    notify: () => {
      notified++;
      personDone = true;
    },
  });
  assert.equal(notified, 1);
  assert.equal(recs[0].error, null);
  assert.equal(recs[0].status_title, 'Case Was Approved');
});

test('403 check that passes by itself and reloads into the form needs nobody', async () => {
  let served = 0;
  const autoPass = '<html><head><title>Just a moment...</title></head><body></body>' +
    '<script>setTimeout(() => location.reload(), 300);</script></html>';
  const recs = await checkReceipts(['IOE0000000000'], {
    ...base,
    _waitWhenHeadless: true,
    pollMs: 100,
    waitForPersonMs: 5000,
    timeoutMs: 10000,
    notify: () => assert.fail('should not need a person'),
    openContext: routedLauncher(() => (served++ === 0 ? html(autoPass, 403) : html(fixture('app.html')))),
  });
  assert.equal(recs[0].error, null);
});
