#!/usr/bin/env node
'use strict';

const fs = require('fs');
const { checkReceipts, DEFAULTS, DEFAULT_PROFILE_DIR } = require('../src/checker');
const { parseReceiptList } = require('../src/receipt');
const { summaryLine } = require('../src/parse');
const { DEFAULT_HISTORY, loadHistory, saveHistory, applyHistory } = require('../src/history');

const USAGE = `Usage: check-status [options] <receipt> [<receipt> ...]
       check-status [options] --file receipts.txt

Looks up each USCIS receipt number on the public Case Status Online page
(https://egov.uscis.gov/), one at a time, and prints a summary line plus JSON.

Options:
  -f, --file <path>       Read receipt numbers from a file (one per line, # comments ok)
      --history [path]    Compare with and update a local history file
                          (default path: ${DEFAULT_HISTORY})
      --changed-only      Report only receipts whose status title or as-of date
                          changed since the last check (implies --history).
                          Errors are always reported.
      --delay <seconds>   Pause between lookups (default 5, plus up to 2 random)
      --timeout <seconds> Page load and result wait (default 30)
      --format <fmt>      both | summary | json   (default both)
      --browser <name>    msedge | chrome | chromium  (default ${DEFAULTS.browser});
                          msedge and chrome use the copy installed on this computer
      --profile <dir>     Saved browser profile (default ${DEFAULT_PROFILE_DIR})
      --wait-minutes <n>  If USCIS shows a security check, bring the window forward,
                          notify, and wait up to n minutes for a person to complete
                          it (default 10; 0 = stop at once). The tool never clicks it.
      --headless          No visible window (a security check then stops the run)
  -h, --help              Show this help

Exit codes: 0 all lookups succeeded, 1 at least one record has an error, 2 bad usage.`;

function parseArgs(argv) {
  const o = { receipts: [], file: null, history: null, changedOnly: false, delay: 5, timeout: 30, format: 'both', headless: false, browser: DEFAULTS.browser, profile: DEFAULT_PROFILE_DIR, waitMinutes: 10 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    switch (a) {
      case '-h': case '--help': o.help = true; break;
      case '-f': case '--file': o.file = next(); break;
      case '--history':
        o.history = argv[i + 1] && !argv[i + 1].startsWith('-') && /[\\/.]/.test(argv[i + 1]) ? argv[++i] : DEFAULT_HISTORY;
        break;
      case '--changed-only': o.changedOnly = true; break;
      case '--delay': o.delay = Number(next()); break;
      case '--timeout': o.timeout = Number(next()); break;
      case '--format': o.format = next(); break;
      case '--headless': o.headless = true; break;
      case '--browser': o.browser = next(); break;
      case '--profile': o.profile = next(); break;
      case '--wait-minutes': o.waitMinutes = Number(next()); break;
      default:
        if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
        o.receipts.push(a);
    }
  }
  if (o.changedOnly && !o.history) o.history = DEFAULT_HISTORY;
  if (!['both', 'summary', 'json'].includes(o.format)) throw new Error(`--format must be both, summary or json`);
  if (!(o.delay >= 0)) throw new Error('--delay must be a number of seconds');
  if (!['msedge', 'chrome', 'chromium'].includes(o.browser)) throw new Error('--browser must be msedge, chrome or chromium');
  if (!(o.waitMinutes >= 0)) throw new Error('--wait-minutes must be 0 or more');
  if (!(o.timeout > 0)) throw new Error('--timeout must be a positive number of seconds');
  return o;
}

async function main() {
  let o;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`check-status: ${e.message}\n\n${USAGE}`);
    return 2;
  }
  if (o.help) {
    console.log(USAGE);
    return 0;
  }
  let receipts = o.receipts.slice();
  if (o.file) {
    try {
      receipts = receipts.concat(parseReceiptList(fs.readFileSync(o.file, 'utf8')));
    } catch (e) {
      console.error(`check-status: could not read ${o.file}: ${e.message}`);
      return 2;
    }
  }
  if (!receipts.length) {
    console.error(`check-status: no receipt numbers given\n\n${USAGE}`);
    return 2;
  }

  const showSummary = o.format !== 'json';
  const live = showSummary && !o.changedOnly;
  let records = await checkReceipts(receipts, {
    delayMs: o.delay * 1000,
    timeoutMs: o.timeout * 1000,
    headless: o.headless,
    browser: o.browser,
    profileDir: o.profile,
    waitForPersonMs: o.waitMinutes * 60000,
    // Print summary lines as results arrive in batch runs.
    onRecord: live ? (r) => console.log(summaryLine(r)) : undefined,
  });

  if (o.history) {
    const history = loadHistory(o.history);
    records = applyHistory(history, records);
    saveHistory(o.history, history);
  }
  const shown = o.changedOnly ? records.filter((r) => r.changed || r.error) : records;

  if (showSummary && !live) {
    for (const r of shown) console.log(summaryLine(r) + (r.changed ? ' | CHANGED' : ''));
    if (o.changedOnly && !shown.length) console.log('No status changes since the last check.');
  }
  if (o.format !== 'summary') {
    if (showSummary) console.log('');
    console.log(JSON.stringify(shown.length === 1 && receipts.length === 1 ? shown[0] : shown, null, 2));
  }
  return records.some((r) => r.error) ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(`check-status: ${e.stack || e.message}`);
    process.exit(1);
  }
);
