// What the EPU tab is sent: one row per incoming folder (a session folder
// directly inside a place), with the state worked out from MFF's own records of
// the CREMP jobs (those asked for through MFF, and the past events of the old
// CREMP), and from Raw data. Pure: nothing here touches a disc or a service.
const { hash } = require('./store');

// the states of a folder, in the order of its life
const STATES = {
  arrived: 'Arrived',
  importing: 'Importing',
  import_failed: 'Import failed',
  imported: 'Imported',
  copying: 'Copying',
  copy_failed: 'Copy failed',
  copied: 'Copied',
  in_rawdata: 'In Raw data'
};

// Nucleo's states, as core gives them, in ours; null while it is not known
const FROM_CORE = { queued: 'queued', running: 'running', done: 'succeeded', failed: 'failed', cancelled: 'cancelled' };
const OLD_STATES = ['succeeded', 'failed', 'cancelled'];
const UNFINISHED = ['queued', 'running'];

// what a finished job reported: the counts shown with it
function resultOf(core) {
  const r = core && core.results;
  if (!r) return {};
  const note = [];
  if (r.atlases !== null && r.atlases !== undefined) note.push(`${r.atlases} atlases`);
  if (r.collections !== null && r.collections !== undefined) note.push(`${r.collections} collections`);
  if (r.skipped) note.push(`${r.skipped} already there`);
  return { files: r.copied === undefined ? null : r.copied, failed: r.failed === undefined ? null : r.failed, bytes: r.bytes === undefined ? null : r.bytes, note: note.join(', ') };
}

// one job MFF asked for, with what Nucleo last said of it
function jobRecord(job, last) {
  // what Nucleo said when the job had finished is kept: it is not asked again
  const core = job.settled || last;
  const state = (core && FROM_CORE[core.state]) || 'unknown';
  return {
    origin: 'job',
    id: job.id,
    kind: job.kind,
    state,
    progress: core && core.progress ? core.progress : null,
    error: (core && core.error) || '',
    at: job.requestedAt,
    startedAt: core && core.startedAt ? Date.parse(core.startedAt) : null,
    endedAt: core && core.finishedAt ? Date.parse(core.finishedAt) : null,
    sourcePath: job.sourcePath,
    destPath: job.destPath,
    importId: job.importId,
    by: job.requestedByName,
    ...resultOf(core),
    params: job.params,
    stale: !!(core && core.stale)
  };
}

function eventRecord(event) {
  return {
    origin: 'old',
    id: event.id,
    kind: event.kind,
    state: OLD_STATES.includes(event.state) ? event.state : 'unknown',
    progress: null,
    error: event.error,
    at: event.endedAt || event.startedAt || 0,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    sourcePath: event.sourcePath,
    destPath: event.destPath,
    oldJob: `${event.oldProject} ${event.oldJob}`,
    files: event.files,
    failed: event.failed,
    bytes: event.bytes
  };
}

const latest = list => list.reduce((best, r) => (!best || r.at > best.at ? r : best), null);

// the state of a folder from its records; `dataset` is the Raw data dataset
// that a copy led to, if there is one
function stateOf(records, dataset) {
  const imports = records.filter(r => r.kind === 'import' && r.state !== 'unknown');
  const copies = records.filter(r => r.kind === 'copy' && r.state !== 'unknown');
  const copy = latest(copies);
  const imported = latest(imports);
  if (copy && UNFINISHED.includes(copy.state)) return 'copying';
  if (dataset) return 'in_rawdata';
  // a copy of any age that went through counts; a later failed one is said
  if (copy && copy.state === 'failed' && !copies.some(c => c.state === 'succeeded' && c.at > copy.at)) {
    return copies.some(c => c.state === 'succeeded') ? 'copied' : 'copy_failed';
  }
  if (copies.some(c => c.state === 'succeeded')) return 'copied';
  if (imported && UNFINISHED.includes(imported.state)) return 'importing';
  if (imports.some(r => r.state === 'succeeded')) return 'imported';
  if (imported && imported.state === 'failed') return 'import_failed';
  return 'arrived';
}

//   places     [{ id, path, away }]: the folders added to the tab
//   sessions   [{ folderId, path, name, ... }]: what the scanner found in them
//   jobs       the rows of cryoem_epu_jobs
//   core       Map(core job number -> core's job)
//   events     the rows of cryoem_epu_events
//   datasets   Map(path hash -> { id }) of Raw data
function buildView({ places, sessions, jobs, core, events, datasets }) {
  const records = new Map();
  const add = (path, record) => {
    const key = hash(path);
    if (!records.has(key)) records.set(key, []);
    records.get(key).push(record);
  };
  for (const job of jobs) add(job.sourcePath, jobRecord(job, core.get(job.coreJobId)));
  for (const event of events) if (event.sourcePath) add(event.sourcePath, eventRecord(event));

  const away = new Map(places.map(p => [p.id, p.away || '']));
  const where = new Map(places.map(p => [p.id, p.path]));
  const seen = new Set();
  const rows = [];
  for (const session of sessions) {
    if (!where.has(session.folderId) || session.goneSince !== null) continue;
    const key = hash(session.path);
    if (seen.has(key)) continue;
    seen.add(key);
    const mine = (records.get(key) || []).slice().sort((a, b) => b.at - a.at);
    // the datasets of Raw data that its copies led to
    const copied = mine.filter(r => r.kind === 'copy' && r.state === 'succeeded' && r.destPath);
    const found = copied.map(r => datasets.get(hash(r.destPath))).find(Boolean) || null;
    const state = stateOf(mine, found);
    rows.push({
      key, path: session.path, name: session.name, folderId: session.folderId, folder: where.get(session.folderId),
      away: away.get(session.folderId), isEpu: session.isEpu, marks: session.marks, files: session.files, dirs: session.dirs,
      bytes: session.bytes, movies: session.movies, newestAt: session.newestAt, scanState: session.scanState,
      scannedAt: session.scannedAt, problems: session.problems,
      state, label: STATES[state], datasetId: found ? found.id : null, records: mine
    });
  }
  // records of folders that are not listed (not found, or in a folder not on the list)
  const past = [];
  for (const [key, list] of records) if (!seen.has(key)) past.push(...list);
  past.sort((a, b) => b.at - a.at);
  return { rows, past };
}

module.exports = { buildView, stateOf, jobRecord, eventRecord, STATES, FROM_CORE, UNFINISHED };
