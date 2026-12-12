// The Raw data tab's routes. Two permissions (module.manifest.json "pages";
// developers and administrators only until an admin grants them at Setup ->
// Preferences -> Access), enforced here on every call:
//   rawdata          see the tab, browse and search
//   rawdata_manage   also add and remove data folders, ask for a rescan and
//                    correct dataset fields
// This module does not scan. A scanner outside it (CREMP, run by Nucleo) writes
// the records shown here; see the table contract in the module's documentation.
// "Add folder" and "Rescan" send Nucleo the scan request through core, and
// "Remove folder" cancels it (rawdata/scanJobs.js). The only disc work here is
// the check of a folder being added, and the export's (exportRoutes.js).
// Nothing here writes in a data folder.
// Calls made by another module on a user's behalf, and background calls, are
// refused: core's requirePage lets the first through without a page grant.
const express = require('express');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');
const { createFolderStore } = require('../folders/store');
const { coreCheck } = require('../folders/browser');
const { checkNewFolder, blockedReason, awayReason, HOME } = require('../folders/folders');
const { readMounts } = require('../cryosparc/mounts');
const { createRawStore } = require('../rawdata/store');
const { createScanJobs } = require('../rawdata/scanJobs');
const { fieldsOf, yearOf, TAB } = require('../rawdata/fields');
const { datasetView, jobUnderWay, unknownExtensions, kindList, movieCount } = require('../rawdata/view');
const { readings } = require('../rawdata/names');
const { KINDS } = require('../rawdata/kinds');
const { addExportRoutes } = require('./exportRoutes');

const VIEW = 'rawdata';
const MANAGE = 'rawdata_manage';
// a directory with more files than this is sorted and paged by the server
const WHOLE_LIMIT = 20000;
const PAGE = 200;
const MAX_OFFSET = 1000000;
const MAX_DEPTH = 100;
const TOO_SLOW = 1969; // MariaDB: max_statement_time exceeded

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'The Raw data tab can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const asSelf = (req, res, next) => (req.user.viewAs
  ? res.status(403).json({ error: 'Not while viewing as someone else.' })
  : next());

const toId = value => (/^\d{1,15}$/.test(String(value)) && Number(value) > 0 ? Number(value) : null);

// the sorting and filtering a listing is asked for; anything unknown is left out
function listingQuery(query) {
  const one = value => (typeof value === 'string' ? value : '');
  const kind = /^\d{1,3}$/.test(one(query.kind)) && KINDS.some(k => k.code === Number(query.kind))
    ? Number(query.kind) : null;
  const offset = /^\d{1,7}$/.test(one(query.offset)) ? Math.min(Number(query.offset), MAX_OFFSET) : 0;
  const sort = one(query.sort) ? { column: one(query.sort), direction: one(query.direction) } : null;
  return { kind, offset, sort, name: one(query.q).slice(0, 200) };
}

// what a person may type over the guess; { problem } or the four values
function typedFields(body) {
  const word = (value, max) => (typeof value === 'string' && value.length <= max && !/\p{Cc}/u.test(value)
    ? value.trim() : null);
  const place = word(body.place, 200);
  const sample = word(body.sample, 255);
  const date = word(body.date, 10);
  if (place === null || sample === null || date === null) return { problem: 'A field is missing or too long.' };
  if (date && !(/^\d{4}-\d{2}-\d{2}$/.test(date) && (readings(date) || []).includes(date))) {
    return { problem: 'Give the date as dd/mm/yyyy, or leave it empty.' };
  }
  const year = body.year === null || body.year === '' ? null : Number(body.year);
  if (year !== null && !(Number.isInteger(year) && year >= 1990 && year <= 2099)) {
    return { problem: 'Give the year as four digits, or leave it empty.' };
  }
  return { place, sample, date, year };
}

// Only what differs from the guess is kept as typed, so that the rest still
// follows the rules. Saving a date that is marked "check" settles it.
function editOf(dataset, typed, today) {
  const yearEdit = typed.year === null || typed.year === dataset.folderYear ? null : typed.year;
  const guess = fieldsOf({ ...dataset, yearEdit, placeEdit: null, sampleEdit: null, dateEdit: null }, today);
  return {
    year: yearEdit,
    place: typed.place === guess.place ? null : typed.place,
    sample: typed.sample === guess.sample ? null : typed.sample,
    date: typed.date === guess.date && !guess.check ? null : typed.date
  };
}

