// Why some exposures of a CTF or motion correction job failed: raw numbers for
// the AI module, which applies its own limits. It reads the job's result files,
// its log and, when asked, some raw movies. Nothing is written or queued.
//
//   dir     the project's folder
//   ctf     { uid, outputs } of the CTF job, or null
//   motion  { uid, outputs } of the motion correction job, or null
//   movies  true: also look into raw movies
//   io      { read(rel), readImage(rel), linkTargets(rels) -> Map, movieNumbers(rels) }
//           movieNumbers follows the project's links to the raw files and gives
//           one { stats } or { error } for each
// -> { ctf, motion, positions, movies, problems }
//
// Exposures are named by their movie's file name; no path leaves.
const { randomInt } = require('crypto');
const posix = require('path').posix;
const { readNpy, readArray } = require('../training/npy');
const { readMrc } = require('../training/images');
const { hideServer } = require('./scrub');

const IN_PROJECT = /^J\d{1,9}\/[^\0]{1,1000}$/;
const MAX_NAMES = 200;
const MAX_LISTED = 50;
const MAX_IMAGES = 20;
const MAX_MOVIES = 12;
const SAMPLE = 50;
const MAX_GROUPS = 10;
const MAX_TEXTS = 20;
const LOG_TAIL = 32 * 1024 * 1024;
const WARNING = /overflow encountered|invalid value encountered|RuntimeWarning/;

const inProject = rel => typeof rel === 'string' && IN_PROJECT.test(rel) && !rel.split('/').includes('..');
const nameOf = rel => (rel ? posix.basename(String(rel)) : null);
const round = (v, places = 2) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(places)) : null);

const FIELDS = [
  'movie_blob/path', 'micrograph_blob/path', 'micrograph_blob/vmin', 'micrograph_blob/vmax',
  'micrograph_blob_non_dw/path', 'micrograph_blob_non_dw/vmin', 'micrograph_blob_non_dw/vmax', 'rigid_motion/path'
];

// one output of a job as { uid -> { field: value } }, from all its .cs files
function rowsOf(job, output, read, problems) {
  const rows = new Map();
  const files = (((job && job.outputs) || {})[output] || {}).metafiles || [];
  for (const file of files.filter(f => inProject(f) && f.endsWith('.cs'))) {
    try {
      const cs = readNpy(read(file));
      if (!cs.has('uid')) continue;
      const uids = cs.column('uid').map(String);
      const columns = FIELDS.filter(cs.has).map(name => [name, cs.column(name)]);
      uids.forEach((uid, r) => {
        const row = rows.get(uid) || { uid };
        for (const [name, column] of columns) if (row[name] === undefined) row[name] = column[r];
        rows.set(uid, row);
      });
    } catch (err) {
      problems.push(`${nameOf(file)} could not be read: ${hideServer(err.message)}`);
    }
  }
  return rows;
}

const nameOfRow = row => nameOf(row['movie_blob/path'] || row['micrograph_blob_non_dw/path'] || row['micrograph_blob/path']) || row.uid;
const imageOf = row => row['micrograph_blob_non_dw/path'] || row['micrograph_blob/path'] || '';
function isBlank(row) {
  const blob = row['micrograph_blob_non_dw/vmin'] !== undefined ? 'micrograph_blob_non_dw' : 'micrograph_blob';
  return row[`${blob}/vmin`] === 0 && row[`${blob}/vmax`] === 0;
}

