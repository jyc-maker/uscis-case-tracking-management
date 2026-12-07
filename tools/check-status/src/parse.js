'use strict';

const MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december',
];
const DATE_SRC = '(January|February|March|April|May|June|July|August|September|October|November|December)\\s+(\\d{1,2}),\\s*(\\d{4})';

function toIsoDate(month, day, year) {
  const m = MONTHS.indexOf(month.toLowerCase()) + 1;
  if (!m) return null;
  return `${year}-${String(m).padStart(2, '0')}-${String(Number(day)).padStart(2, '0')}`;
}

/**
 * Date the status refers to. USCIS writes "As of March 3, 2026, ..." or
 * "On March 3, 2026, we ...". Falls back to the first date in the text.
 */
function parseAsOfDate(text) {
  if (!text) return null;
  const preferred = new RegExp(`\\b(?:As of|On)\\s+${DATE_SRC}`, 'i').exec(text);
  const m = preferred || new RegExp(DATE_SRC, 'i').exec(text);
  if (!m) return null;
  return toIsoDate(m[1], m[2], m[3]);
}

/**
 * "your Form I-526E, Immigrant Petition by Regional Center Investor, Receipt Number ..."
 * -> { form_type: 'I-526E', form_name: 'Immigrant Petition by Regional Center Investor' }
 */
function parseForm(text) {
  if (!text) return { form_type: null, form_name: null };
  const full = /\bForm\s+([A-Z]{1,2}-\d{1,4}[A-Z]{0,3})\s*,\s*(.+?)\s*,\s*Receipt Number\b/.exec(text);
  if (full) return { form_type: full[1], form_name: full[2].trim() || null };
  const typeOnly = /\bForm\s+([A-Z]{1,2}-\d{1,4}[A-Z]{0,3})\b/.exec(text);
  return { form_type: typeOnly ? typeOnly[1] : null, form_name: null };
}

function cleanText(s) {
  if (s == null) return null;
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t || null;
}

/** Build the output record from what was read on the page. */
function buildRecord({ receipt, title = null, detail = null, error = null, checkedAt = new Date() }) {
  const status_detail = cleanText(detail);
  const { form_type, form_name } = parseForm(status_detail);
  return {
    receipt_number: receipt,
    status_title: cleanText(title),
    status_detail,
    as_of_date: parseAsOfDate(status_detail),
    form_type,
    form_name,
    checked_at: (checkedAt instanceof Date ? checkedAt : new Date(checkedAt)).toISOString(),
    error: error || null,
  };
}

/** "IOE0000000000 | I-526E | USCIS Is currently Processing the Case | as of 2026-03-03" */
function summaryLine(rec) {
  if (rec.error) return `${rec.receipt_number || '(empty)'} | ERROR: ${rec.error}`;
  const parts = [rec.receipt_number, rec.form_type || '?', rec.status_title || '?'];
  if (rec.as_of_date) parts.push(`as of ${rec.as_of_date}`);
  return parts.join(' | ');
}

module.exports = { parseAsOfDate, parseForm, buildRecord, summaryLine, cleanText };
