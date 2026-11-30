// The disc task of "Add folder" and of allowing a place, run in the disc worker
// (../cryosparc/worker.js): is the path a real folder, and where does it lead?
// It reads only: nothing in an excluded place is looked at, no link is followed
// into one, and nothing is written.
const fs = require('fs');
const { makeResolver } = require('../cryosparc/resolve');

function checkFolder({ folder, exclude }) {
  const at = makeResolver({ exclude, away: [] })(folder);
  if (at.status === 'unchecked') return { checked: false };
  if (at.status !== 'ok') return { checked: true, exists: false };
  const result = { checked: true, exists: true, isDir: at.isDir, realPath: at.path, throughLink: at.via.length > 0 };
  if (at.isDir && !at.via.length) {
    try {
      result.empty = fs.readdirSync(at.path).length === 0;
    } catch (err) {
      return { checked: false, error: `${err.code || err.message}`.trim() };
    }
  }
  return result;
}

module.exports = { checkFolder };