// cryoSPARC writes job.json with Python's Infinity and NaN, which are not JSON:
// outside a text they are read as null
const pythonJson = text => JSON.parse(text.replace(/("(?:[^"\\]|\\.)*")|-?\bInfinity\b|\bNaN\b/g, (all, quoted) => quoted || 'null'));

function jobJson(uid, read, problems) {
  try {
    return pythonJson(read(`${uid}/job.json`).toString('utf8'));
  } catch (err) {
    problems.push(`The record of ${uid} could not be read from its folder.`);
    return null;
  }
}

// the error a traceback ends in; else its first line
function errorLine(message) {
  const lines = String(message).split('\n').map(l => l.trim()).filter(Boolean);
  const raised = lines.filter(l => /^[A-Za-z_][\w.]*(Error|Exception|Interrupt|Exit)\b/.test(l)).pop();
  return hideServer(raised || lines[0] || '').slice(0, 300);
}

const counted = (texts, most = MAX_TEXTS) => {
  const counts = new Map();
  for (const text of texts) counts.set(text, (counts.get(text) || 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, most);
};

const errorsOf = record => ((record && record.errors_run) || [])
  .map(e => (e && (e.message || e.warning)) || '').filter(m => typeof m === 'string' && m.trim());

function logWarnings(uid, read, problems) {
  let text;
  try {
    text = read(`${uid}/job.log`).subarray(-LOG_TAIL).toString('utf8');
  } catch (err) {
    problems.push(`The log of ${uid} could not be read.`);
    return [];
  }
  const lines = text.split('\n').filter(l => WARNING.test(l))
    // a file is named without its folder
    .map(l => hideServer(l.trim().replace(/(?:\/[^\s/:"']+)*\/([^\s/:"']+)/g, '$1')
      // "file.py:12" would read as an address and be hidden
      .replace(/(\.py):\d+/g, '$1')).slice(0, 300));
  return counted(lines).map(([line, count]) => ({ text: line, count }));
}

// a random `count` of a list, in the list's order
function sample(list, count) {
  const picks = list.map((_, i) => i);
  for (let i = 0; i < Math.min(count, picks.length); i += 1) {
    const j = i + randomInt(picks.length - i);
    [picks[i], picks[j]] = [picks[j], picks[i]];
  }
  return picks.slice(0, count).sort((a, b) => a - b).map(i => list[i]);
}

// the shifts over the frames of one rigid trajectory: { frames, maxShiftPx, medianShiftPx }
function shiftsOf(rel, read) {
  const { shape, values } = readArray(read(rel));
  if (shape[shape.length - 1] !== 2 || !values.length) throw new Error('not a list of x, y shifts');
  const shifts = [];
  for (let i = 0; i < values.length; i += 2) shifts.push(Math.hypot(values[i], values[i + 1]));
  const sorted = shifts.sort((a, b) => (Number.isNaN(a) ? 1 : Number.isNaN(b) ? -1 : a - b));
  const half = Math.floor(sorted.length / 2);
  return {
    frames: sorted.length,
    // null: a shift that is not a finite number
    maxShiftPx: round(sorted[sorted.length - 1]),
    medianShiftPx: round(sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2)
  };
}

function trajectories(bad, good, read, problems) {
  let unread = 0;
  const of = row => {
    try {
      if (!inProject(row['rigid_motion/path'])) throw new Error('none');
      return shiftsOf(row['rigid_motion/path'], read);
    } catch (err) {
      unread += 1;
      return null;
    }
  };
  const listed = bad.slice(0, MAX_LISTED).map(row => {
    const s = of(row);
    return s ? { name: nameOfRow(row), ...s } : null;
  }).filter(Boolean);
  const maxima = sample(good, SAMPLE).map(of).map(s => s && s.maxShiftPx).filter(v => typeof v === 'number').sort((a, b) => a - b);
  if (unread) problems.push(`The trajectory of ${unread} exposure${unread === 1 ? '' : 's'} could not be read.`);
  const at = part => (maxima.length ? maxima[Math.ceil(part * maxima.length) - 1] : null);
  return {
    listed,
    goodSample: { n: maxima.length, maxShiftPx: at(1), p95MaxShiftPx: at(0.95), medianMaxShiftPx: at(0.5) }
  };
}

function imageCheck(bad, readImage, problems) {
  return bad.slice(0, MAX_IMAGES).map(row => {
    const file = imageOf(row);
    try {
      if (!inProject(file)) throw new Error('no image');
      const stack = readMrc(readImage(file));
      const pixels = stack.slice(0);
      let max = -Infinity;
      let allZero = true;
      for (let i = 0; i < pixels.length; i += 1) {
        if (pixels[i] > max) max = pixels[i];
        if (pixels[i] !== 0) allZero = false;
      }
      return { name: nameOfRow(row), allZero, max: round(max, 4) };
    } catch (err) {
      problems.push(`The image of ${nameOfRow(row)} could not be read.`);
      return null;
    }
  }).filter(Boolean);
}

// failed against all, by EPU acquisition position and by grid square
async function positions(rows, failed, linkTargets) {
  const targets = await linkTargets(rows.map(row => row['movie_blob/path']));
  const tally = keyOf => {
    const groups = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      if (!key) continue;
      const group = groups.get(key) || { key, failed: 0, total: 0 };
      group.total += 1;
      if (failed.has(row.uid)) group.failed += 1;
      groups.set(key, group);
    }
    const sorted = [...groups.values()].sort((a, b) => b.failed - a.failed || b.total - a.total || a.key.localeCompare(b.key, 'en', { numeric: true }));
    return [sorted.slice(0, MAX_GROUPS), sorted.length];
  };
  const found = (re, text) => { const m = re.exec(text || ''); return m ? m[0] : null; };
  const [groups, groupCount] = tally(row => {
    const id = /FoilHole_\d+_(Data_\d+)_/.exec(row['movie_blob/path'] || imageOf(row));
    return id ? id[1] : null;
  });
  // the grid square is the folder the raw movie is linked from
  const [gridSquares, gridSquareCount] = tally(row => found(/GridSquare_\d+/, targets.get(row['movie_blob/path'])) ||
    found(/GridSquare_\d+/, row['movie_blob/path']));
  return { groups, groupCount, gridSquares, gridSquareCount };
}

async function rawMovies(bad, good, movieNumbers, problems) {
  const chosen = bad.slice(0, MAX_MOVIES);
  const list = [...chosen.map(row => [row, true]), ...sample(good, chosen.length).map(row => [row, false])];
  const read = await movieNumbers(list.map(([row]) => row['movie_blob/path']));
  const why = [];
  const done = list.map(([row, isBad], i) => {
    const { stats, error } = read[i];
    if (!stats) why.push(hideServer(error));
    return stats ? { name: nameOfRow(row), bad: isBad, ...stats } : null;
  }).filter(Boolean);
  for (const [text, count] of counted(why, 5)) problems.push(`${count} raw movie${count === 1 ? ' was' : 's were'} not read: ${text}`);
  return done;
}

async function exposureFailures({ ctf, motion, movies }, io) {
  const problems = [];
  const failed = new Set();
  let ctfAnswer = null;
  let ctfRows = new Map();
  if (ctf) {
    const record = jobJson(ctf.uid, io.read, problems);
    const messages = errorsOf(record);
    const ok = rowsOf(ctf, 'exposures', io.read, problems);
    ctfRows = rowsOf(ctf, 'exposures_incomplete', io.read, problems);
    for (const uid of ctfRows.keys()) failed.add(uid);
    ctfAnswer = {
      errors: { count: messages.length, distinct: counted(messages.map(errorLine)).map(([message, count]) => ({ message, count })) },
      ok: ok.size,
      failed: ctfRows.size,
      failedNames: [...ctfRows.values()].slice(0, MAX_NAMES).map(nameOfRow)
    };
  }

  let motionAnswer = null;
  let rows = [];
  if (motion) {
    const record = jobJson(motion.uid, io.read, problems);
    const all = rowsOf(motion, 'micrographs', io.read, problems);
    const incomplete = rowsOf(motion, 'micrographs_incomplete', io.read, problems);
    for (const [uid, row] of incomplete) {
      all.set(uid, { ...row, ...all.get(uid) });
      failed.add(uid);
    }
    rows = [...all.values()];
    const blank = rows.filter(isBlank);
    for (const row of blank) failed.add(row.uid);
    const bad = rows.filter(row => failed.has(row.uid));
    const good = rows.filter(row => !failed.has(row.uid));
    motionAnswer = {
      errorCount: errorsOf(record).length,
      micrographs: rows.length,
      blank: { count: blank.length, names: blank.slice(0, MAX_NAMES).map(nameOfRow) },
      imageCheck: imageCheck(bad, io.readImage, problems),
      trajectories: trajectories(bad, good, io.read, problems),
      logWarnings: logWarnings(motion.uid, io.read, problems)
    };
  }

  // without a motion job there are only the CTF job's exposures to group
  const where = rows.length ? rows : [...rowsOf(ctf, 'exposures', io.read, []).values(), ...ctfRows.values()];
  let looked = null;
  if (movies) {
    const bad = where.filter(row => failed.has(row.uid) && inProject(row['movie_blob/path']));
    const good = where.filter(row => !failed.has(row.uid) && inProject(row['movie_blob/path']));
    looked = await rawMovies(bad, good, io.movieNumbers, problems);
  }
  return {
    ctf: ctfAnswer,
    motion: motionAnswer,
    positions: await positions(where, failed, io.linkTargets),
    movies: looked,
    problems
  };
}

module.exports = { exposureFailures, errorLine, pythonJson };
