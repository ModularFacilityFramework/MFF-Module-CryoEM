// The EPU tab's routes. Two permissions (module.manifest.json "pages"), enforced
// here on every call:
//   epu       see the tab: the places, the incoming folders, the jobs
//   epu_run   also add and remove places, press Import from EPU and Copy from
//             EPU, cancel those jobs and read in the old CREMP's events
// The jobs are CREMP's import_epu and copy_epu, asked of Nucleo through core as
// the signed-in user (epu/jobs.js). This module reads the incoming folders and
// writes nothing in them; only the job writes, in the copy's destination.
// Calls made by another module on a user's behalf, and background calls, are
// refused.
const express = require('express');
const path = require('path').posix;
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');
const { cleanPath, isWithin } = require('../cryosparc/paths');
const { createFolderStore } = require('../folders/store');
const { coreCheck } = require('../folders/browser');
const { checkNewFolder, awayReason, HOME } = require('../folders/folders');
const { readMounts } = require('../cryosparc/mounts');
const { runWorker } = require('../cryosparc/runWorker');
const { createEpuStore, hash } = require('../epu/store');
const { createEpuJobs, IMPORT_TASK, COPY_TASK } = require('../epu/jobs');
const { buildView, UNFINISHED } = require('../epu/view');
const { readHistory } = require('../epu/history');

const VIEW = 'epu';
const RUN = 'epu_run';
const TAB = 'epu';
const RAWDATA_TAB = 'rawdata';
const LISTING_TIMEOUT_MS = 30 * 1000;
const LISTING_KEPT_MS = 20 * 1000;
const HISTORY_LIMIT = '12mb';

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'The EPU tab can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const asSelf = (req, res, next) => (req.user.viewAs
  ? res.status(403).json({ error: 'Not while viewing as someone else.' })
  : next());

const toId = value => (/^\d{1,15}$/.test(String(value)) && Number(value) > 0 ? Number(value) : null);
const whole = (value, low, high) => (Number.isInteger(value) && value >= low && value <= high ? value : null);
const real = (value, low, high) => (typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high ? value : null);
const names = value => (Array.isArray(value) && value.length <= 500 &&
  value.every(v => typeof v === 'string' && v && v.length <= 300 && !/\p{Cc}/u.test(v)) ? value : null);

// core's job number "J12": cremp wants the import's own number in its project
const jobNumber = core => {
  const n = core && core.nucleo && core.nucleo.job;
  if (typeof n === 'number') return `J${n}`;
  return typeof n === 'string' && /^J?\d+$/.test(n) ? (n.startsWith('J') ? n : `J${n}`) : null;
};

