// What the AI module (module id "ai") may ask of this module for a person, under
// /external. It is NOT the Raw data tab's or the cryoSPARC tab's own door: those
// refuse every delegated call (directUserOnly).
//
//   Read only:
//     GET  /external/cryosparc/projects
//     GET  /external/cryosparc/projects/:uid/workspaces
//     GET  /external/cryosparc/projects/:uid/workspaces/:wuid/jobs
//     GET  /external/rawdata/datasets?search=&limit=
//     GET  /external/rawdata/datasets/:id/export-options
//     GET  /external/rawdata/datasets/:id/exports
//   Writing, in two steps so that the person confirms exactly what is queued:
//     POST /external/rawdata/datasets/:id/export-plans      checks, makes nothing
//     POST /external/rawdata/export-plans/:planId/start     the Export button's own code
//   What is left out of a plan is what the person's window would send
//   (../export/standard.js). A start with carryOn and the person's click opens a
//   run (./aiJobs.js).
//   Single cryoSPARC jobs from an allow-list, and a job's results: ./aiJobs.js
//   Which microscope data came from, as evidence and nothing more: ./aiMicroscope.js
//
// Core lets a delegated call past the module's page grants, so each route asks
// for the person's own rights here: the Raw data pages for datasets, and
// cryosparc_export for everything that is the export's (including the cryoSPARC
// lists). Nobody is acted for while "viewing as" someone else.
const { randomBytes } = require('crypto');
const { readConfig } = require('../cryosparc/config');
const { movieCount } = require('../rawdata/view');
const { jobPlan } = require('../export/plan');
const { createAiJobStore } = require('../export/aiJobStore');
const { createAiRunStore } = require('../export/aiRunStore');
const { completed } = require('../export/standard');
const { addAiJobRoutes, CLICK_TOKEN } = require('./aiJobs');
const { addMicroscopeRoutes } = require('./aiMicroscope');

const VIEW = ['rawdata', 'rawdata_manage'];
const EXPORT = ['cryosparc_export'];
const MODULE = 'ai';
const PLAN_KEEP_MS = 15 * 60 * 1000;
const MAX_PLANS = 200;
const MAX_PLANS_EACH = 10;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const CONFIRMATION_MAX = 300;

const PROJECT_UID = /^P\d{1,9}$/;
const WORKSPACE_UID = /^W\d{1,9}$/;

// shown of a job in a plan: what the person decides on
const KEY_VALUES = {
  import: ['psize_A', 'accel_kv', 'cs_mm', 'total_dose_e_per_A2'],
  pick: ['diameter', 'diameter_max', 'use_ellipse'],
  extract: ['box_size_pix', 'bin_size_pix'],
  motion: ['compute_num_gpus'],
  ctf: ['compute_num_gpus', 'amp_contrast'],
  curate: ['auto_threshold_ctf_fit_to_A']
};

const PICKING_FIELDS = {
  'form.pick': '{ on, minDiameterA, maxDiameterA, elliptical }: Blob Picker after the Junk Detector. Needs curate on',
  'form.extract': '{ on, boxPx, fourierCropPx }: leave boxPx and fourierCropPx empty to have them worked out from the largest diameter'
};
const NO_GAIN_CHOSEN = 'Choose the gain reference, or None (gain: "").';

function onlyAi(req, res, next) {
  const by = req.user && req.user.backgroundBy;
  if (req.delegatedFrom !== MODULE || !req.user || (by && by !== MODULE)) {
    return res.status(403).json({ error: 'This is for the AI chat only.', code: 'ai_only' });
  }
  return next();
}

