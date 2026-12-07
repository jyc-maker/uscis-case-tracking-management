'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');

const DEFAULT_HISTORY = path.join(os.homedir(), '.uscis-status', 'history.json');

function loadHistory(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`could not read history file ${file}: ${e.message}`);
  }
}

function saveHistory(file, history) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(history, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** A status changed when its title or as-of date differs from the last good check. */
function hasChanged(prev, cur) {
  if (cur.error) return false;
  if (!prev) return true;
  return prev.status_title !== cur.status_title || prev.as_of_date !== cur.as_of_date;
}

/**
 * Compare records with history and update it. Records with an error never
 * overwrite the last good result. Returns records with `changed` and
 * `previous_title` / `previous_as_of_date` added.
 */
function applyHistory(history, records) {
  return records.map((rec) => {
    const prev = history[rec.receipt_number];
    const changed = hasChanged(prev, rec);
    if (!rec.error) history[rec.receipt_number] = rec;
    return {
      ...rec,
      changed,
      previous_title: prev ? prev.status_title : null,
      previous_as_of_date: prev ? prev.as_of_date : null,
    };
  });
}

module.exports = { DEFAULT_HISTORY, loadHistory, saveHistory, hasChanged, applyHistory };
