// The Raw data tab's routes. Two permissions (module.manifest.json "pages";
// developers and administrators only until an admin grants them at Setup ->
// Preferences -> Access), enforced here on every call:
//   rawdata          see the tab, browse and search
//   rawdata_manage   also add folders, look for datasets, scan and edit them
// Nothing here, or in anything it calls, writes in a data folder.
// Calls made by another module on a user's behalf, and background calls, are
// refused: core's requirePage lets the first through without a page grant.
const express = require('express');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');
const { rulesFor, withRules } = require('../folders/rules');
const { createFolderStore } = require('../folders/store');
const { checkNewFolder, blockedReason } = require('../folders/folders');
const { createRawStore } = require('../rawdata/store');
const { createScanner, fieldsOf, yearOf, TAB } = require('../rawdata/scanner');
const { datasetView, unknownExtensions, kindList } = require('../rawdata/view');
const { readings } = require('../rawdata/names');
const { KINDS } = require('../rawdata/kinds');

const VIEW = 'rawdata';
const MANAGE = 'rawdata_manage';
// a directory with more files than this is sorted and paged by the server
const WHOLE_LIMIT = 20000;
const PAGE = 200;
const MAX_OFFSET = 1000000;
const MAX_IDS = 5000;
const MAX_DEPTH = 100;
const NIGHTLY_EVERY_MS = 10 * 60 * 1000;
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
    return { problem: 'Give the date as YYYY-MM-DD, or leave it empty.' };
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
  scannerOptions = {}, folderOptions = {}, wholeLimit = WHOLE_LIMIT, pageSize = PAGE, timers = true,
  rules = rulesFor(coreApi)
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
      // shows the allowed and excluded places as they are now
      const config = withRules(readConfig(coreApi), rules);
      const folders = createFolderStore(coreApi.pool);
      const store = createRawStore(coreApi.pool);
      const scanner = createScanner({ config, folders, store, rules, ...scannerOptions });
      parts = { config, folders, store, scanner };
    }
    return parts;
  }

  const handle = (name, act) => async (req, res) => {
    try {
      const all = theParts();
      await rules.load();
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

  const background = (what, task) => {
    task.catch(err => console.error(`[cryoem] rawdata ${what}: ${err.stack || err.message}`));
  };

  // the data folders on the list and their datasets
  async function listed({ folders, store }) {
    const added = await folders.list(TAB);
    const datasets = await store.listDatasets(added.map(f => f.id));
    return { added, datasets };
  }

  // how to show datasets now: which discs are away, which scans run
  function showing({ scanner, config }, added) {
    const blockedBy = new Map(added.map(f => [f.id, blockedReason(f.path, config)]));
    const awayBy = new Map(added.map(f => [f.id, scanner.away(f)]));
    const jobs = new Map(scanner.running().map(j => [j.id, j]));
    const now = Date.now();
    return {
      awayBy,
      jobs,
      show: d => datasetView(d, {
        blockedWhy: blockedBy.get(d.folderId) || scanner.excluded(d),
        awayWhy: awayBy.get(d.folderId),
        job: jobs.get(d.id),
        now
      })
    };
  }

  // a dataset of a data folder that is on the list, or null
  async function oneDataset(all, id) {
    const dataset = id ? await all.store.getDataset(id) : null;
    if (!dataset) return null;
    const added = await all.folders.list(TAB);
    return added.some(f => f.id === dataset.folderId) ? { dataset, added } : null;
  }

  router.get('/rawdata/state', view, handle('state', async (req, res, all) => {
    const { added, datasets } = await listed(all);
    const { awayBy, jobs, show } = showing(all, added);
    const nightly = await all.scanner.nightlySettings();
    res.json({
      now: Date.now(),
      setup: { problems: all.config.blocking },
      places: rules.lists(),
      folders: added.map(f => ({
        id: f.id, path: f.path, disc: { point: f.discPoint, source: f.discSource }, addedByName: f.addedByName,
        addedAt: f.addedAt, listedAt: f.listedAt, listProblem: f.listProblem, away: awayBy.get(f.id),
        datasets: datasets.filter(d => d.folderId === f.id).length
      })),
      datasets: datasets.map(show),
      kinds: kindList(),
      unknownExtensions: unknownExtensions(datasets),
      scan: {
        running: jobs.size,
        waiting: datasets.filter(d => d.scanWanted && !jobs.has(d.id)).length,
        finding: all.scanner.finding(),
        stuckServers: all.scanner.stuckServers()
      },
      nightly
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
    const folder = await all.folders.add({
      tab: TAB, path: checked.path, discPoint: checked.disc.point, discSource: checked.disc.source,
      userId: req.user.id, userName: req.user.name || req.user.username || '', at: Date.now()
    });
    background('find datasets', all.scanner.findDatasets(folder.id));
    return res.json({ added: folder.path });
  }));

  // only takes it off MFF's list: what was recorded is kept for if it returns
  router.post('/rawdata/folders/:id/remove', manage, handle('remove folder', async (req, res, all) => {
    const id = toId(req.params.id);
    const removed = id && await all.folders.remove(TAB, id, Date.now());
    if (!removed) return res.status(409).json({ error: 'That folder is not on the list any more.' });
    await all.scanner.stop(d => d.folderId === id);
    return res.json({ removed: true });
  }));

  router.post('/rawdata/find', manage, handle('find datasets', async (req, res, all) => {
    background('find datasets', all.scanner.findDatasets());
    res.status(202).json({ started: true });
  }));

  router.post('/rawdata/scan', manage, express.json(), handle('scan', async (req, res, all) => {
    const body = req.body || {};
    const ids = Array.isArray(body.ids) && body.ids.length && body.ids.length <= MAX_IDS ? body.ids.map(toId) : null;
    if (!ids || ids.includes(null) || !['quick', 'full'].includes(body.mode)) {
      return res.status(400).json({ error: 'Choose datasets and the kind of scan.' });
    }
    const { added, datasets } = await listed(all);
    const { awayBy } = showing(all, added);
    const wanted = new Set(ids);
    const can = datasets.filter(d => wanted.has(d.id) && d.goneSince === null && !awayBy.get(d.folderId) &&
      !all.scanner.excluded(d)).map(d => d.id);
    if (can.length) await all.scanner.request(can, body.mode);
    return res.status(202).json({ queued: can.length, skipped: wanted.size - can.length });
  }));

  router.post('/rawdata/stop', manage, handle('stop', async (req, res, all) => {
    res.json({ stopped: await all.scanner.stop() });
  }));

  router.post('/rawdata/nightly', manage, express.json(), handle('nightly', async (req, res, all) => {
    if (typeof (req.body || {}).on !== 'boolean') return res.status(400).json({ error: 'On or off?' });
    await all.scanner.setNightly(req.body.on);
    return res.json({ on: req.body.on });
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
    const { show } = showing(all, found.added);
    return res.json({ dataset: show(await all.store.getDataset(found.dataset.id)) });
  }));

  // one directory of a dataset: its directories, and its files, whole or a page
  router.get('/rawdata/datasets/:id/dir', view, handle('directory', async (req, res, all) => {
    const found = await oneDataset(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    const { dataset } = found;
    const { show } = showing(all, found.added);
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
    const { show } = showing(all, added);
    const names = new Map(chosen.map(d => [d.id, d]));
    return res.json({
      matches: result.matches,
      capped: result.capped,
      offset: query.offset,
      pageSize,
      files: result.files.map(f => ({ ...f, folder: [names.get(f.datasetId).path, f.rel].filter(Boolean).join('/') })),
      datasets: [...new Set(result.files.map(f => f.datasetId))].map(id => show(names.get(id)))
    });
  }));

  // Scans left unfinished by a restart go on, and the nightly refresh is looked
  // at every few minutes. Where the tab is not set up this does nothing.
  if (timers) {
    const quietly = what => err => console.warn(`[cryoem] rawdata ${what}: ${err.message}`);
    const run = (what, task) => {
      try {
        task(theParts().scanner).catch(quietly(what));
      } catch (err) {
        quietly(what)(err);
      }
    };
    const started = setTimeout(() => run('resume', s => s.resume()), 5000);
    const nightly = setInterval(() => run('nightly', s => s.nightly()), NIGHTLY_EVERY_MS);
    if (started.unref) started.unref();
    if (nightly.unref) nightly.unref();
  }

  router.parts = theParts;
  return router;
};