function addAiRoutes(router, {
  coreApi, guards, handle, theParts, oneDataset, showing, listed, toId, express, optionsFor, valuesFor,
  listsFor, lookUp, store, detailed, summaries, startExport, clientFor, earlierDiameters, aiJobStore = null,
  datasetEvidence = null, runStore = null, worker = undefined
}) {
  let theRuns = null;
  const runs = runStore || (() => {
    if (!theRuns) theRuns = createAiRunStore(coreApi.pool);
    return theRuns;
  });
  // what completes a plan as the person's window would
  const parts = {
    optionsFor, valuesFor, listsFor, earlierDiameters,
    datasetOf: async id => ((await oneDataset(theParts(), id)) || {}).dataset || null
  };
  let jobs = null;
  // every group of pages must have one the person has: the person's own rights
  const mayUse = groups => async (req, res, next) => {
    try {
      if (typeof coreApi.hasPage !== 'function') throw new Error('this MFF-core cannot check the pages');
      for (const group of groups) {
        // anything but a look needs write on the export page
        const level = req.method !== 'GET' && group === EXPORT ? [{ level: 'write' }] : [];
        const has = await Promise.all(group.map(page => coreApi.hasPage(req.user, page, ...level)));
        if (!has.some(answer => answer === true)) {
          return res.status(403).json({ error: 'You do not have the right to use that.', code: 'no_page_right' });
        }
      }
      return next();
    } catch (err) {
      console.error(`[cryoem] AI routes: rights not checked: ${err.message}`);
      return res.status(403).json({ error: 'Your rights could not be checked.', code: 'no_page_right' });
    }
  };
  const has = async (user, pages) => {
    try {
      if (typeof coreApi.hasPage !== 'function') return false;
      return (await Promise.all(pages.map(page => coreApi.hasPage(user, page)))).some(answer => answer === true);
    } catch (err) {
      return false;
    }
  };
  const guard = (...groups) => [coreApi.authenticateToken, onlyAi, guards.asSelf, mayUse(groups)];
  const forDataset = guard(VIEW, EXPORT);

  // ---- cryoSPARC, read only. Only projects the export itself offers ----

  async function projectsOf(user) {
    const answer = await listsFor(user, true);
    if (answer.problem) return { problem: answer.problem };
    const mine = answer.projects.map(p => ({
      id: p.id,
      uid: p.uid,
      title: p.title,
      folder: p.dir,
      group: p.groupName || '',
      groupId: p.groupId === undefined ? null : p.groupId,
      state: 'active',
      owner: answer.me.name,
      // a new workspace goes in with an export, which needs the person to be the one MFF can make jobs for
      canWrite: !answer.submitProblem,
      ...(answer.submitProblem ? { cannotWriteWhy: answer.submitProblem } : {})
    }));
    return { answer, projects: mine };
  }

  router.get('/external/cryosparc/projects', guard(EXPORT), handle('ai projects', async (req, res) => {
    const found = await projectsOf(req.user);
    if (found.problem) return res.status(503).json({ error: found.problem });
    return res.json({ projects: found.projects });
  }));

  // a signed-in read-only client, for a project the person may see
  async function cryosparcFor(req, res, given = req.params.uid) {
    const uid = String(given);
    if (!PROJECT_UID.test(uid)) {
      res.status(400).json({ error: 'That is not a cryoSPARC project id.' });
      return null;
    }
    const config = readConfig(coreApi);
    const lists = await lookUp(config, { fresh: true });
    if (lists.problem) {
      res.status(503).json({ error: lists.problem });
      return null;
    }
    if (!lists.projects.some(p => p.uid === uid)) {
      res.status(404).json({ error: 'That project is not one MFF offers for exports.' });
      return null;
    }
    const client = clientFor(config.connection);
    await client.signIn();
    return { client, uid };
  }

  router.get('/external/cryosparc/projects/:uid/workspaces', guard(EXPORT), handle('ai workspaces', async (req, res) => {
    const found = await cryosparcFor(req, res);
    if (!found) return null;
    const workspaces = await found.client.workspaces(found.uid);
    return res.json({ project: found.uid, workspaces });
  }));

  router.get('/external/cryosparc/projects/:uid/workspaces/:wuid/jobs', guard(EXPORT), handle('ai jobs', async (req, res) => {
    if (!WORKSPACE_UID.test(String(req.params.wuid))) return res.status(400).json({ error: 'That is not a workspace id.' });
    const found = await cryosparcFor(req, res);
    if (!found) return null;
    const jobs = await found.client.jobsIn(found.uid, req.params.wuid);
    return res.json({
      project: found.uid,
      workspace: req.params.wuid,
      // the job's parameters and wiring stay in cryoSPARC
      jobs: jobs.map(j => ({
        uid: j.uid, type: j.type, title: j.title, status: j.status, queueStatus: j.queueStatus, queueMessage: j.queueMessage,
        error: j.error, createdAt: j.createdAt, startedAt: j.startedAt, endedAt: j.endedAt
      }))
    });
  }));

  // ---- Raw data, read only ----

  router.get('/external/rawdata/datasets', guard(VIEW), handle('ai datasets', async (req, res) => {
    const all = theParts();
    const words = String(typeof req.query.search === 'string' ? req.query.search : '').toLowerCase().split(/\s+/)
      .filter(Boolean).slice(0, 8);
    const asked = /^\d{1,3}$/.test(String(req.query.limit)) ? Number(req.query.limit) : DEFAULT_LIMIT;
    const limit = Math.min(Math.max(asked, 1), MAX_LIMIT);
    const { added, datasets } = await listed(all);
    const matching = datasets.filter(d => {
      const text = `${d.name} ${d.path}`.toLowerCase();
      return words.every(w => text.includes(w));
    });
    const picked = matching.slice(0, limit);
    const { show } = await showing(all, added, picked);
    const latest = await summaries();
    const squares = await all.store.gridSquareCounts(picked.filter(d => d.files !== null && d.files !== undefined).map(d => d.id));
    return res.json({
      total: matching.length,
      shown: picked.length,
      datasets: picked.map(d => {
        const view = show(d);
        const last = latest[d.id] || null;
        return {
          id: view.id,
          name: view.name,
          path: view.path,
          loose: view.loose,
          state: view.state,
          why: view.why,
          scanState: view.scanState,
          scannedAt: view.scannedAt,
          files: view.files,
          bytes: view.bytes,
          // movie files, and GridSquare_<n> folders, still there; null before the first scan
          movies: movieCount(d),
          gridSquares: squares.has(Number(d.id)) ? squares.get(Number(d.id)) : null,
          latestExport: last && {
            id: last.id, createdAt: last.createdAt, state: last.state, projectUid: last.projectUid,
            workspaceUid: last.workspaceUid, earlier: last.earlier
          }
        };
      })
    });
  }));

  router.get('/external/rawdata/datasets/:id/export-options', forDataset, handle('ai export options', async (req, res) => {
    const id = toId(req.params.id);
    const options = await optionsFor(req, id);
    if (options.status !== 200) return res.status(options.status).json(options.json);
    const answer = options.json;
    // what the form is filled in with: only from the suggested movies
    let values = null;
    if (!answer.blocked && answer.suggested) {
      values = await valuesFor(id, { candidate: answer.suggested, gain: '' });
      if (values.status === 200 && values.json.gainNamed) {
        const withGain = await valuesFor(id, { candidate: answer.suggested, gain: values.json.gainNamed });
        if (withGain.status === 200) values = withGain;
      }
    }
    const lists = await listsFor(req.user, false);
    const oneFound = await oneDataset(theParts(), id);
    // exactly what the person's window would send untouched
    const standard = await completed({ ...parts, optionsFor: async () => options }, req, id, {});
    return res.json({
      ...answer,
      standard: standard.body || null,
      // particle picking: what form.pick and form.extract take, and
      // the diameters earlier processing of this sample used
      picking: {
        earlier: oneFound ? await earlierDiameters(oneFound.dataset, String(req.query.project || '')) : { found: null },
        fields: PICKING_FIELDS
      },
      values: values && (values.status === 200 ? values.json : { error: values.json.error }),
      lists: lists.problem ? { problem: lists.problem } : {
        projects: lists.projects, lanes: lists.lanes, users: lists.users, readOnly: lists.readOnly, places: lists.places,
        folderGroups: lists.folderGroups, problems: lists.problems, submitProblem: lists.submitProblem
      }
    });
  }));

  router.get('/external/rawdata/datasets/:id/exports', forDataset, handle('ai exports', async (req, res, all) => {
    const id = toId(req.params.id);
    if (!(await oneDataset(all, id))) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    return res.json({ exports: await detailed(await store().ofDataset(id)) });
  }));

  // ---- the one write: a plan, then the person's confirmation ----

  const plans = new Map();
  const sweep = () => {
    const now = Date.now();
    for (const [id, plan] of plans) if (now - plan.at > PLAN_KEEP_MS || plan.used) plans.delete(id);
  };

  const nameOf = settings => (settings.mode === 'existing'
    ? { uid: settings.project.uid, title: settings.project.title }
    : { uid: '', title: settings.projectTitle });

  // what the person is shown before they confirm: nothing in it is the AI's own
  function summaryOf(done) {
    const { found, candidate, gain, parent, newProject, settings, files, lists, defects } = done;
    const existing = !newProject ? lists.projects.find(p => p.uid === settings.project.uid) : null;
    return {
      dataset: { id: found.dataset.id, name: found.shown.name, path: found.dataset.path },
      movies: { pattern: candidate.pattern, files: candidate.files, folder: candidate.folder },
      gain: gain || null,
      defectFile: settings.import.defect ? files.defect : null,
      defectFilesFound: defects.length,
      project: { mode: settings.mode, ...nameOf(settings) },
      folder: newProject ? parent : (existing ? existing.dir : ''),
      workspace: settings.workspaceTitle,
      lane: settings.lane,
      queue: settings.queue,
      jobs: jobPlan(settings, files).map(j => ({
        key: j.key,
        label: j.label,
        values: Object.fromEntries((KEY_VALUES[j.key] || []).filter(k => j.params[k] !== undefined)
          .map(k => [k, j.params[k]])),
        ...(j.key === 'motion' || j.key === 'ctf' ? { trial: (settings[j.key] || {}).trial || null } : {}),
        ...(j.key === 'curate' ? { personCurates: false } : {})
      })),
      sharing: settings.share.map(s => ({ login: s.login, name: s.name, level: s.level }))
    };
  }

  router.post('/external/rawdata/datasets/:id/export-plans', forDataset, express.json(), handle('ai export plan', async (req, res) => {
    const id = toId(req.params.id);
    sweep();
    const mine = [...plans.values()].filter(p => p.userId === req.user.id).length;
    if (plans.size >= MAX_PLANS || mine >= MAX_PLANS_EACH) {
      return res.status(429).json({ error: 'Too many plans are waiting. Start or leave one first.' });
    }
    const given = req.body && typeof req.body === 'object' ? req.body : {};
    const filled = await completed(parts, req, id, given);
    if (filled.error) return res.status(filled.status).json({ error: filled.error, problems: [filled.error] });
    const { body } = filled;
    if (body.candidate && body.gain === null) return res.status(400).json({ error: NO_GAIN_CHOSEN, problems: [NO_GAIN_CHOSEN] });
    return startExport(req, res, {
      id,
      body,
      origin: 'ai',
      dry: async done => {
        const planId = randomBytes(16).toString('hex');
        plans.set(planId, { userId: req.user.id, datasetId: id, body, at: Date.now(), used: false });
        return { planId, expiresInSeconds: PLAN_KEEP_MS / 1000, summary: summaryOf(done), problems: [] };
      }
    });
  }));

  router.post('/external/rawdata/export-plans/:planId/start', guard(VIEW, EXPORT), express.json(), handle('ai export start', async (req, res) => {
    sweep();
    const plan = plans.get(String(req.params.planId));
    // another person's plan is not said to exist
    if (!plan || plan.userId !== req.user.id) return res.status(404).json({ error: 'That plan is not there any more. Make it again.' });
    if (plan.used) return res.status(409).json({ error: 'That plan was started already.' });
    if (Date.now() - plan.at > PLAN_KEEP_MS) {
      plans.delete(String(req.params.planId));
      return res.status(409).json({ error: 'That plan is too old. Make it again.' });
    }
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const words = typeof body.confirmation === 'string' ? body.confirmation.trim() : '';
    if (body.confirmed !== true || !words || words.length > CONFIRMATION_MAX || /\p{Cc}/u.test(words)) {
      return res.status(409).json({ error: 'The person has not confirmed this plan.', code: 'not_confirmed' });
    }
    const carryOn = body.carryOn === true;
    const token = typeof body.clickToken === 'string' ? body.clickToken : '';
    if (carryOn && !CLICK_TOKEN.test(token)) {
      return res.status(409).json({ error: 'The person has not confirmed this plan.', code: 'not_confirmed' });
    }
    // one start only: set before the export is made, put back if it was refused
    plan.used = true;
    let started = false;
    const answer = {
      status(code) { this.code = code; return this; },
      json(data) { this.data = data; started = this.code === 202; return this; }
    };
    let click = null;
    try {
      // to carry on by itself the AI needs a click this module has checked itself
      if (carryOn) {
        await runs().ofUser(req.user.id);
        click = await jobs.clickProblem(req.user.id, String(req.params.planId), plan.at, words, token);
        if (click.why) {
          plan.used = false;
          return res.status(409).json({ error: click.why, code: 'not_confirmed' });
        }
      }
      await startExport(req, answer, { id: plan.datasetId, body: plan.body, origin: 'ai', confirmation: words });
    } catch (err) {
      plan.used = false;
      throw err;
    }
    if (started) console.log(`[cryoem] AI plan ${req.params.planId} started for user ${req.user.id} (answer ${String(body.answerId || '').slice(0, 80)})`);
    else plan.used = false;
    if (!started || !carryOn) return res.status(answer.code || 500).json(answer.data || { error: 'The export was not started.' });
    const at = Date.now();
    const exportId = Number(answer.data.export.id);
    const runId = await runs().create({
      userId: req.user.id, userName: req.user.username, at, datasetId: plan.datasetId, exportId,
      confirmation: words, clickedAt: click.at
    });
    await runs().addStep(runId, { kind: 'export', at, exportId });
    console.log(`[cryoem] AI run ${runId}: opened by user ${req.user.id}'s click, with export ${exportId}`);
    return res.status(202).json({ ...answer.data, runId });
  }));

  // ---- single jobs, and their results ----

  let theJobs = null;
  jobs = addAiJobRoutes(router, {
    coreApi, guard: guard(EXPORT), handle, express, lookUp, clientFor, runStore: runs, ...(worker ? { worker } : {}),
    jobStore: aiJobStore || (() => {
      if (!theJobs) theJobs = createAiJobStore(coreApi.pool);
      return theJobs;
    })
  });

  // ---- which microscope data came from ----

  if (datasetEvidence) {
    addMicroscopeRoutes(router, {
      coreApi, handle, toId, datasetEvidence, cryosparcFor,
      // the page rights are asked for by the branch that is used
      guard: guard(),
      mayView: user => has(user, VIEW),
      mayExport: user => has(user, EXPORT),
      datasets: async () => (await listed(theParts())).datasets.map(d => ({ id: d.id, path: d.path }))
    });
  }
}

module.exports = { addAiRoutes, onlyAi };
