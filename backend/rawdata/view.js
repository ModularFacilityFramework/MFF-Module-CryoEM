// What the Raw data tab is sent about a data folder and a dataset.
const { fieldsOf } = require('./fields');
const { KINDS } = require('./kinds');

const today = now => new Date(now).toISOString().slice(0, 10);

// state: what the table shows. "not_looked_at" (excluded, outside /home, or the
// excluded places cannot be relied on) and "disc_unavailable" say nothing about
// the folder itself: it may not be, or cannot be, looked at now. why: the reason
// for either. "scanning": the scanner has a scan of it open.
function datasetView(dataset, { blockedWhy, awayWhy, now }) {
  let state = dataset.scanState;
  if (blockedWhy) state = 'not_looked_at';
  else if (awayWhy) state = 'disc_unavailable';
  else if (dataset.goneSince !== null) state = 'not_found';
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
    scanState: dataset.scanState,
    scannedAt: dataset.scannedAt,
    scannedMode: dataset.scannedMode,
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

const kindList = () => KINDS.map(k => ({ code: k.code, key: k.key, label: k.label }));

module.exports = { datasetView, unknownExtensions, kindList };