module.exports = function buildRouter(coreApi, {
  folderOptions = {}, mountsReader = readMounts, wholeLimit = WHOLE_LIMIT, pageSize = PAGE, home = HOME,
  jobs = createScanJobs(coreApi), checks, exporting, tab = null
} = {}) {
  const router = express.Router();
  const need = pages => (coreApi.requirePage
    ? coreApi.requirePage(pages)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the Raw data tab.' }));
  const view = [coreApi.authenticateToken, need([VIEW, MANAGE]), directUserOnly];
  const manage = [coreApi.authenticateToken, need(MANAGE), directUserOnly, asSelf];

  // made on first use: the module must load even where the tab is not set up
  let parts = null;
  function theParts() {
    if (!parts) {
      const config = { ...readConfig(coreApi), home };
      const folders = createFolderStore(coreApi.pool);
      const store = createRawStore(coreApi.pool);
      parts = { config, folders, store };
    }
    return parts;
  }

  const handle = (name, act) => async (req, res) => {
    try {
      const all = theParts();
      await act(req, res, all);
    } catch (err) {
      if (err.errno === TOO_SLOW) {
        res.status(503).json({ error: 'That took the database too long. Narrow the search or choose a dataset.' });
        return;
      }
      console.error(`[cryoem] rawdata ${name}: ${err.stack || err.message}`);
      res.status(500).json({
        error: err.errno === NO_SUCH_TABLE ? missingTable(err) : 'The Raw data request failed on the server.',
        code: 'server_error'
      });
    }
  };

  // the data folders on the list and their datasets
  async function listed({ folders, store }) {
    const added = await folders.list(TAB);
    const datasets = await store.listDatasets(added.map(f => f.id));
    return { added, datasets };
  }

  // how to show these datasets now: which may not be looked at, which discs are
  // away, and what a "Rescan" still waits for. `scans`: jobs.latest() of the
  // added folders, where it was asked already. Otherwise Nucleo is asked only
  // when what is shown depends on whether a job is under way
  async function showing({ config, store }, added, datasets, scans = null) {
    const blockedBy = new Map(added.map(f => [f.id, blockedReason(f.path, config)]));
    const mounts = mountsReader();
    const awayBy = new Map(added.map(f => [f.id, awayReason(f, mounts, config)]));
    const waiting = await store.rescanMarks(datasets.map(d => d.id));
    let looked = scans;
    if (!looked) {
      const depends = new Set(datasets
        .filter(d => d.runOpen || (waiting.has(d.id) && d.run <= waiting.get(d.id).run))
        .map(d => d.folderId));
      if (depends.size) looked = await jobs.latest(added.filter(f => depends.has(f.id)));
    }
    const now = Date.now();
    const underWay = id => (looked
      ? jobUnderWay(looked.jobs.get(id), { known: looked.ready && !looked.problem, now }) : null);
    return {
      awayBy,
      show: d => datasetView(d, {
        blockedWhy: blockedBy.get(d.folderId), awayWhy: awayBy.get(d.folderId), now, mark: waiting.get(d.id) || null,
        underWay: underWay(d.folderId)
      })
    };
  }

  // one at a time for a folder: each asking for a scan sees what the one before
  // it left
  const asking = new Map();
  function inTurn(folderId, act) {
    const turn = (asking.get(folderId) || Promise.resolve()).then(act);
    const done = turn.then(() => {}, () => {});
    asking.set(folderId, done);
    done.then(() => { if (asking.get(folderId) === done) asking.delete(folderId); });
    return turn;
  }

  // asks for a scan of the folder. Every dataset recorded in it waits for its
  // rescan from before the job is sent, so that none the job has reached already
  // is waited for. What waited before is put back if no scan was asked for, or
  // if only a job that is already scanning was found: it does not go back over
  // what it has done. One still queued covers everything.
  // Resolves to jobs.submit()'s answer
  const askForScan = ({ store }, folder, user, { needsMarks = true } = {}) => inTurn(folder.id, async () => {
    let putBack = async () => {};
    try {
      putBack = await store.markRescan(folder, Date.now());
    } catch (err) {
      if (needsMarks || err.errno !== NO_SUCH_TABLE) throw err;
    }
    const scan = await jobs.submit(folder, user);
    const covered = scan.asked
      ? !scan.alreadyRunning || !!(scan.job && scan.job.state === 'queued')
      : scan.mayHaveStarted;
    if (!covered) await putBack();
    return scan;
  });

  // a dataset of a data folder that is on the list, or null
  async function oneDataset(all, id) {
    const dataset = id ? await all.store.getDataset(id) : null;
    if (!dataset) return null;
    const added = await all.folders.list(TAB);
    return added.some(f => f.id === dataset.folderId) ? { dataset, added } : null;
  }

  router.get('/rawdata/state', view, handle('state', async (req, res, all) => {
    // Nucleo is asked before the rows are read: a job that has finished has
    // written its rows, so they are never older than what is said of the job
    const scans = await jobs.latest(await all.folders.list(TAB));
    const { added, datasets } = await listed(all);
    const { awayBy, show } = await showing(all, added, datasets, scans);
    res.json({
      now: Date.now(),
      scans: { ready: scans.ready, problem: scans.problem },
      folders: added.map(f => ({
        id: f.id, path: f.path, disc: { point: f.discPoint, source: f.discSource }, addedByName: f.addedByName,
        addedAt: f.addedAt, away: awayBy.get(f.id), scanState: f.scanState, scanStartedAt: f.scanStartedAt,
        scanFinishedAt: f.scanFinishedAt, scanError: f.scanError, job: scans.jobs.get(f.id) || null,
        datasets: datasets.filter(d => d.folderId === f.id).length
      })),
      datasets: datasets.map(show),
      // the latest export to cryoSPARC of each dataset, by dataset id
      exports: await exportParts.summaries(),
      kinds: kindList(),
      unknownExtensions: unknownExtensions(datasets)
    });
  }));

  router.post('/rawdata/folders', manage, express.json(), handle('add folder', async (req, res, all) => {
    const added = await all.folders.list(TAB);
    const checked = await checkNewFolder({
      input: (req.body || {}).path,
      config: all.config,
      others: added.map(f => ({ path: f.path, what: 'added already' })),
      ...folderOptions
    });
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    const agreed = await coreCheck(coreApi, checked.path);
    if (agreed.problem) return res.status(400).json({ error: agreed.problem });
    const folder = await all.folders.add({
      tab: TAB, path: agreed.path, discPoint: checked.disc.point, discSource: checked.disc.source,
      userId: req.user.id, userName: req.user.name || req.user.username || '', at: Date.now()
    });
    // the folder stays added whether or not the scan can be asked for. One added
    // back has its earlier records, which wait for this scan as after "Rescan"
    return res.json({ added: folder.path, scan: await askForScan(all, folder, req.user, { needsMarks: false }) });
  }));

  // asks for a scan, also of a folder whose first request failed
  router.post('/rawdata/folders/:id/rescan', manage, handle('rescan', async (req, res, all) => {
    const id = toId(req.params.id);
    const folder = id && (await all.folders.list(TAB)).find(f => f.id === id);
    if (!folder) return res.status(409).json({ error: 'That folder is not on the list any more.' });
    const why = awayReason(folder, mountsReader(), all.config);
    if (why) return res.status(409).json({ error: `It cannot be scanned now: ${why}.` });
    const scan = await askForScan(all, folder, req.user);
    if (!scan.asked) {
      return res.status(503).json({
        error: scan.mayHaveStarted
          ? `${scan.problem} The scan may have been asked for all the same: its job then appears in the list. ` +
            'Pressing Rescan again is safe.'
          : `No scan was asked for. ${scan.problem}`
      });
    }
    return res.status(202).json({ scan });
  }));

  // only takes it off MFF's list: what was recorded is kept for if it returns
  router.post('/rawdata/folders/:id/remove', manage, handle('remove folder', async (req, res, all) => {
    const id = toId(req.params.id);
    const folder = id && (await all.folders.list(TAB)).find(f => f.id === id);
    const removed = folder && await all.folders.remove(TAB, id, Date.now());
    if (!removed) return res.status(409).json({ error: 'That folder is not on the list any more.' });
    // after the row says removed, so that a job still running writes nothing on it
    return res.json({ removed: true, scan: await jobs.cancel(folder, req.user) });
  }));

  // what a person typed over the guess, or { reset: true } for the guess again
  router.post('/rawdata/datasets/:id', manage, express.json(), handle('edit', async (req, res, all) => {
    const found = await oneDataset(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    const body = req.body || {};
    const now = Date.now();
    if (body.reset === true) await all.store.editDataset(found.dataset.id, null, req.user.id, now);
    else {
      if (found.dataset.loose) return res.status(400).json({ error: 'Loose files have no dataset name to correct.' });
      const typed = typedFields(body);
      if (typed.problem) return res.status(400).json({ error: typed.problem });
      const today = new Date(now).toISOString().slice(0, 10);
      await all.store.editDataset(found.dataset.id, editOf(found.dataset, typed, today), req.user.id, now);
    }
    const saved = await all.store.getDataset(found.dataset.id);
    const { show } = await showing(all, found.added, [saved]);
    return res.json({ dataset: show(saved) });
  }));

  // one directory of a dataset: its directories, and its files, whole or a page
  router.get('/rawdata/datasets/:id/dir', view, handle('directory', async (req, res, all) => {
    const found = await oneDataset(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    const { dataset } = found;
    const { show } = await showing(all, found.added, [dataset]);
    const root = await all.store.rootDir(dataset.id);
    const asked = toId(req.query.dir);
    const wantedDir = asked ? await all.store.dir(dataset.id, asked) : null;
    const dir = wantedDir || root;
    if (!dir) return res.json({ dataset: show(dataset), dir: null, crumbs: [], subdirs: [], files: [], total: 0 });
    const crumbs = [dir];
    while (crumbs[0].parentId && crumbs.length < MAX_DEPTH) {
      const parent = await all.store.dir(dataset.id, crumbs[0].parentId);
      if (!parent) break;
      crumbs.unshift(parent);
    }
    const subdirs = dataset.loose ? [] : await all.store.childDirs(dataset.id, dir.id);
    const total = await all.store.countDirFiles(dir.id);
    const shown = d => ({
      id: d.id, name: d.name, files: d.files, links: d.links, bytes: d.bytes, mtime: d.mtime,
      state: d.state, goneSince: d.goneSince ?? dataset.goneSince
    });
    const answer = {
      dataset: show(dataset),
      // the one asked for has gone from the records: the dataset's own is shown
      fellBack: !!asked && !wantedDir,
      dir: { ...shown(dir), rel: dir.rel },
      crumbs: crumbs.map(d => ({ id: d.id, name: d.name })),
      subdirs: subdirs.map(shown),
      total
    };
    const gone = f => ({ ...f, goneSince: f.goneSince ?? dataset.goneSince });
    if (total <= wholeLimit) {
      return res.json({ ...answer, mode: 'all', files: (await all.store.dirFiles(dir.id)).map(gone) });
    }
    const query = listingQuery(req.query);
    const page = await all.store.dirPage(dir.id, { ...query, limit: pageSize });
    return res.json({
      ...answer, mode: 'paged', files: page.files.map(gone), matches: page.matches, offset: query.offset, pageSize
    });
  }));

  router.get('/rawdata/search', view, handle('search', async (req, res, all) => {
    const { added, datasets } = await listed(all);
    const query = listingQuery(req.query);
    const datasetId = toId(req.query.dataset);
    const year = /^\d{4}$/.test(String(req.query.year || '')) ? Number(req.query.year) : null;
    if (!query.name && query.kind === null && !datasetId) {
      return res.status(400).json({ error: 'Give part of a file name, a kind or a dataset.' });
    }
    const chosen = datasets.filter(d => (!datasetId || d.id === datasetId) && (!year || yearOf(d) === year));
    const result = await all.store.search(chosen.map(d => d.id), { ...query, limit: pageSize });
    const names = new Map(chosen.map(d => [d.id, d]));
    const { show } = await showing(all, added, [...new Set(result.files.map(f => f.datasetId))].map(id => names.get(id)));
    return res.json({
      matches: result.matches,
      capped: result.capped,
      offset: query.offset,
      pageSize,
      files: result.files.map(f => ({ ...f, folder: [names.get(f.datasetId).path, f.rel].filter(Boolean).join('/') })),
      datasets: [...new Set(result.files.map(f => f.datasetId))].map(id => show(names.get(id)))
    });
  }));

  const exportParts = addExportRoutes(router, {
    coreApi, need, handle, theParts, oneDataset, showing, listed, toId, checks, exporting, mountsReader, tab,
    guards: { view: [VIEW, MANAGE], directUserOnly, asSelf, tab: TAB }
  });
  router.exportRuns = exportParts.runs;
  // what the Experiments page reads of this tab
  router.data = {
    datasetEvidence: exportParts.datasetEvidence,
    records: async () => (await listed(theParts())).datasets,
    // Map(dataset id -> { movies, gridSquares }) for these records; null counts
    // for a dataset not scanned yet
    counts: async sets => {
      const scanned = sets.filter(d => d.files !== null && d.files !== undefined);
      const squares = await theParts().store.gridSquareCounts(scanned.map(d => d.id));
      return new Map(sets.map(d => [Number(d.id), {
        movies: movieCount(d), gridSquares: squares.has(Number(d.id)) ? squares.get(Number(d.id)) : null
      }]));
    }
  };

  router.parts = theParts;
  return router;
};
