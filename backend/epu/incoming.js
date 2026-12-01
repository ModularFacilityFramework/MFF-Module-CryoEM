// The disc task of the EPU tab, run in the disc worker (../cryosparc/worker.js):
// the folders directly inside a place, where EPU sessions arrive. It reads names
// and modified times only; nothing is written, nothing deeper is opened.
const fs = require('fs');
const path = require('path').posix;
const { makeResolver } = require('../cryosparc/resolve');

const MAX_FOLDERS = 5000;
const LISTING_MS = 20 * 1000;

const errorText = err => `${err.code || err.message}`.trim();

// the session folders of one place: { checked, items: [{ name, modifiedAt }],
// cut, unreadable }. `checked: false` when the place cannot be looked at now
function listIncoming({ place, away = [] }) {
  const at = makeResolver({ away })(place);
  if (at.status === 'unchecked') return { checked: false, why: 'its disc is not available' };
  if (at.status !== 'ok' || !at.isDir || at.via.length) return { checked: false, why: 'it is not a plain folder now' };
  let names;
  try {
    names = fs.readdirSync(at.path);
  } catch (err) {
    return { checked: false, why: errorText(err) };
  }
  const deadline = Date.now() + LISTING_MS;
  const items = [];
  let unreadable = 0;
  let cut = false;
  for (const name of names.sort()) {
    if (items.length >= MAX_FOLDERS || Date.now() > deadline) { cut = true; break; }
    try {
      const stat = fs.lstatSync(path.join(at.path, name));
      // links and files are not sessions
      if (stat.isDirectory()) items.push({ name, modifiedAt: Math.round(stat.mtimeMs) });
    } catch (err) {
      unreadable += 1;
    }
  }
  return { checked: true, items, cut, unreadable };
}

module.exports = { listIncoming };
