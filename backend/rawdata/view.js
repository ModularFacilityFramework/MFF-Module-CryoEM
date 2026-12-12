// What the Raw data tab is sent about a data folder and a dataset.
const { fieldsOf } = require('./fields');
const { KINDS } = require('./kinds');

const today = now => new Date(now).toISOString().slice(0, 10);

// how long after a "Rescan", or after a job ended, its job or its last rows may
// still be on their way
const ASKING_MS = 60 * 1000;
const ROWS_LATE_MS = 30 * 1000;

// whether a folder's scan job is unfinished, from what Nucleo last said of it
// (job: ../rawdata/scanJobs.js jobView). known false: no job could be looked up.
// true, false, or null for not known
function jobUnderWay(job, { known, now }) {
  if (!job) return known ? false : null;
  if (!job.finished) return true;
  return now - Date.parse(job.finishedAt) < ROWS_LATE_MS;
}

// state: what the table shows. "not_looked_at" (outside /home) and
// "disc_unavailable" say nothing about the folder itself: it may not be, or cannot be, looked at now. why: the reason
// for either. "scanning": the scanner has a scan of it open.
// A "Rescan" (mark: { run, askedAt }) holds until the scanner has started a
// later scan of this dataset: "rescan_waiting" while its folder's job may still
// get to it, then "not_rescanned". underWay: jobUnderWay() of that folder; with
// no job under way an open scan is one that was cut short ("unfinished").
function datasetView(dataset, { blockedWhy, awayWhy, now, mark = null, underWay = null }) {
  const waits = !!mark && dataset.run <= mark.run;
  const coming = underWay !== false || (!!mark && now - mark.askedAt < ASKING_MS);
  const unfinished = dataset.runOpen && !coming;
  let state = dataset.scanState;
  if (blockedWhy) state = 'not_looked_at';
  else if (awayWhy) state = 'disc_unavailable';
  else if (dataset.goneSince !== null) state = 'not_found';
  else if (waits) state = coming ? 'rescan_waiting' : 'not_rescanned';
  else if (unfinished) state = 'incomplete';
  else if (dataset.runOpen) state = 'scanning';
  return {
    id: dataset.id,
    folderId: dataset.folderId,
    path: dataset.path,
    // the full folder name, always shown
    name: dataset.name,
    loose: dataset.loose,
    ...fieldsOf(dataset, today(now)),
    state,
    why: blockedWhy || awayWhy || '',
    // when the rescan it still waits for was asked for, else null
    rescanAskedAt: waits ? mark.askedAt : null,
    unfinishedScan: unfinished,
    // a scan of it is open now, whether or not it also waits for a later one
    scanOpen: dataset.runOpen && !unfinished,
    scanState: dataset.scanState,
    scannedAt: dataset.scannedAt,
    scanSeconds: dataset.scanSeconds,
    goneSince: dataset.goneSince,
    files: dataset.files,
    links: dataset.links,
    bytes: dataset.bytes,
    dirs: dataset.dirs,
    goneFiles: dataset.goneFiles,
    kinds: dataset.kinds,
    problems: dataset.problems
  };
}

// the commonest extensions no rule knows, over the datasets given
function unknownExtensions(datasets, limit = 20) {
  const sums = new Map();
  for (const dataset of datasets) {
    for (const [ext, count] of dataset.unknownExt) sums.set(ext, (sums.get(ext) || 0) + count);
  }
  return [...sums].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([ext, files]) => ({ ext, files }));
}

// the movie files of a dataset still there (the scan's "movie" totals); null
// before its first scan
const movieCount = dataset => {
  if (dataset.files === null || dataset.files === undefined) return null;
  const movie = dataset.kinds && dataset.kinds.movie;
  return Array.isArray(movie) ? Number(movie[0]) || 0 : 0;
};

const kindList = () => KINDS.map(k => ({ code: k.code, key: k.key, label: k.label }));

module.exports = { datasetView, jobUnderWay, unknownExtensions, kindList, movieCount, ASKING_MS, ROWS_LATE_MS };
