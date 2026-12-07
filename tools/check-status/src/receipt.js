'use strict';

// A USCIS receipt number is 3 letters followed by 10 digits, e.g. EAC1234567890.
const RECEIPT_RE = /^[A-Z]{3}\d{10}$/;

/** Uppercase and strip spaces and dashes. */
function normalizeReceipt(raw) {
  return String(raw == null ? '' : raw).toUpperCase().replace(/[\s-]+/g, '');
}

/**
 * Returns { receipt, error }. error is null when the receipt is well formed.
 */
function validateReceipt(raw) {
  const receipt = normalizeReceipt(raw);
  if (!receipt) return { receipt, error: 'invalid receipt number: empty' };
  if (!RECEIPT_RE.test(receipt)) {
    return {
      receipt,
      error: `invalid receipt number: expected 3 letters followed by 10 digits, got "${receipt}"`,
    };
  }
  return { receipt, error: null };
}

/** Parse a receipts file: one per line, commas also allowed, # starts a comment. */
function parseReceiptList(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*/, ''))
    .flatMap((line) => line.split(','))
    .map((s) => s.trim())
    .filter(Boolean);
}

module.exports = { normalizeReceipt, validateReceipt, parseReceiptList, RECEIPT_RE };
