// cryoSPARC's projects, classified for a person to check (../cryosparc/classify.js),
// and a workspace's jobs summed up for the AI module (../export/workspaceSummary.js).
// Reads only: nothing in cryoSPARC, on the discs or in MFF is changed.
//
//   GET /cryosparc/classification                                the cryoSPARC tab's Classification view
//   GET /external/cryosparc/classification                       the same, for the AI module, without paths
//   GET /external/cryosparc/projects/:uid/workspaces/:wuid/summary   for the AI module
//
// Who sees what: a person sees only the projects cryoSPARC shares with them (as
// owner, with full access or read-only); administrators, developers and whoever
// is the cryoSPARC account MFF signs in with see all of them.
const express = require('express');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');
const { CryosparcError } = require('../cryosparc/client');
const { createWriter } = require('../export/client');
const { createStore } = require('../cryosparc/store');
const { cryosparcUserOf } = require('../export/lookup');
const { TESTED_VERSIONS } = require('../export/checks');
const { classify, visibleTo } = require('../cryosparc/classify');
const { summariseJob, filesToCheck } = require('../export/workspaceSummary');
const { runWorker } = require('../cryosparc/runWorker');
const { readMounts, sameDisc } = require('../cryosparc/mounts');
const { blockedReason, mountOf } = require('../folders/folders');
const { holding } = require('../utils/access');
const { onlyAi } = require('./aiExport');
const { scrub } = require('../export/scrub');

const PAGES = ['cryosparc', 'cryosparc_manage'];
const AI_PAGES = ['cryosparc', 'cryosparc_manage', 'cryosparc_export'];
const KEEP_MS = 60 * 1000;
const FILES_TIMEOUT_MS = 2 * 60 * 1000;
const PROJECT_UID = /^P\d{1,9}$/;
const WORKSPACE_UID = /^W\d{1,9}$/;
const ALL_ROLES = ['administrator', 'developer'];

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'This page can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const asSelf = (req, res, next) => (req.user.viewAs
  ? res.status(403).json({ error: 'Not while viewing as someone else.' })
  : next());

