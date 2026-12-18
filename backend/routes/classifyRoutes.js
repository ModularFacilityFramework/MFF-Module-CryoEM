// cryoSPARC's projects, classified for a person to check (../cryosparc/classify.js),
// and a workspace's jobs summed up for the AI module (../export/workspaceSummary.js).
// Nothing in cryoSPARC or on the discs is changed. The two PUTs, for
// administrators and developers only, write the corrections into the module's
// own tables (../cryosparc/fixes.js); they are put over the automatic match,
// which stays shown next to them. A typed MFF project name that is not an MFF
// project yet is made into one, owned by the row's MFF owner, through core
// (../cryosparc/projectMaker.js); names saved before that are made into
// projects at startup and when an editor opens the view.
//
//   GET /cryosparc/classification                                the cryoSPARC tab's Classification view
//   PUT /cryosparc/classification/projects/:uid                  correct a project's datasets or owner, mark it validated
//   PUT /cryosparc/classification/accounts/:csId                 set the MFF account a cryoSPARC user is
//   PUT /cryosparc/classification/projects                       the same for many projects at once
//   PUT /cryosparc/classification/accounts                       the same for many cryoSPARC users at once
//   GET /external/cryosparc/classification                       the same, for the AI module, without paths
//   GET /external/cryosparc/projects/:uid/workspaces/:wuid/summary   for the AI module
//   GET /external/cryosparc-account                              for the cryosparc module: the cryoSPARC account of the calling MFF user
//   GET /external/cryosparc-accounts                             the same for everybody (administrators and developers only)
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
const { classify, visibleTo, applyFixes } = require('../cryosparc/classify');
const { createFixStore } = require('../cryosparc/fixes');
const { createProjectMaker } = require('../cryosparc/projectMaker');
const { summariseJob, filesToCheck } = require('../export/workspaceSummary');
const { runWorker } = require('../cryosparc/runWorker');
const { readMounts, sameDisc } = require('../cryosparc/mounts');
const { blockedReason, mountOf } = require('../folders/folders');
const { holding } = require('../utils/access');
const { onlyAi } = require('./aiExport');
const { scrub } = require('../export/scrub');

