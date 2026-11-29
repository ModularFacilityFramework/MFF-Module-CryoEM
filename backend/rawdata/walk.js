// The disc tasks of the Raw data tab and of "Add folder", run in the disc
// worker (../cryosparc/worker.js).
//
// Raw data is only ever read, and only this far: folders are listed and each
// entry's own size and date are asked for. No file is opened, no link is
// followed, nothing in an excluded place is looked at. There is no call here
// that writes, moves or deletes.
const fs = require('fs');
const path = require('path').posix;
const { withinAny, isWithin } = require('../cryosparc/paths');
const { makeResolver } = require('../cryosparc/resolve');

// A folder changed this recently is listed again next time: some file servers
// keep dates to the second, and a file added within that second would be missed.
const SETTLED_MS = 10 * 60 * 1000;
const YEAR = /^(19[89]\d|20\d\d)$/;

const errorText = err => `${err.code || err.message}`.trim();

// A directory reached by real folders only: no link anywhere on the way.
function realDirectory(resolve, target) {
  const at = resolve(target);
  if (at.status === 'unchecked') return 'unchecked';
  if (at.via.length) return 'link';
  if (at.status !== 'ok') return 'missing';
  return at.isDir ? 'ok' : 'not a folder';
}

// the names in a directory; names that are not readable text are counted apart,
// since they cannot be asked about again by name
function namesIn(dir) {
  const names = [];
  let bad = 0;
  for (const raw of fs.readdirSync(dir, { encoding: 'buffer' })) {
    const name = raw.toString('utf8');
    if (Buffer.from(name, 'utf8').equals(raw)) names.push(name);
    else bad += 1;
  }
  return { names, bad };
}

// "Add folder": is the path a real folder, and where does it lead?
function checkFolder({ folder, exclude }) {
  const at = makeResolver({ exclude, away: [] })(folder);
  if (at.status === 'unchecked') return { checked: false };
  if (at.status !== 'ok') return { checked: true, exists: false };
  const result = { checked: true, exists: true, isDir: at.isDir, realPath: at.path, throughLink: at.via.length > 0 };
  if (at.isDir && !at.via.length) {
    try {
      result.empty = fs.readdirSync(at.path).length === 0;
    } catch (err) {
      return { checked: false, error: errorText(err) };
    }
  }
  return result;
}

// One folder of dataset folders: { ok, error, folders, years, loose }
function container(dir, { wantYears, exclude, mountPoints }) {
  let listing;
  const out = { ok: true, error: '', folders: [], years: [], loose: 0, hidden: 0, otherDiscs: [] };
  try {
    listing = namesIn(dir);
  } catch (err) {
    return { ...out, ok: false, error: errorText(err) };
  }
  if (listing.bad) out.error = `${listing.bad} name(s) are not readable text`;
  for (const name of listing.names) {
    const child = path.join(dir, name);
    if (withinAny(child, exclude)) continue;
    let stat;
    try {
      stat = fs.lstatSync(child);
    } catch (err) {
      if (err.code === 'ENOENT') continue;
      return { ...out, ok: false, error: errorText(err) };
    }
    if (!stat.isDirectory()) { out.loose += 1; continue; }
    if (name.startsWith('.')) { out.hidden += 1; continue; }
    if (mountPoints.includes(child)) { out.otherDiscs.push(name); continue; }
    if (wantYears && YEAR.test(name)) out.years.push(name);
    else out.folders.push(name);
  }
  return out;
}

// The top two levels of a data folder: its year folders and the dataset folders
// in them. A data folder that is itself a year folder holds datasets directly.
// Anything else at the top is listed as a dataset with no year.
function containers({ folder, exclude, mountPoints }) {
  const resolve = makeResolver({ exclude, away: [] });
  const state = realDirectory(resolve, folder);
  if (state !== 'ok') return { ok: false, error: state === 'missing' ? 'The folder is not there.' : `The folder cannot be used: ${state}.` };
  const isYear = YEAR.test(path.basename(folder));
  const top = container(folder, { wantYears: !isYear, exclude, mountPoints });
  if (!top.ok) return { ok: false, error: `The folder could not be listed (${top.error}).` };
  const list = [{ rel: '', year: isYear ? Number(path.basename(folder)) : null, ...top }];
  for (const year of top.years) {
    list.push({ rel: year, year: Number(year), ...container(path.join(folder, year), { wantYears: false, exclude, mountPoints }) });
  }
  return { ok: true, containers: list };
}

// What is in some directories of one dataset.
//   queue    [{ key, rel, mtime }]: rel from the dataset folder ('' itself),
//            mtime the date it had when last listed, or null
//   full     list even the directories whose date has not changed
//   loose    only the files directly in the folder (its folders are datasets)
// Stops after about maxEntries entries or at the deadline; `done` tells how many
// of the queue were dealt with (at least one).
function walk({ root, queue, full, loose, exclude, mountPoints, maxEntries, deadline, now }) {
  const resolve = makeResolver({ exclude, away: [] });
  const rootState = realDirectory(resolve, root);
  if (rootState !== 'ok') return { rootState, results: [], done: 0 };
  const results = [];
  let entries = 0;
  let done = 0;
  for (const item of queue) {
    if (done && (entries >= maxEntries || Date.now() > deadline)) break;
    done += 1;
    const dir = item.rel ? path.join(root, item.rel) : root;
    const out = { key: item.key };
    results.push(out);
    if (!isWithin(dir, root) || withinAny(dir, exclude)) { out.status = 'excluded'; continue; }
    const state = realDirectory(resolve, dir);
    if (state !== 'ok') { out.status = state === 'missing' ? 'missing' : 'unreadable'; out.error = state; continue; }
    try {
      // the date from before the listing: a later change gives another one
      const own = fs.lstatSync(dir, { bigint: true });
      const mtime = String(own.mtimeNs);
      out.changed = Number(own.mtimeNs / 1000000n);
      if (!full && item.mtime && item.mtime === mtime) {
        out.status = 'unchanged';
        entries += 1;
        continue;
      }
      const listing = namesIn(dir);
      const files = [];
      const dirs = [];
      const skipped = [];
      let moved = false;
      for (const name of listing.names) {
        const file = path.join(dir, name);
        if (withinAny(file, exclude)) { skipped.push([name, 'a place MFF must not touch']); continue; }
        let stat;
        try {
          stat = fs.lstatSync(file);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
          moved = true;
          continue;
        }
        entries += 1;
        if (stat.isDirectory()) {
          if (loose) continue;
          if (mountPoints.includes(file)) skipped.push([name, 'another disc is mounted there']);
          else dirs.push([name, Math.floor(stat.mtimeMs)]);
        } else {
          // a link is recorded as itself: what it points to is never asked for
          files.push([name, stat.size, Math.floor(stat.mtimeMs), stat.isSymbolicLink() ? 1 : 0]);
        }
      }
      out.status = 'listed';
      out.files = files;
      out.dirs = dirs;
      out.skipped = skipped;
      out.badNames = listing.bad;
      const settled = now - out.changed > SETTLED_MS;
      out.mtime = settled && !moved && !listing.bad && !skipped.length ? mtime : null;
    } catch (err) {
      out.status = 'unreadable';
      out.error = errorText(err);
      delete out.files;
    }
  }
  return { rootState, results, done };
}

module.exports = { checkFolder, containers, walk, YEAR, SETTLED_MS };