function buildClassifyRouter(coreApi, {
  datasets = async () => [], clientFor = createWriter, run = runWorker, mountsReader = readMounts, now = Date.now
} = {}) {
  const router = express.Router();
  let kept = null;
  let folderStore = null;
  const folders = () => {
    if (!folderStore) folderStore = createStore(coreApi.pool);
    return folderStore;
  };

  const handle = (name, act) => async (req, res) => {
    try {
      await act(req, res);
    } catch (err) {
      if (err instanceof CryosparcError) {
        res.status(503).json({ error: err.message });
        return;
      }
      console.error(`[cryoem] ${name}: ${err.stack || err.message}`);
      res.status(500).json({
        error: err.errno === NO_SUCH_TABLE ? missingTable(err) : 'The request failed on the server.',
        code: 'server_error'
      });
    }
  };

  // a signed-in client on a cryoSPARC release the calls were worked out on
  async function signedIn() {
    const config = readConfig(coreApi);
    if (!config.connection) return { problem: config.connectionProblem };
    const client = clientFor(config.connection);
    const version = await client.version();
    if (!TESTED_VERSIONS.includes(version)) {
      return { problem: `cryoSPARC reports version ${version}, and these reads were worked out on ${TESTED_VERSIONS.join(', ')} only.` };
    }
    await client.signIn();
    const me = await client.me();
    return { config, client, me, users: await client.users() };
  }

  // Everything classified, as cryoSPARC and MFF say now; kept a minute
  async function everything(fresh) {
    if (!fresh && kept && now() - kept.at < KEEP_MS) return kept.answer;
    const found = await signedIn();
    if (found.problem) return found;
    const { client, me, users } = found;
    const [projects, imports, sets, places, accounts] = await Promise.all([
      client.everyProject(), client.importJobs(), datasets(), folders().listFolders(),
      typeof coreApi.listUsers === 'function' ? coreApi.listUsers() : []
    ]);
    const result = classify({
      projects, imports, users, selfId: me.id, datasets: sets, folders: places.map(f => ({ id: f.id, path: f.path })), accounts
    });
    const answer = { readAt: now(), me, users, signInEmail: found.config.connection.email, result };
    kept = { at: now(), answer };
    return answer;
  }

  // { all: true } or { csId, why }
  function viewerOf(user, { me, users, signInEmail }) {
    if ((user.roles || []).some(r => ALL_ROLES.includes(String(r).toLowerCase()))) return { all: true };
    const cs = cryosparcUserOf(user, { me, users }, signInEmail);
    if (cs.signedIn) return { all: true };
    return { csId: cs.id, why: cs.id ? '' : 'MFF found no cryoSPARC user for you, so no project is shown.' };
  }

  const need = coreApi.requirePage ? coreApi.requirePage(PAGES)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for this page.' });
  router.get('/cryosparc/classification', coreApi.authenticateToken, need, directUserOnly,
    handle('cryoSPARC classification', async (req, res) => {
      const all = await everything(req.query.fresh === '1');
      if (all.problem) return res.status(503).json({ error: all.problem });
      const viewer = viewerOf(req.user, all);
      const shown = visibleTo(all.result, viewer);
      return res.json({ readAt: all.readAt, seesAll: !!viewer.all, why: viewer.why || '', ...shown });
    }));

  const forAi = [coreApi.authenticateToken, onlyAi, asSelf, holding(coreApi, AI_PAGES)];

  // for the AI: no paths, no addresses
  const aiProject = p => ({
    uid: p.uid,
    title: p.title,
    state: p.state,
    createdAt: p.createdAt,
    folderId: p.folder ? p.folder.id : null,
    classification: p.classification,
    datasets: p.datasets.map(d => ({ id: d.id, name: d.name, match: d.match })),
    imports: p.imports.map(i => ({
      job: i.job, workspaces: i.workspaces, folderName: i.folderName, match: i.match,
      dataset: i.dataset ? { id: i.dataset.id, name: i.dataset.name } : null,
      choices: i.choices.map(c => ({ id: c.id, name: c.name })), why: i.why
    })),
    people: p.people.map(x => ({ login: x.login, name: x.name, level: x.level, mffUsername: x.mff ? x.mff.username : null })),
    proposedOwner: p.proposedOwner ? { login: p.proposedOwner.login, mffUsername: p.proposedOwner.mff ? p.proposedOwner.mff.username : null } : null,
    ownerWhy: p.ownerWhy
  });

  router.get('/external/cryosparc/classification', ...forAi, handle('AI classification', async (req, res) => {
    const all = await everything(false);
    if (all.problem) return res.status(503).json({ error: all.problem });
    const viewer = viewerOf(req.user, all);
    const shown = visibleTo(all.result, viewer);
    const wanted = typeof req.query.project === 'string' && PROJECT_UID.test(req.query.project) ? req.query.project : '';
    return res.json(scrub({
      readAt: new Date(all.readAt).toISOString(),
      ...(viewer.why ? { why: viewer.why } : {}),
      projects: shown.projects.filter(p => !wanted || p.uid === wanted).map(aiProject)
    }));
  }));

  // the files of the jobs, or why they were not looked at
  async function discCheck(config, dir, jobs) {
    if (!dir) return { why: 'cryoSPARC names no folder for the project.' };
    const blocked = blockedReason(dir, config);
    if (blocked) return { why: `Its folder was not looked at: ${blocked}.` };
    const folder = (await folders().listFolders()).find(f => f.path === dir);
    if (!folder || !folder.share) return { why: 'The cryoSPARC tab has not seen this project\'s files, so its disc is not known.' };
    if (!sameDisc(mountOf(mountsReader(), dir), folder)) return { why: 'The disc the project\'s files were seen on is not mounted.' };
    try {
      const answer = await run({ task: 'jobFiles', dir, jobs: jobs.map(j => ({ uid: j.uid, files: filesToCheck(j) })), timeoutMs: FILES_TIMEOUT_MS },
        { timeoutMs: FILES_TIMEOUT_MS + 15000 });
      return { found: answer.results };
    } catch (err) {
      return { why: `The folder could not be looked at: ${err.message}.` };
    }
  }

  router.get('/external/cryosparc/projects/:uid/workspaces/:wuid/summary', ...forAi, handle('AI workspace summary', async (req, res) => {
    const { uid, wuid } = req.params;
    if (!PROJECT_UID.test(uid) || !WORKSPACE_UID.test(wuid)) return res.status(400).json({ error: 'That is not a cryoSPARC project and workspace.' });
    const found = await signedIn();
    if (found.problem) return res.status(503).json({ error: found.problem });
    const { config, client } = found;
    const project = await client.project(uid);
    const viewer = viewerOf(req.user, { ...found, signInEmail: config.connection.email });
    const people = project ? [project.ownerId, ...project.fullAccess, ...project.readOnly] : [];
    // one that may not be seen is not said to exist
    if (!project || project.removed === 'deleted' || (!viewer.all && !(viewer.csId && people.includes(viewer.csId)))) {
      return res.status(404).json({ error: `There is no project ${uid} that you can see.` });
    }
    const jobs = (await client.workspaceRecords(uid, wuid)).filter(j => !j.deleted && j.workspaces.includes(wuid))
      .sort((a, b) => Number(a.uid.slice(1)) - Number(b.uid.slice(1)));
    const registers = new Map();
    for (const type of new Set(jobs.map(j => j.type))) {
      try {
        registers.set(type, await client.registerOf(uid, type));
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
        registers.set(type, null);
      }
    }
    const disc = await discCheck(config, project.dir, jobs);
    const problems = [];
    if (disc.why) problems.push(disc.why);
    if ([...registers.values()].some(r => !r)) problems.push('The defaults of some job types could not be read: those jobs list every parameter set.');
    return res.json(scrub({
      project: { uid: project.uid, title: project.title },
      workspace: wuid,
      jobs: jobs.map(j => summariseJob(j, registers.get(j.type), disc.found ? disc.found[j.uid] || null : null)),
      problems
    }));
  }));

  return router;
}

module.exports = { buildClassifyRouter };