const PAGES = ['cryosparc', 'cryosparc_manage'];
// the module that may ask for the account mapping, for the person it acts for
const ACCOUNT_MODULE = 'cryosparc';
const AI_PAGES = ['cryosparc', 'cryosparc_manage', 'cryosparc_export'];
const KEEP_MS = 60 * 1000;
const FILES_TIMEOUT_MS = 2 * 60 * 1000;
const PROJECT_UID = /^P\d{1,9}$/;
const WORKSPACE_UID = /^W\d{1,9}$/;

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
  datasets = async () => [], counts = async () => new Map(), noteEditor = async () => {}, clientFor = createWriter, run = runWorker, mountsReader = readMounts, now = Date.now,
  convertAtStart = true, log = console
} = {}) {
  const router = express.Router();
  let kept = null;
  let folderStore = null;
  const folders = () => {
    if (!folderStore) folderStore = createStore(coreApi.pool);
    return folderStore;
  };
  let fixStore = null;
  const fixes = () => {
    if (!fixStore) fixStore = createFixStore(coreApi.pool);
    return fixStore;
  };
  let projectMaker = null;
  const maker = () => {
    if (!projectMaker) projectMaker = createProjectMaker(coreApi, { pool: coreApi.pool, now, log });
    return projectMaker;
  };
  // the names saved before MFF projects were made from them, once core is up
  if (convertAtStart && coreApi.pool) {
    const timer = setTimeout(() => {
      maker().convertSaved(undefined, { force: true })
        .catch(err => log.error(`[cryoem] saved MFF project names: ${err.message}`));
    }, 20 * 1000);
    if (timer.unref) timer.unref();
  }
  const listUsers = async () => coreApi.listUsers();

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
      client.everyProject(), client.importJobs(), datasets(), folders().listFolders(), listUsers()
    ]);
    const result = classify({
      projects, imports, users, selfId: me.id, datasets: sets, folders: places.map(f => ({ id: f.id, path: f.path })), accounts
    });
    const answer = { readAt: now(), me, users, signInEmail: found.config.connection.email, result, datasets: sets };
    kept = { at: now(), answer };
    return answer;
  }

  // { all: true } or { csId, why }
  function viewerOf(user, { me, users, signInEmail }) {
    if (coreApi.isAdministrator(user)) return { all: true };
    const cs = cryosparcUserOf(user, { me, users }, signInEmail);
    if (cs.signedIn) return { all: true };
    return { csId: cs.id, why: cs.id ? '' : 'MFF found no cryoSPARC user for you, so no project is shown.' };
  }

  // what was found, with the corrections made by hand over it, read each time
  async function corrected(all) {
    const [found, accounts] = await Promise.all([fixes().list(), listUsers()]);
    return applyFixes(all.result, found, { datasets: all.datasets, accounts });
  }

  const mayEdit = user => !user.viewAs && coreApi.isAdministrator(user);
  const editorOnly = (req, res, next) => (mayEdit(req.user) ? next()
    : res.status(403).json({ error: 'Only administrators and developers can correct the classification.' }));
  const byOf = user => ({ id: user.id, name: user.username || String(user.id) });
  const choosable = sets => sets.filter(d => !d.loose).map(d => ({ id: d.id, name: d.name, path: d.path }));
  // the MFF projects (core's, from the module that owns projects) one can pick,
  // with { problem } when they cannot be read; the template is not one
  async function mffProjectsFor(user) {
    try {
      const found = await coreApi.projects.list(user, { scope: 'all', includeArchived: true });
      return {
        list: (found || []).filter(p => !p.is_template).map(p => ({
          id: Number(p.id), number: p.number || '', title: p.title || '', owner: p.owner_label || '',
          ...(p.archived ? { archived: true } : {}), ...(p.is_personal ? { personal: true } : {})
        })),
        problem: ''
      };
    } catch (err) {
      console.error(`[cryoem] MFF projects for the classification: ${err.message}`);
      return { list: [], problem: 'The list of MFF projects could not be read.' };
    }
  }
  // every MFF account an owner can be, no-login ones too, in core's order
  // (first name, last name); a registration nobody has approved is not one
  const pickable = users => users.filter(u => !Number(u.registration_pending)).map(u => ({
    id: Number(u.id),
    name: [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username,
    username: u.username,
    ...(u.account_type === 'no_login' ? { noLogin: true } : {}),
    ...(u.status && u.status !== 'active' ? { inactive: true } : {})
  }));

  const need = coreApi.requirePage(PAGES);
  router.get('/cryosparc/classification', coreApi.authenticateToken, need, directUserOnly,
    handle('cryoSPARC classification', async (req, res) => {
      const all = await everything(req.query.fresh === '1');
      if (all.problem) return res.status(503).json({ error: all.problem });
      const viewer = viewerOf(req.user, all);
      const canEdit = mayEdit(req.user);
      if (canEdit) {
        noteEditor(req.user).catch(err => log.error(`[cryoem] training examples: ${err.message}`));
        await maker().convertSaved(req.user).catch(err => log.error(`[cryoem] saved MFF project names: ${err.message}`));
      }
      const shown = visibleTo(await corrected(all), viewer);
      return res.json({
        readAt: all.readAt, seesAll: !!viewer.all, why: viewer.why || '', canEdit, ...shown,
        ...(canEdit ? await (async () => {
          const projects = await mffProjectsFor(req.user);
          return {
            datasetChoices: choosable(all.datasets), people: pickable(await listUsers()), mffProjects: projects.list, mffProjectsProblem: projects.problem,
            nameProblems: maker().problems()
          };
        })() : {})
      });
    }));

  const userIdOf = value => (Number.isInteger(value) && value > 0 ? value : undefined);
  const MAX_BULK = 1000;
  const NAME_MAX = 120;

  // { change } or { error }: what a request asks to change on a project
  function projectChange(body) {
    const change = {};
    if ('datasetIds' in body) {
      const list = body.datasetIds;
      if (list !== null && (!Array.isArray(list) || list.length > 50 || !list.every(id => userIdOf(id)))) {
        return { error: 'The datasets must be a list of dataset numbers.' };
      }
      change.datasetIds = list === null ? null : [...new Set(list)];
    }
    if ('ownerUserId' in body) {
      if (body.ownerUserId !== null && !userIdOf(body.ownerUserId)) return { error: 'The owner must be an MFF account.' };
      change.ownerUserId = body.ownerUserId;
    }
    if ('validated' in body) {
      if (typeof body.validated !== 'boolean') return { error: 'Validated is yes or no.' };
      change.validated = body.validated;
    }
    if ('projectName' in body) {
      if (body.projectName !== null && typeof body.projectName !== 'string') return { error: 'The MFF project name is text.' };
      const name = [...String(body.projectName || '')].map(c => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').replace(/\s+/g, ' ').trim();
      if (name.length > NAME_MAX) return { error: `The MFF project name is longer than ${NAME_MAX} characters.` };
      change.projectName = name || null;
      change.mffProjectId = null;
    }
    // an existing MFF project: its title is the name, filled in by projectOf()
    if ('mffProjectId' in body && body.mffProjectId !== null) {
      if (!userIdOf(body.mffProjectId)) return { error: 'The MFF project must be one of MFF\'s projects.' };
      change.mffProjectId = body.mffProjectId;
      change.projectName = '';
    }
    if (!Object.keys(change).length) return { error: 'Nothing to change was sent.' };
    return { change };
  }

  // the owner set by hand a project will have after the change, or null
  const ownerAfter = (p, change) => ('ownerUserId' in change ? change.ownerUserId : (p.fix && p.fix.owner && p.owner ? p.owner.id : null));

  // An existing MFF project picked: its title becomes the name. '' or why not
  async function projectOf(change, user) {
    if (!change.mffProjectId) return '';
    const found = await coreApi.projects.get(user, change.mffProjectId).catch(() => null);
    if (!found || found.is_template) return `MFF has no project ${change.mffProjectId} that you can see.`;
    change.projectName = String(found.title || found.number || `project ${found.id}`).slice(0, NAME_MAX);
    return '';
  }

  // why the change cannot be made with what MFF has, or ''
  async function badReference(change, all) {
    if (change.datasetIds) {
      const known = new Set(choosable(all.datasets).map(d => Number(d.id)));
      const unknown = change.datasetIds.filter(id => !known.has(id));
      if (unknown.length) return `There is no dataset ${unknown.join(', ')} on the Raw data tab.`;
    }
    if (change.ownerUserId && !(await listUsers()).some(a => Number(a.id) === change.ownerUserId)) {
      return `MFF has no account ${change.ownerUserId}.`;
    }
    return '';
  }

  // What "Accept proposals" sets on one project, from what is shown now: the
  // datasets of its import jobs where each import has one, and the proposed owner.
  //   { change, why }  change is null when there is nothing to accept
  function acceptedFor(p) {
    const change = {};
    const why = [];
    if (!p.fix || !p.fix.datasets) {
      const open = p.imports.filter(i => !i.dataset);
      if (!p.imports.length) why.push('no import job');
      else if (open.length) why.push(`${open.length} import job(s) with no single dataset`);
      else if (p.imports.some(i => i.match === 'proposal')) change.datasetIds = [...new Set(p.imports.map(i => Number(i.dataset.id)))];
    }
    if (!p.fix || !p.fix.owner) {
      if (p.autoOwner && !p.autoOwner.missing) change.ownerUserId = p.autoOwner.id;
      else why.push(p.proposedOwner ? 'the proposed owner has no MFF account' : 'no proposed owner');
    }
    return { change: Object.keys(change).length ? change : null, why: why.join('; ') };
  }

  router.put('/cryosparc/classification/projects/:uid', coreApi.authenticateToken, need, directUserOnly, editorOnly, express.json(),
    handle('correct a project', async (req, res) => {
      const { uid } = req.params;
      if (!PROJECT_UID.test(uid)) return res.status(400).json({ error: 'That is not a cryoSPARC project.' });
      const asked = projectChange(req.body || {});
      if (asked.error) return res.status(400).json({ error: asked.error });
      const all = await everything(false);
      if (all.problem) return res.status(503).json({ error: all.problem });
      if (!all.result.projects.some(p => p.uid === uid)) return res.status(404).json({ error: `cryoSPARC has no project ${uid}.` });
      const bad = await badReference(asked.change, all) || await projectOf(asked.change, req.user);
      if (bad) return res.status(400).json({ error: bad });
      const change = { ...asked.change };
      let made = null;
      if (change.projectName) {
        const shown = (await corrected(all)).projects;
        const owner = ownerAfter(shown.find(p => p.uid === uid), change);
        if (!owner) return res.status(400).json({ error: 'Set or accept the MFF owner first, then the MFF project name.' });
        if (!change.mffProjectId) {
          // a typed name: the MFF project of that name, made now if there is none
          try {
            made = await maker().projectFor(req.user, change.projectName, owner, [uid]);
          } catch (err) {
            return res.status(err.status || 400).json({ error: err.message });
          }
          change.mffProjectId = made.id;
          change.projectName = made.title;
        }
      }
      const fix = await fixes().setProject(uid, change, byOf(req.user), now());
      return res.json({ fix, ...(made ? { project: made } : {}) });
    }));

  // Many projects at once: { uids, accept: true } accepts the proposals of
  // each; otherwise the same change as above for every one.
  router.put('/cryosparc/classification/projects', coreApi.authenticateToken, need, directUserOnly, editorOnly, express.json(),
    handle('correct projects', async (req, res) => {
      const body = req.body || {};
      const uids = Array.isArray(body.uids) ? [...new Set(body.uids)] : [];
      if (!uids.length || uids.length > MAX_BULK || !uids.every(u => typeof u === 'string' && PROJECT_UID.test(u))) {
        return res.status(400).json({ error: 'Choose the projects first.' });
      }
      const accept = body.accept === true;
      let asked = null;
      if (!accept) {
        const { uids: _, ...rest } = body;
        asked = projectChange(rest);
        if (asked.error) return res.status(400).json({ error: asked.error });
      }
      const all = await everything(false);
      if (all.problem) return res.status(503).json({ error: all.problem });
      if (asked) {
        const bad = await badReference(asked.change, all) || await projectOf(asked.change, req.user);
        if (bad) return res.status(400).json({ error: bad });
      }
      const list = (await corrected(all)).projects;
      const shown = new Map(list.map(p => [p.uid, p]));
      const by = byOf(req.user);
      const at = now();
      const changed = [];
      const skipped = [];
      // a name goes to the selected projects of one owner: the owner most of them have
      let nameOwner = null;
      if (asked && asked.change.projectName) {
        const tally = new Map();
        for (const uid of [...uids].sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)))) {
          const p = shown.get(uid);
          const owner = p ? ownerAfter(p, asked.change) : null;
          if (owner) tally.set(owner, (tally.get(owner) || 0) + 1);
        }
        nameOwner = [...tally].reduce((best, next) => (!best || next[1] > best[1] ? next : best), null);
        nameOwner = nameOwner ? nameOwner[0] : null;
      }
      const nameOf = id => {
        const p = list.find(x => x.owner && x.owner.id === id);
        return p ? p.owner.username || `account ${id}` : `account ${id}`;
      };
      // a typed name: one MFF project for all of them, made now if there is none
      let made = null;
      if (asked && asked.change.projectName && !asked.change.mffProjectId && nameOwner) {
        const theirs = uids.filter(uid => shown.get(uid) && ownerAfter(shown.get(uid), asked.change) === nameOwner);
        try {
          made = await maker().projectFor(req.user, asked.change.projectName, nameOwner, theirs);
        } catch (err) {
          return res.status(err.status || 400).json({ error: err.message });
        }
        asked.change = { ...asked.change, mffProjectId: made.id, projectName: made.title };
      }
      for (const uid of uids) {
        const p = shown.get(uid);
        if (!p) { skipped.push({ uid, why: 'cryoSPARC has no such project' }); continue; }
        let plan = accept ? acceptedFor(p) : { change: asked.change, why: '' };
        if (!accept && asked.change.projectName) {
          const owner = ownerAfter(p, asked.change);
          if (!owner) plan = { change: null, why: 'no MFF owner set yet' };
          else if (owner !== nameOwner) plan = { change: null, why: `owner ${nameOf(owner)}, not ${nameOf(nameOwner)}` };
          else {
            plan = { change: asked.change, why: '' };
          }
        }
        if (plan.change) {
          await fixes().setProject(uid, plan.change, by, at);
          changed.push(uid);
        }
        if (plan.why) skipped.push({ uid, why: plan.why });
      }
      return res.json({ changed: changed.length, skipped, ...(made ? { project: made } : {}) });
    }));

  // Many cryoSPARC users at once: { csIds, accept: true } keeps the automatic
  // match of each as set by hand
  router.put('/cryosparc/classification/accounts', coreApi.authenticateToken, need, directUserOnly, editorOnly, express.json(),
    handle('set accounts', async (req, res) => {
      const body = req.body || {};
      const csIds = Array.isArray(body.csIds) ? [...new Set(body.csIds)] : [];
      if (!csIds.length || csIds.length > MAX_BULK || !csIds.every(id => typeof id === 'string')) {
        return res.status(400).json({ error: 'Choose the cryoSPARC users first.' });
      }
      if (body.accept !== true) return res.status(400).json({ error: 'Nothing to change was sent.' });
      const all = await everything(false);
      if (all.problem) return res.status(503).json({ error: all.problem });
      const shown = new Map((await corrected(all)).accounts.map(a => [a.csId, a]));
      const by = byOf(req.user);
      const at = now();
      let changed = 0;
      const skipped = [];
      for (const csId of csIds) {
        const a = shown.get(csId);
        if (!a) { skipped.push({ csId, why: 'cryoSPARC has no such user' }); continue; }
        if (a.mffFix) { skipped.push({ csId, login: a.login, why: 'already set by hand' }); continue; }
        if (!a.autoMff) { skipped.push({ csId, login: a.login, why: 'no match found' }); continue; }
        await fixes().setAccount(csId, a.login, { mffUserId: a.autoMff.id }, by, at);
        changed += 1;
      }
      return res.json({ changed, skipped });
    }));

  router.put('/cryosparc/classification/accounts/:csId', coreApi.authenticateToken, need, directUserOnly, editorOnly, express.json(),
    handle('set an account', async (req, res) => {
      const { csId } = req.params;
      const body = req.body || {};
      const automatic = body.automatic === true;
      if (!automatic && !(body.mffUserId === null || userIdOf(body.mffUserId))) {
        return res.status(400).json({ error: 'Choose an MFF account, no account, or the automatic match.' });
      }
      const all = await everything(false);
      if (all.problem) return res.status(503).json({ error: all.problem });
      const csUser = all.users.find(u => u.id === csId);
      if (!csUser) return res.status(404).json({ error: 'cryoSPARC has no such user.' });
      if (!automatic && body.mffUserId && !(await listUsers()).some(a => Number(a.id) === body.mffUserId)) {
        return res.status(400).json({ error: `MFF has no account ${body.mffUserId}.` });
      }
      const fix = await fixes().setAccount(csId, csUser.login, { mffUserId: automatic ? null : body.mffUserId, automatic },
        byOf(req.user), now());
      return res.json({ fix });
    }));

  const forAi = [coreApi.authenticateToken, onlyAi, asSelf, holding(coreApi, AI_PAGES)];

  // for the AI: no paths, no addresses
  const aiProject = (p, counted = new Map()) => ({
    uid: p.uid,
    title: p.title,
    state: p.state,
    createdAt: p.createdAt,
    folderId: p.folder ? p.folder.id : null,
    classification: p.classification,
    validated: !!p.validated,
    mffProject: p.mffProject ? p.mffProject.name : null,
    mffProjectId: p.mffProject ? p.mffProject.projectId : null,
    // movies and gridSquares: what the Raw data scan found in the dataset (null before its first scan)
    datasets: p.datasets.map(d => ({
      id: d.id, name: d.name, match: d.match,
      movies: counted.has(Number(d.id)) ? counted.get(Number(d.id)).movies : null,
      gridSquares: counted.has(Number(d.id)) ? counted.get(Number(d.id)).gridSquares : null
    })),
    imports: p.imports.map(i => ({
      job: i.job, workspaces: i.workspaces, folderName: i.folderName, match: i.match,
      dataset: i.dataset ? { id: i.dataset.id, name: i.dataset.name } : null,
      choices: i.choices.map(c => ({ id: c.id, name: c.name })), why: i.why
    })),
    people: p.people.map(x => ({ login: x.login, name: x.name, level: x.level, mffUsername: x.mff ? x.mff.username : null })),
    proposedOwner: p.proposedOwner ? { login: p.proposedOwner.login, mffUsername: p.proposedOwner.mff ? p.proposedOwner.mff.username : null } : null,
    ownerWhy: p.ownerWhy,
    owner: p.owner ? { mffUsername: p.owner.username || null, how: p.owner.how } : null
  });

  router.get('/external/cryosparc/classification', ...forAi, handle('AI classification', async (req, res) => {
    const all = await everything(false);
    if (all.problem) return res.status(503).json({ error: all.problem });
    const viewer = viewerOf(req.user, all);
    const shown = visibleTo(await corrected(all), viewer);
    const wanted = typeof req.query.project === 'string' && PROJECT_UID.test(req.query.project) ? req.query.project : '';
    const projects = shown.projects.filter(p => !wanted || p.uid === wanted);
    const used = new Set(projects.flatMap(p => p.datasets.map(d => Number(d.id))));
    const counted = used.size ? await counts(all.datasets.filter(d => used.has(Number(d.id)))) : new Map();
    return res.json(scrub({
      readAt: new Date(all.readAt).toISOString(),
      ...(viewer.why ? { why: viewer.why } : {}),
      projects: projects.map(p => aiProject(p, counted))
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

  // ---- which cryoSPARC account an MFF user is, for the cryosparc module. Read only,
  // the same match as the Classification page (same user name, else same e-mail,
  // then what was set by hand over it). ----
  const forAccounts = [coreApi.authenticateToken, (req, res, next) => {
    const by = req.user && req.user.backgroundBy;
    if (req.delegatedFrom !== ACCOUNT_MODULE || !req.user || (by && by !== ACCOUNT_MODULE)) {
      return res.status(403).json({ error: 'This is for the cryoSPARC module only.', code: 'cryosparc_module_only' });
    }
    return next();
  }, asSelf];

  // one row per cryoSPARC account, with the MFF user it is ('' where none)
  async function accountRows() {
    const all = await everything(false);
    if (all.problem) return { problem: all.problem };
    const byId = new Map(all.users.map(u => [String(u.id), u]));
    const rows = (await corrected(all)).accounts.map(a => {
      const cs = byId.get(String(a.csId)) || {};
      return {
        cryosparcUserId: a.csId,
        cryosparcLogin: a.login || cs.login || '',
        cryosparcEmail: (cs.emails || [])[0] || '',
        cryosparcName: a.name || cs.name || '',
        mffUserId: a.mff ? Number(a.mff.id) : null,
        mffUsername: a.mff ? a.mff.username || '' : '',
        how: a.mff ? a.mff.how : '',
        signedIn: !!a.signIn
      };
    });
    return { rows };
  }

  router.get('/external/cryosparc-account', ...forAccounts, handle('cryoSPARC account of a user', async (req, res) => {
    const answer = await accountRows();
    if (answer.problem) return res.status(503).json({ error: answer.problem });
    const mine = answer.rows.filter(r => r.mffUserId === Number(req.user.id));
    // an account that is not the one MFF itself signs in with comes first
    const own = mine.find(r => !r.signedIn) || mine[0];
    if (!own) return res.json({ found: false, mffUsername: req.user.username || '' });
    return res.json({
      found: true, mffUsername: req.user.username || own.mffUsername, cryosparcUserId: own.cryosparcUserId,
      cryosparcEmail: own.cryosparcEmail, cryosparcName: own.cryosparcName, cryosparcLogin: own.cryosparcLogin, how: own.how
    });
  }));

  router.get('/external/cryosparc-accounts', ...forAccounts, handle('cryoSPARC accounts', async (req, res) => {
    if (!coreApi.isAdministrator(req.user)) {
      return res.status(403).json({ error: 'Only administrators and developers can list the accounts.' });
    }
    const answer = await accountRows();
    if (answer.problem) return res.status(503).json({ error: answer.problem });
    return res.json({ accounts: answer.rows.map(r => ({ ...r, signedIn: undefined })) });
  }));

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
