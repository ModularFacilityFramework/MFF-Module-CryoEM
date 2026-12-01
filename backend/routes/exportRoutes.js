// "Export to cryoSPARC" on the Raw data tab: the form's choices, the check that
// changes nothing (../export/checks.js), and the export itself (../export/runs.js),
// which creates the project or workspace and the jobs in cryoSPARC and queues
// them, signed in with the account in the server settings; a new project is
// shared once its last job is finished (../export/sharing.js). It creates
// nothing unless somebody has switched that on in the app, and it is off until
// then.
//
// All of it needs the permission "cryosparc_export" as well as one of the Raw
// data tab's, from a signed-in person acting as themselves. The switch needs
// "cryosparc_manage" too.
//
// Added to the Raw data tab's router (rawdataRoutes.js), which hands over how it
// finds datasets.
const express = require('express');
const { randomBytes } = require('crypto');
const path = require('path').posix;
const { createExportRecords } = require('../export/records');
const { createExportChecks, Busy } = require('../export/checks');
const { createExportStore } = require('../export/store');
const { createExportRuns, stepLabel } = require('../export/runs');
const { createLookup } = require('../export/lookup');
const { readGpuLimit } = require('../export/gpuLimit');
const { prefill } = require('../export/prefill');
const { suggested, extensionOf } = require('../export/pattern');
const { readSettings, jobPlan, STEPS, THRESHOLDS } = require('../export/plan');
const { runWorker } = require('../cryosparc/runWorker');
const { readConfig, NO_SUCH_TABLE } = require('../cryosparc/config');
const { cleanPath } = require('../cryosparc/paths');
const { addBrowserRoute, coreCheck } = require('../folders/browser');
const { outsideGainProblem } = require('../export/gainFiles');
const { withGroups } = require('../export/links');
const { coreDirectory } = require('../cryosparc/coreDirectory');
const { createStore: createCsStore } = require('../cryosparc/store');
const { awayReason } = require('../folders/folders');

const EXPORT = 'cryosparc_export';
const SWITCH = 'cryosparc_manage';
const VALUES_TIMEOUT_MS = 2 * 60 * 1000;
// states in which a dataset's folder cannot be looked at now, or its records are
// changing
const BLOCKED = {
  not_looked_at: 'MFF may not look at it now',
  disc_unavailable: 'its disc is not available',
  not_found: 'its folder was not found',
  scanning: 'a scan of it is still open'
};

// why a dataset cannot be exported, or ''. `shown` is what the tab shows of it
function blockedExport(shown) {
  if (shown.loose) return 'Loose files are not a dataset.';
  if (BLOCKED[shown.state]) return `It cannot be exported while ${BLOCKED[shown.state]}.`;
  // one that waits for a rescan may be scanned right now
  if (shown.scanOpen) return `It cannot be exported while ${BLOCKED.scanning}.`;
  if (!shown.files) return 'No file is recorded: it has to be scanned first.';
  return '';
}

const JOB_LABELS = Object.fromEntries(STEPS.map(s => [s.key, s.label]));

// what an export is doing, in a few words, with how it should look
function stateWords(row) {
  const at = stepLabel(row.step);
  if (row.status === 'creating') return { key: 'creating', label: `Creating: ${at}`, tone: 'busy' };
  if (row.status === 'stopped') return { key: 'stopped', label: `Stopped at ${at}`, tone: 'bad' };
  if (row.status === 'unknown') return { key: 'unknown', label: `Outcome unknown at ${at}`, tone: 'bad' };
  if (row.status === 'closed') return { key: 'closed', label: 'Left unfinished', tone: 'plain' };
  const job = JOB_LABELS[row.stateJob] || '';
  const words = {
    built: ['Built, not queued', 'plain'],
    queued: [`Queued: ${job}`, 'busy'],
    running: [`Running: ${job}`, 'busy'],
    waiting: [`Waiting for you: ${job}`, 'warn'],
    done: ['Done', 'good'],
    failed: [`Failed: ${job}`, 'bad'],
    gone: ['No longer in cryoSPARC', 'plain']
  }[row.state] || ['Made in cryoSPARC', 'plain'];
  return { key: row.state || 'created', label: words[0], tone: words[1] };
}

