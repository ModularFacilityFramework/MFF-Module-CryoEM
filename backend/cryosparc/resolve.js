// Following a path on disc without looking at what must not be looked at. Used
// by the disc worker's tasks (worker.js, ../folders/check.js).
const fs = require('fs');
const path = require('path').posix;
const { withinAny } = require('./paths');

const MAX_HOPS = 40;

// Follows a path the way the system would, one step at a time, so that nothing
// excluded or unavailable is ever looked at. `via` collects every link passed
// through on the way: removing a folder that holds one of them breaks the path.
function makeResolver({ exclude, away }) {
  const seen = new Map();
  function look(file) {
    let entry = seen.get(file);
    if (entry) return entry;
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) entry = { link: fs.readlinkSync(file) };
      else entry = { dir: stat.isDirectory() };
    } catch (err) {
      entry = { error: err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'missing' : 'unchecked' };
    }
    if (seen.size < 200000) seen.set(file, entry);
    return entry;
  }
  return function resolve(start) {
    let rest = start.split('/').filter(Boolean);
    let current = '/';
    let isDir = true;
    let hops = 0;
    const via = [];
    const stop = (status, next) => ({ status, path: path.join(next, ...rest), isDir: false, via });
    while (rest.length) {
      const part = rest.shift();
      if (part === '.') continue;
      if (part === '..') { current = path.dirname(current); isDir = true; continue; }
      const next = path.join(current, part);
      if (withinAny(next, exclude) || withinAny(next, away)) return stop('unchecked', next);
      const entry = look(next);
      if (entry.error) return stop(entry.error, next);
      if (entry.link !== undefined) {
        hops += 1;
        if (hops > MAX_HOPS) return stop('missing', next);
        via.push(next);
        if (entry.link.startsWith('/')) current = '/';
        rest = [...entry.link.split('/').filter(Boolean), ...rest];
        continue;
      }
      current = next;
      isDir = entry.dir;
    }
    return { status: 'ok', path: current, isDir, via };
  };
}

module.exports = { makeResolver };
