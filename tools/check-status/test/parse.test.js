'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeReceipt, validateReceipt, parseReceiptList } = require('../src/receipt');
const { parseAsOfDate, parseForm, buildRecord, summaryLine } = require('../src/parse');
const { applyHistory, hasChanged } = require('../src/history');

const DETAIL =
  'As of March 3, 2026, USCIS is still processing your Form I-526E, Immigrant Petition by Regional Center Investor, Receipt Number IOE0000000000. We do not currently need anything from you.';

test('normalizes and validates receipt numbers', () => {
  assert.equal(normalizeReceipt(' ioe-000 000 0000 '), 'IOE0000000000');
  assert.equal(validateReceipt('eac-123-456-7890').error, null);
  assert.equal(validateReceipt('EAC1234567890').error, null);
  assert.match(validateReceipt('').error, /empty/);
  assert.match(validateReceipt('EA1234567890').error, /3 letters followed by 10 digits/);
  assert.match(validateReceipt('EAC123456789X').error, /3 letters/);
});

test('reads a receipts file', () => {
  assert.deepEqual(parseReceiptList('IOE0000000000\n# comment\nEAC0000000001, WAC0000000002\n\n'), [
    'IOE0000000000', 'EAC0000000001', 'WAC0000000002',
  ]);
});

test('parses as-of date and form', () => {
  assert.equal(parseAsOfDate(DETAIL), '2026-03-03');
  assert.equal(parseAsOfDate('On November 20, 2026, we approved your Form I-765'), '2026-11-20');
  assert.equal(parseAsOfDate('No date here'), null);
  assert.deepEqual(parseForm(DETAIL), {
    form_type: 'I-526E',
    form_name: 'Immigrant Petition by Regional Center Investor',
  });
  assert.deepEqual(parseForm('We received your Form I-130 today.'), { form_type: 'I-130', form_name: null });
  assert.deepEqual(parseForm('nothing'), { form_type: null, form_name: null });
});

test('builds the record and summary line', () => {
  const rec = buildRecord({
    receipt: 'IOE0000000000',
    title: ' USCIS Is currently Processing the Case ',
    detail: DETAIL,
    checkedAt: new Date('2026-12-07T20:00:00Z'),
  });
  assert.deepEqual(rec, {
    receipt_number: 'IOE0000000000',
    status_title: 'USCIS Is currently Processing the Case',
    status_detail: DETAIL,
    as_of_date: '2026-03-03',
    form_type: 'I-526E',
    form_name: 'Immigrant Petition by Regional Center Investor',
    checked_at: '2026-12-07T20:00:00.000Z',
    error: null,
  });
  assert.equal(summaryLine(rec), 'IOE0000000000 | I-526E | USCIS Is currently Processing the Case | as of 2026-03-03');
  const bad = buildRecord({ receipt: 'X', error: 'invalid receipt number' });
  assert.equal(bad.status_detail, null);
  assert.equal(summaryLine(bad), 'X | ERROR: invalid receipt number');
});

test('history flags changes and keeps the last good result', () => {
  const a = buildRecord({ receipt: 'IOE0000000000', title: 'Case Was Received', detail: 'On January 2, 2026, we received your Form I-130, Petition for Alien Relative, Receipt Number IOE0000000000.' });
  const history = {};
  let [r] = applyHistory(history, [a]);
  assert.equal(r.changed, true);
  [r] = applyHistory(history, [{ ...a }]);
  assert.equal(r.changed, false);
  const err = buildRecord({ receipt: 'IOE0000000000', error: 'timed out' });
  [r] = applyHistory(history, [err]);
  assert.equal(r.changed, false);
  assert.equal(history.IOE0000000000.status_title, 'Case Was Received');
  const b = { ...a, status_title: 'Case Was Approved' };
  [r] = applyHistory(history, [b]);
  assert.equal(r.changed, true);
  assert.equal(r.previous_title, 'Case Was Received');
  assert.equal(hasChanged(b, { ...b, as_of_date: '2026-02-01' }), true);
});