module.exports = function buildRouter(coreApi, {
  mountsReader = readMounts, home = HOME, run = runWorker, jobs = createEpuJobs(coreApi), folderOptions = {}
} = {}) {
  const router = express.Router();
  const need = pages => (coreApi.requirePage
    ? coreApi.requirePage(pages)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the EPU tab.' }));
  const view = [coreApi.authenticateToken, need([VIEW, RUN]), directUserOnly];
  const act = [coreApi.authenticateToken, need([RUN]), directUserOnly, asSelf];

  let parts = null;
  function theParts() {
    if (!parts) {
      parts = {
        config: { ...readConfig(coreApi), home },
        folders: createFolderStore(coreApi.pool),
        store: createEpuStore(coreApi.pool)
      };
    }
    return parts;
  }

  const handle = (name, doIt) => async (req, res) => {
    try {
      await doIt(req, res, theParts());
    } catch (err) {
      console.error(`[cryoem] epu ${name}: ${err.stack || err.message}`);
      res.status(500).json({
        error: err.errno === NO_SUCH_TABLE ? missingTable(err) : 'The EPU request failed on the server.',
        code: 'server_error'
      });
    }
  };

  // ---- what is directly inside each place ----
  const kept = new Map();
  async function listPlace(place) {
    const old = kept.get(place.id);
    if (old && Date.now() - old.at < LISTING_KEPT_MS) return old.listing;
    let listing;
    try {
      listing = await run({ task: 'listIncoming', place: place.path }, { timeoutMs: LISTING_TIMEOUT_MS });
    } catch (err) {
      listing = { checked: false, why: err.message };
    }
    kept.set(place.id, { at: Date.now(), listing });
    return listing;
  }
  const forget = () => kept.clear();

  async function placesOf(all) {
    const added = await all.folders.list(TAB);
    return added.map(f => ({ ...f, away: awayReason(f, mountsReader(), all.config) }));
  }

  // The state of every incoming folder. Jobs that have finished are kept as they
  // ended; only the unfinished ones are asked about
  async function theView(all) {
    const places = await placesOf(all);
    const listings = new Map();
    await Promise.all(places.filter(p => !p.away).map(async p => { listings.set(p.id, await listPlace(p)); }));
    const rows = await all.store.jobs();
    const open = rows.filter(j => !j.settled && j.coreJobId);
    const asked = await jobs.statuses(open.map(j => j.coreJobId));
    for (const job of open) {
      const found = asked.jobs.get(job.coreJobId);
      if (found && found.finished && !found.stale) {
        // what it reported is kept with it; while that cannot be read the job is asked about again
        const reported = await jobs.results(job.coreJobId);
        if (reported.ok || reported.final) {
          job.settled = { ...jobs.keep(found), results: reported.ok ? reported.results : null };
          await all.store.settleJob(job.id, job.settled);
        }
      }
    }
    const events = await all.store.events();
    const built = buildView({
      places, listings, jobs: rows, core: asked.jobs, events, datasets: new Map()
    });
    // the Raw data datasets that copies led to
    const wanted = new Set();
    built.rows.forEach(r => r.records.forEach(x => { if (x.kind === 'copy' && x.destPath) wanted.add(hash(x.destPath)); }));
    const datasets = wanted.size ? await all.store.datasetsByHash([...wanted]) : new Map();
    const final = buildView({ places, listings, jobs: rows, core: asked.jobs, events, datasets });
    return { places, ...final, problem: asked.problem, ready: jobs.available() && jobs.configured(), notReady: jobs.notReady() };
  }

  router.get('/epu/state', view, handle('state', async (req, res, all) => {
    const built = await theView(all);
    res.json({
      now: Date.now(),
      nucleo: { ready: built.ready, problem: built.notReady || built.problem },
      places: built.places.map(f => ({
        id: f.id, path: f.path, disc: { point: f.discPoint, source: f.discSource }, addedByName: f.addedByName,
        addedAt: f.addedAt, away: f.away
      })),
      problems: built.problems,
      // the Raw data folders: where a copy may be made
      destinations: (await all.folders.list(RAWDATA_TAB)).map(f => f.path),
      folders: built.rows,
      past: built.past
    });
  }));

  // ---- places ----
  router.post('/epu/folders', act, express.json(), handle('add place', async (req, res, all) => {
    const added = await all.folders.list(TAB);
    const checked = await checkNewFolder({
      input: (req.body || {}).path,
      config: all.config,
      others: added.map(f => ({ path: f.path, what: 'a place already' })),
      mountsReader,
      run,
      ...folderOptions
    });
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    const agreed = await coreCheck(coreApi, checked.path);
    if (agreed.problem) return res.status(400).json({ error: agreed.problem });
    const folder = await all.folders.add({
      tab: TAB, path: agreed.path, discPoint: checked.disc.point, discSource: checked.disc.source,
      userId: req.user.id, userName: req.user.name || req.user.username || '', at: Date.now()
    });
    forget();
    return res.json({ added: folder.path });
  }));

  router.post('/epu/folders/:id/remove', act, handle('remove place', async (req, res, all) => {
    const id = toId(req.params.id);
    const removed = id && await all.folders.remove(TAB, id, Date.now());
    if (!removed) return res.status(409).json({ error: 'That place is not on the list any more.' });
    forget();
    return res.json({ removed: true });
  }));

  // ---- jobs ----
  // an incoming folder that is directly inside a place and is there now
  async function incomingFolder(all, input) {
    const target = typeof input === 'string' ? cleanPath(input) : null;
    if (!target) return { problem: 'Give the folder.' };
    const place = (await placesOf(all)).find(p => path.dirname(target) === p.path);
    if (!place) return { problem: 'That folder is not directly inside one of the places.' };
    if (place.away) return { problem: `Its place is not available: ${place.away}.` };
    forget();
    const listing = await listPlace(place);
    if (!listing.checked) return { problem: `Its place cannot be looked at: ${listing.why}.` };
    if (!listing.items.some(i => i.name === path.basename(target))) return { problem: 'That folder is not there any more.' };
    return { path: target, place };
  }

  // where a job was asked for, in a form that tells the person what happened
  async function ask(res, store, id, request, user) {
    const result = await jobs.submit(request, user);
    if (result.ok) {
      await store.setCoreJob(id, result.job.jobId);
      return res.status(result.alreadyRunning ? 200 : 202).json({ id, jobId: result.job.jobId, alreadyRunning: result.alreadyRunning });
    }
    if (result.jobId) await store.setCoreJob(id, result.jobId);
    else if (!result.mayHaveStarted) await store.dropJob(id);
    return res.status(503).json({
      error: result.mayHaveStarted
        ? `${result.problem} The job may have been asked for all the same: it then appears in the list. Pressing the button again is safe.`
        : `Nothing was asked for. ${result.problem}`
    });
  }

  router.post('/epu/import', act, express.json(), handle('import', async (req, res, all) => {
    const found = await incomingFolder(all, (req.body || {}).path);
    if (found.problem) return res.status(409).json({ error: found.problem });
    const not = jobs.notReady();
    if (not) return res.status(503).json({ error: not });
    const id = await all.store.addJob({ kind: 'import', sourcePath: found.path, params: { source_dirs: [found.path] }, user: req.user, at: Date.now() });
    return ask(res, all.store, id, {
      task: IMPORT_TASK, params: { source_dirs: [found.path] }, key: `cryoem:epu:import:${hash(found.path).slice(0, 32)}`,
      title: `Import from EPU: ${path.basename(found.path)}`
    }, req.user);
  }));

  // the parameters of a copy, checked against CREMP's own ranges
  function copyParams(body) {
    const atlases = names(body.atlases || []);
    const collections = names(body.collections || []);
    if (!atlases || !collections) return { problem: 'The choice of atlases and collections is not valid.' };
    if (!atlases.length && !collections.length) return { problem: 'Choose at least one atlas or collection.' };
    const threads = body.threads === undefined ? 6 : whole(body.threads, 1, 32);
    const floor = body.doseFloor === undefined ? 30 : real(body.doseFloor, 0, 75);
    const lo = body.doseKLo === undefined ? 4 : real(body.doseKLo, 1, 10);
    const hi = body.doseKHi === undefined ? 2.5 : real(body.doseKHi, 1, 10);
    if (threads === null || floor === null || lo === null || hi === null) return { problem: 'A number is outside what CREMP accepts.' };
    return {
      params: {
        atlas_picker: atlases, collection_picker: collections, copy_threads: threads, dose_floor: floor,
        dose_k_lo: lo, dose_k_hi: hi, dry_run: body.dryRun === true
      }
    };
  }

  // the destination: inside a Raw data folder, its parent there, the folder itself new or not
  async function destination(all, input, source) {
    const target = typeof input === 'string' ? cleanPath(input) : null;
    if (!target || target.split('/').includes('..')) return { problem: 'Give the destination folder\'s full path.' };
    const data = await all.folders.list(RAWDATA_TAB);
    if (!data.some(f => isWithin(target, f.path) && target !== f.path)) {
      return { problem: 'The destination must be a new folder inside one of the Raw data folders.' };
    }
    if (isWithin(target, source) || isWithin(source, target)) return { problem: 'The destination cannot be the source or inside it.' };
    let look;
    try {
      look = await run({ task: 'checkFolder', folder: path.dirname(target) }, { timeoutMs: 30000 });
    } catch (err) {
      return { problem: `The destination's parent could not be looked at: ${err.message}.` };
    }
    if (!look.checked || !look.exists || !look.isDir || look.throughLink) {
      return { problem: 'The folder the destination is to be made in must be a real folder that is there.' };
    }
    return { path: target };
  }

  router.post('/epu/copy', act, express.json(), handle('copy', async (req, res, all) => {
    const body = req.body || {};
    const importRow = await all.store.getJob(toId(body.importId));
    if (!importRow || importRow.kind !== 'import') return res.status(409).json({ error: 'That import is not on the list.' });
    const checked = copyParams(body);
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    const place = await incomingFolder(all, importRow.sourcePath);
    if (place.problem) return res.status(409).json({ error: place.problem });
    const dest = await destination(all, body.dest, importRow.sourcePath);
    if (dest.problem) return res.status(400).json({ error: dest.problem });
    const not = jobs.notReady();
    if (not) return res.status(503).json({ error: not });
    // the import must have succeeded, as Nucleo says now
    const asked = await jobs.statuses(importRow.coreJobId ? [importRow.coreJobId] : []);
    const core = importRow.settled || asked.jobs.get(importRow.coreJobId);
    if (!core || core.state !== 'done') return res.status(409).json({ error: 'That import has not finished successfully.' });
    const number = jobNumber(asked.jobs.get(importRow.coreJobId) || importRow.settled);
    if (!number) return res.status(409).json({ error: 'CREMP\'s number of that import job is not known, so the copy cannot refer to it.' });
    const params = { source_import_job: number, dest_dir: dest.path, ...checked.params };
    const id = await all.store.addJob({
      kind: 'copy', sourcePath: importRow.sourcePath, destPath: dest.path, importId: importRow.id, params, user: req.user, at: Date.now()
    });
    return ask(res, all.store, id, {
      task: COPY_TASK, params, key: `cryoem:epu:copy:${importRow.id}:${hash(dest.path).slice(0, 16)}`,
      title: `Copy from EPU: ${path.basename(importRow.sourcePath)}`
    }, req.user);
  }));

  // the atlases or collections an import job found, to pick from
  router.get('/epu/imports/:id/options', view, handle('options', async (req, res, all) => {
    const importRow = await all.store.getJob(toId(req.params.id));
    if (!importRow || importRow.kind !== 'import' || !importRow.coreJobId) return res.status(404).json({ error: 'That import is not on the list.' });
    const asked = await jobs.statuses([importRow.coreJobId]);
    const number = jobNumber(asked.jobs.get(importRow.coreJobId) || importRow.settled);
    if (!number) return res.status(409).json({ error: 'CREMP\'s number of that import job is not known.' });
    const [atlases, collections] = await Promise.all([
      jobs.options('atlases.list', number, req.user), jobs.options('collections.list', number, req.user)
    ]);
    const problem = (!atlases.ok && atlases.problem) || (!collections.ok && collections.problem) || '';
    return res.json({ atlases: atlases.options || [], collections: collections.options || [], problem });
  }));

  router.post('/epu/jobs/:id/cancel', act, handle('cancel', async (req, res, all) => {
    const job = await all.store.getJob(toId(req.params.id));
    if (!job || !job.coreJobId) return res.status(409).json({ error: 'That job is not on the list.' });
    const result = await jobs.cancel(job.coreJobId, req.user);
    if (!result.ok) return res.status(503).json({ error: result.problem });
    return res.json({ cancelled: !result.alreadyFinished });
  }));

  // ---- the old CREMP's events ----
  router.post('/epu/history', act, express.json({ limit: HISTORY_LIMIT }), handle('history', async (req, res, all) => {
    const read = readHistory(req.body);
    if (read.problem) return res.status(400).json({ error: read.problem });
    const written = await all.store.putEvents(read.events, req.user, Date.now());
    return res.json({ read: written, skipped: read.skipped });
  }));

  return router;
};
module.exports.UNFINISHED = UNFINISHED;