const uidsOf = row => ({
  projectUid: ((row.progress || {}).project || {}).uid || '',
  workspaceUid: ((row.progress || {}).workspace || {}).uid || ''
});

function addExportRoutes(router, {
  coreApi, need, guards, handle, theParts, oneDataset, showing, toId, checks, mountsReader, exporting = {}
}) {
  const guard = [coreApi.authenticateToken, need(guards.view), need(EXPORT), guards.directUserOnly, guards.asSelf];
  const switchGuard = [...guard, need(SWITCH)];
  let records = null;
  const read = () => {
    if (!records) records = createExportRecords(coreApi.pool);
    return records;
  };
  let theStore = null;
  const store = exporting.store || (() => {
    if (!theStore) theStore = createExportStore(coreApi.pool);
    return theStore;
  });
  const running = checks || createExportChecks();
  const disc = exporting.run || runWorker;
  const lookUp = exporting.lookUp || createLookup({ clientFor: exporting.clientFor });
  const notify = coreApi.notify ? (to, message) => coreApi.notify(to, message) : null;
  const runs = exporting.runs || createExportRuns({
    store, notify, run: disc, ...(exporting.clientFor ? { clientFor: exporting.clientFor } : {}),
    ...(exporting.runOptions || {})
  });
  if (exporting.timer !== false) {
    // the settings are read at each turn: they are not needed to load the module
    runs.startTimer(() => readConfig(coreApi));
  }
  // datasets an export is being started for at this moment
  const starting = new Set();

  // the folders to choose a new project's parent from
  addBrowserRoute(router, coreApi, EXPORT, '/rawdata/export/server-folders');

  // why `gain` cannot be used for this dataset, or ''. It is one of the records'
  // files, or the full path of a gain file in a folder core lets the person pick
  async function gainProblem(gain, found) {
    if (!gain || found.references.gains.some(g => g.path === gain)) return '';
    if (!gain.startsWith('/')) return 'That gain reference is not in the records any more. Choose again.';
    const wrong = outsideGainProblem(gain);
    if (wrong) return wrong;
    return (await coreCheck(coreApi, path.dirname(gain))).problem || '';
  }

  // the file EPU's XML names as its gain, where the records have it
  function namedGain(answer, gains) {
    const named = String((((answer.xml || {}).values) || {}).gainName || '').split(/[\\/]/).pop();
    const found = named ? gains.filter(g => g.name === named) : [];
    return found.length ? found[found.length - 1].path : '';
  }

  // a dataset that can be shown, with what its records offer; null if not listed
  async function offered(all, id) {
    const found = await oneDataset(all, id);
    if (!found) return null;
    const { show, awayBy } = await showing(all, found.added, [found.dataset]);
    const shown = show(found.dataset);
    const blocked = awayBy.get(found.dataset.folderId)
      ? `It cannot be exported now: ${awayBy.get(found.dataset.folderId)}.` : blockedExport(shown);
    const movies = blocked ? { candidates: [], unusable: 0, capped: false } : await read().movies(id);
    const references = blocked ? { gains: [], defects: [] } : await read().references(id);
    return { ...found, shown, blocked, movies, references };
  }

  // the data folders and this dataset: nothing is written in them, and no new
  // project may go in one
  const rawFoldersOf = async (all, datasetPath) =>
    [...new Set([...(await all.folders.list(guards.tab)).map(f => f.path), path.normalize(datasetPath)])];

  // the sharing of an export's new project, or null where none was asked for
  function shareDetail(row, share) {
    if (!share) return null;
    const at = runs.sharing.settle(share);
    const settings = row.request.settings || {};
    const project = (row.progress || {}).project;
    return {
      state: at.state,
      why: at.why,
      detail: at.detail,
      people: runs.sharing.peopleOf(row).map(s => ({ login: s.login, level: s.level })),
      results: at.results,
      // when MFF shares by itself, in words
      moment: runs.sharing.moment(jobPlan(settings, row.request.files || {})),
      sharedAt: at.sharedAt,
      sharedByName: at.sharedByName,
      waitSeconds: runs.sharing.waitLeft(at),
      canShareNow: at.state === 'held' && !!project && row.status !== 'creating'
    };
  }

  // an export as a person with the export permission sees it
  function detail(row, shares) {
    const settled = runs.settle(row);
    const { settings = {}, files = {} } = settled.request;
    const progress = settled.progress || {};
    return {
      id: settled.id,
      datasetId: settled.datasetId,
      createdAt: settled.createdAt,
      createdByName: settled.createdByName,
      status: settled.status,
      state: stateWords(settled),
      stateAt: settled.stateAt,
      detail: settled.detail,
      waitSeconds: runs.waitLeft(settled),
      ...uidsOf(settled),
      projectTitle: (progress.project && progress.project.title) || settings.projectTitle ||
        (settings.project && settings.project.title) || '',
      projectDir: (progress.project && progress.project.dir) || '',
      account: progress.account || '',
      // the folder a new project was to go in
      parent: settled.request.parent || '',
      settings,
      files,
      jobs: (progress.jobs || []).map(j => ({ ...j, label: JOB_LABELS[j.key] || j.key })),
      // as exports made before 0.1.65 shared, while they were being made
      shared: progress.share || [],
      sharing: shareDetail(settled, shares.get(settled.id))
    };
  }

  // exports as the pop-up shows them, each with its sharing
  async function detailed(rows) {
    const shares = rows.length ? await store().shares() : new Map();
    return rows.map(row => detail(row, shares));
  }

  const oneDetail = async id => (await detailed([await store().get(id)]))[0];

  // for the Raw data list: the latest export of each dataset. No names, settings
  // or people: those need the export permission
  async function summaries() {
    let rows;
    try {
      rows = await store().all();
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) console.error(`[cryoem] export summaries: ${err.message}`);
      return {};
    }
    if (rows.length) runs.watch(readConfig(coreApi));
    const byDataset = {};
    let shares = new Map();
    try {
      shares = await store().shares();
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) console.error(`[cryoem] export summaries: ${err.message}`);
    }
    // newest first
    for (const row of rows) {
      const known = byDataset[row.datasetId];
      if (known) known.earlier += 1;
      else {
        const settled = runs.settle(row);
        const share = runs.sharing.settle(shares.get(row.id));
        byDataset[row.datasetId] = {
          id: row.id, createdAt: row.createdAt, state: stateWords(settled), ...uidsOf(settled), earlier: 0,
          notShared: !!share && share.state === 'held'
        };
      }
    }
    return byDataset;
  }

  router.get('/rawdata/datasets/:id/export', guard, handle('export options', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    const settings = readConfig(coreApi);
    const { candidates, unusable, capped } = found.movies;
    const rows = await store().ofDataset(found.dataset.id);
    if (rows.length) runs.watch(settings);
    return res.json({
      dataset: found.shown,
      blocked: found.blocked,
      candidates,
      suggested: suggested(candidates),
      unusable,
      capped,
      gains: found.references.gains,
      defects: found.references.defects,
      cryosparc: { configured: !!settings.connection, problem: settings.connectionProblem },
      writes: await store().readSwitch(),
      canSwitch: !!coreApi.hasPage && !!(await coreApi.hasPage(req.user, SWITCH)),
      thresholds: THRESHOLDS,
      // how many GPUs each GPU job will ask for, read again when it starts
      gpu: await readGpuLimit(coreApi, req.headers.authorization),
      shareCurationAt: runs.sharing.curationAt,
      exports: await detailed(rows),
      followProblem: runs.followProblem()
    });
  }));

  // the exports alone, asked again while the pop-up is open: the records and the
  // disc are not looked at
  router.get('/rawdata/datasets/:id/exports', guard, handle('export list', async (req, res) => {
    const rows = await store().ofDataset(toId(req.params.id));
    if (rows.length) runs.watch(readConfig(coreApi));
    return res.json({
      exports: await detailed(rows), writes: await store().readSwitch(), followProblem: runs.followProblem()
    });
  }));

  // what the form is filled in with before the whole check: the first movie the
  // pattern finds, one EPU XML and the gain's header. cryoSPARC is not asked
  router.post('/rawdata/datasets/:id/export/values', guard, express.json(), handle('export values', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    if (found.blocked) return res.status(409).json({ error: found.blocked });
    const body = req.body || {};
    const candidate = found.movies.candidates.find(c => c.key === body.candidate);
    if (!candidate) return res.status(409).json({ error: 'Choose the movies to import. The choices may have changed.' });
    const gain = typeof body.gain === 'string' ? body.gain : '';
    const badGain = await gainProblem(gain, found);
    if (badGain) return res.status(409).json({ error: badGain });
    const under = d => !candidate.sampleRoot || d.path.startsWith(`${candidate.sampleRoot}/`);
    let answer;
    try {
      answer = await disc({
        task: 'exportCheck', quick: true, dataset: found.dataset.path, pattern: candidate.pattern,
        xml: await read().epuXml(found.dataset.id, candidate.sampleRoot), gain: gain || null, parent: null,
        rawFolders: [], home: all.config.home
      }, { timeoutMs: VALUES_TIMEOUT_MS });
    } catch (err) {
      return res.status(503).json({ error: `The files could not be looked at: ${err.message}.` });
    }
    if (!answer.dataset.ok) return res.status(409).json({ error: `The dataset folder cannot be used: ${answer.dataset.why}.` });
    const full = rel => path.resolve(found.dataset.path, rel);
    const filled = prefill({
      pattern: full(candidate.pattern),
      gain: gain ? full(gain) : '',
      defects: found.references.defects.filter(under).map(d => full(d.path))
    }, answer);
    return res.json({
      candidate: candidate.key, gain, values: filled.values, warnings: filled.warnings,
      gainNamed: namedGain(answer, found.references.gains)
    });
  }));

  // the gain references of one folder the person chose, for a dataset whose own
  // gain is kept elsewhere or was not recorded. Names, sizes and dates only
  router.post('/rawdata/datasets/:id/export/gains', guard, express.json(), handle('export gain folder', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    if (found.blocked) return res.status(409).json({ error: found.blocked });
    const given = (req.body || {}).folder;
    const folder = typeof given === 'string' ? cleanPath(given) || '' : '';
    if (!folder || Buffer.byteLength(folder) > 2000 || /\p{Cc}/u.test(folder)) {
      return res.status(400).json({ error: 'That is not a usable folder.' });
    }
    const agreed = await coreCheck(coreApi, folder);
    if (agreed.problem) return res.status(400).json({ error: agreed.problem });
    let answer;
    try {
      answer = await disc({ task: 'gainFiles', folder, home: all.config.home }, { timeoutMs: VALUES_TIMEOUT_MS });
    } catch (err) {
      return res.status(503).json({ error: `The folder could not be looked at: ${err.message}.` });
    }
    if (!answer.ok) return res.status(409).json({ error: `That folder cannot be used: ${answer.problem}.` });
    return res.json({ folder, gains: answer.gains, links: answer.links, capped: answer.capped });
  }));

  // starts a check of one pattern. Everything but the parent folder is chosen
  // from what the records offer: no path or pattern is taken as typed
  router.post('/rawdata/datasets/:id/export/check', guard, express.json(), handle('export check', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    if (found.blocked) return res.status(409).json({ error: found.blocked });
    const body = req.body || {};
    const candidate = found.movies.candidates.find(c => c.key === body.candidate);
    if (!candidate) return res.status(409).json({ error: 'Choose the movies to import. The choices may have changed.' });
    const gain = typeof body.gain === 'string' ? body.gain : '';
    const badGain = await gainProblem(gain, found);
    if (badGain) return res.status(409).json({ error: badGain });
    let parent = '';
    if (typeof body.parent === 'string' && body.parent) {
      parent = cleanPath(body.parent) || '';
      if (!parent || Buffer.byteLength(parent) > 2000 || /\p{Cc}/u.test(parent)) {
        return res.status(400).json({ error: 'The folder for a new project is not a usable path.' });
      }
      const agreed = await coreCheck(coreApi, parent);
      if (agreed.problem) return res.status(400).json({ error: agreed.problem });
    }
    // the defect files of the same sample
    const under = d => !candidate.sampleRoot || d.path.startsWith(`${candidate.sampleRoot}/`);
    const request = {
      dataset: { id: found.dataset.id, path: found.dataset.path },
      candidate,
      xml: await read().epuXml(found.dataset.id, candidate.sampleRoot),
      gain,
      defects: found.references.defects.filter(under).map(d => d.path),
      parent,
      rawFolders: await rawFoldersOf(all, found.dataset.path),
      home: all.config.home
    };
    try {
      return res.status(202).json({
        check: running.start({ userId: req.user.id, config: readConfig(coreApi), request })
      });
    } catch (err) {
      if (!(err instanceof Busy)) throw err;
      return res.status(409).json({ error: err.message, checkId: err.checkId });
    }
  }));

  router.get('/rawdata/export/checks/:checkId', guard, handle('export check state', async (req, res) => {
    const check = running.get(req.params.checkId, req.user.id);
    if (!check) {
      return res.status(404).json({
        error: 'That check is not kept any more (MFF may have restarted). Run it again.', code: 'check_gone'
      });
    }
    return res.json({ check });
  }));

  // the groups given by hand on the cryoSPARC page, for folders whose names
  // name no group
  async function handGroups() {
    try {
      return (await createCsStore(coreApi.pool).listFolders())
        .filter(f => f.groupId !== null).map(f => ({ path: f.path, groupId: Number(f.groupId) }));
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) console.error(`[cryoem] export hand groups: ${err.message}`);
      return [];
    }
  }

  // the folders added on the cryoSPARC tab, as they are now
  async function tabFolders({ config, folders }) {
    try {
      const mounts = mountsReader();
      return (await folders.list('cryosparc')).map(f => ({ path: f.path, away: awayReason(f, mounts, config) }));
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) throw err;
      return [];
    }
  }

  // cryoSPARC's projects, people and lanes, for the form, with MFF's groups and
  // the folders a new project could go in. Reads only
  router.get('/rawdata/export/cryosparc', guard, handle('export cryoSPARC lists', async (req, res) => {
    const lists = await lookUp(readConfig(coreApi), { fresh: req.query.fresh === '1' });
    if (lists.problem) return res.json(lists);
    const folders = coreApi.serverFolders;
    return res.json(await withGroups(lists, {
      directory: await coreDirectory(coreApi),
      hand: await handGroups(),
      added: await tabFolders(theParts()),
      home: theParts().config.home,
      list: folders && typeof folders.list === 'function' ? dir => folders.list(dir) : null
    }));
  }));

  // whether exports may create anything in cryoSPARC. Switching on names the
  // account the person saw, and MFF must be signed in as it
  router.post('/rawdata/export/switch', switchGuard, express.json(), handle('export switch', async (req, res) => {
    const body = req.body || {};
    if (typeof body.on !== 'boolean') return res.status(400).json({ error: 'Say whether to switch it on or off.' });
    let account = '';
    if (body.on) {
      const lists = await lookUp(readConfig(coreApi), { fresh: true });
      if (lists.problem) return res.status(409).json({ error: lists.problem });
      if (typeof body.account !== 'string' || body.account !== lists.me.name) {
        return res.status(409).json({
          error: `MFF is signed in to cryoSPARC as "${lists.me.name}". Look at the account again before switching on.`
        });
      }
      account = lists.me.name;
    }
    await store().setSwitch({
      on: body.on, account, userId: req.user.id, userName: req.user.name || req.user.username || '', at: Date.now()
    });
    console.log(`[cryoem] export: creating in cryoSPARC switched ${body.on ? 'on' : 'off'} by user ${req.user.id}`);
    return res.json({ writes: await store().readSwitch() });
  }));

  // starts an export from a check that passed
  router.post('/rawdata/datasets/:id/export', guard, express.json(), handle('export start', async (req, res) => {
    const all = theParts();
    const id = toId(req.params.id);
    const no = (error, extra = {}) => res.status(409).json({ error, ...extra });
    if (starting.has(id)) return no('An export of this dataset is being started.');
    starting.add(id);
    try {
      const found = await offered(all, id);
      if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
      if (found.blocked) return no(found.blocked);
      const writes = await store().readSwitch();
      if (!writes.on) return no('Creating in cryoSPARC is switched off.');
      // fails here, before anything is made, where its table is not there yet
      await store().shares();
      const rows = (await store().ofDataset(id)).map(runs.settle);
      if (rows.some(runs.unfinished)) {
        return no('An export of this dataset is not finished. Let it go on, or mark it as checked, first.');
      }
      const body = req.body || {};
      if (rows.length && body.acknowledged !== true) {
        return no('This dataset has been exported before. Say that you have seen that.', { acknowledge: true });
      }
      const form = body.form && typeof body.form === 'object' ? body.form : {};
      const newProject = form.mode !== 'existing';
      const ticket = running.ticket(body.checkId, req.user.id, { datasetId: id, newProject });
      if (ticket.problem) return no(ticket.problem);
      const { check, request } = ticket;
      const candidate = found.movies.candidates.find(c => c.key === request.candidate.key);
      if (!candidate || candidate.pattern !== request.candidate.pattern ||
        (await gainProblem(request.gain, found))) {
        return no('The records have changed since the check. Run the check again.');
      }
      const config = readConfig(coreApi);
      const lists = await lookUp(config, { fresh: true });
      if (lists.problem) return no(lists.problem);
      if (lists.me.name !== writes.account) {
        return no(`MFF is signed in to cryoSPARC as "${lists.me.name}", but creating was switched on for ` +
          `"${writes.account}".`);
      }
      const valueOf = key => (check.values.find(v => v.key === key) || {}).value || '';
      const files = {
        pattern: path.join(found.dataset.path, request.candidate.pattern),
        gain: request.gain ? path.resolve(found.dataset.path, request.gain) : '',
        defect: valueOf('defect_path')
      };
      // asked now, with the person's own sign-in, and only for GPU jobs
      const gpu = (form.motion || {}).on === true ? await readGpuLimit(coreApi, req.headers.authorization) : null;
      const result = readSettings(form, {
        gpu,
        eer: extensionOf(files.pattern) === 'eer',
        frames: Number(valueOf('frames')) || null,
        gain: files.gain,
        defect: files.defect
      }, {
        lanes: lists.lanes, projects: lists.projects, users: lists.users, ownerId: lists.me.id, readOnly: lists.readOnly
      });
      if (result.problems) return res.status(400).json({ error: result.problems.join(' '), problems: result.problems });
      const parent = newProject ? request.parent : '';
      running.use(body.checkId);
      const exportId = await runs.start({
        user: req.user,
        config,
        datasetId: id,
        datasetPath: found.dataset.path,
        marker: randomBytes(8).toString('hex'),
        request: {
          settings: result.settings, files, parent, movies: check.match.count, pattern: request.candidate.pattern
        },
        discRequest: {
          task: 'exportCheck', dataset: found.dataset.path, pattern: request.candidate.pattern, xml: null, gain: null,
          parent: parent || null, rawFolders: await rawFoldersOf(all, found.dataset.path), home: all.config.home
        }
      });
      return res.status(202).json({ export: await oneDetail(exportId) });
    } finally {
      starting.delete(id);
    }
  }));

  // an export that stopped, found again
  async function unfinishedOne(req, res) {
    const row = await store().get(toId(req.params.exportId));
    if (!row) {
      res.status(404).json({ error: 'That export is not listed.' });
      return null;
    }
    const settled = runs.settle(row);
    if (runs.isActive(row.id) || !['stopped', 'unknown'].includes(settled.status)) {
      res.status(409).json({ error: 'That export is not stopped.' });
      return null;
    }
    return settled;
  }

  router.post('/rawdata/exports/:exportId/continue', guard, handle('export continue', async (req, res) => {
    const all = theParts();
    const row = await unfinishedOne(req, res);
    if (!row) return undefined;
    const no = error => res.status(409).json({ error });
    const wait = runs.waitLeft(row);
    if (wait) {
      return no(`cryoSPARC may still be doing what was last asked. Look in cryoSPARC, and try again in ${wait} seconds.`);
    }
    if (!(await store().readSwitch()).on) return no('Creating in cryoSPARC is switched off.');
    const importMade = (row.progress.jobs || []).some(j => j.key === 'import' && j.uid);
    if (!importMade) {
      // the movies will be looked at again: the dataset must still be usable
      const found = await offered(all, row.datasetId);
      if (!found || found.blocked) return no(found ? found.blocked : 'That dataset is not listed any more.');
    }
    const projectMade = !!row.progress.project;
    await runs.resume({
      user: req.user,
      config: readConfig(coreApi),
      row,
      discRequest: {
        task: 'exportCheck', dataset: row.datasetPath, pattern: row.request.pattern, xml: null, gain: null,
        parent: projectMade ? null : (row.request.parent || null),
        rawFolders: await rawFoldersOf(all, row.datasetPath), home: all.config.home
      }
    });
    return res.status(202).json({ export: await oneDetail(row.id) });
  }));

  // "Mark as checked": a person has looked in cryoSPARC. What is there stays
  // there, and another export of the dataset can be made
  router.post('/rawdata/exports/:exportId/close', guard, handle('export close', async (req, res) => {
    const row = await unfinishedOne(req, res);
    if (!row) return undefined;
    await runs.close(row);
    console.log(`[cryoem] export ${row.id}: marked as checked by user ${req.user.id}`);
    return res.json({ export: await oneDetail(row.id) });
  }));

  // "Share now": a person has seen why MFF did not share a new project by itself
  router.post('/rawdata/exports/:exportId/share', guard, handle('export share now', async (req, res) => {
    const no = error => res.status(409).json({ error });
    const row = await store().get(toId(req.params.exportId));
    if (!row) return res.status(404).json({ error: 'That export is not listed.' });
    const share = runs.sharing.settle(await store().shareOf(row.id));
    if (!share) return no('That export asked for no sharing.');
    if (share.state === 'shared') return no('It has been shared already.');
    if (share.state !== 'held') return no('MFF shares it by itself once the jobs are finished.');
    const settled = runs.settle(row);
    if (runs.isActive(row.id) || settled.status === 'creating') return no('The export is still being made.');
    if (!(settled.progress || {}).project) return no('This export made no project, so there is nothing to share.');
    const wait = runs.sharing.waitLeft(share);
    if (wait) {
      return no(`cryoSPARC may still be doing what was last asked. Look in cryoSPARC, and try again in ${wait} seconds.`);
    }
    if (!(await store().readSwitch()).on) return no('Creating in cryoSPARC is switched off.');
    const config = readConfig(coreApi);
    if (!config.connection) return no(config.connectionProblem);
    console.log(`[cryoem] export ${row.id}: "Share now" by user ${req.user.id}`);
    if (!(await runs.shareNow({ user: req.user, config, row: settled, share }))) {
      return no('It is being shared at this moment.');
    }
    return res.json({ export: await oneDetail(row.id) });
  }));

  return { checks: running, runs, summaries };
}

module.exports = { addExportRoutes, blockedExport, stateWords, EXPORT, SWITCH };
