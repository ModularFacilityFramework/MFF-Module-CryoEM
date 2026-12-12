// "Export to cryoSPARC" on the Raw data tab: the form's choices, and the export
// itself (../export/runs.js), which is recorded as soon as it is asked for,
// checked (../export/checks.js), and then creates the project or workspace and
// the jobs in cryoSPARC and queues them; a new project is shared once its last
// job is finished (../export/sharing.js). The export and its jobs belong to the
// person who asks: nothing is made for someone MFF cannot make it as
// (../export/lookup.js).
//
// All of it needs the permission "cryosparc_export" as well as one of the Raw
// data tab's, from a signed-in person acting as themselves.
//
// Added to the Raw data tab's router (rawdataRoutes.js), which hands over how it
// finds datasets.
const express = require('express');
const { randomBytes } = require('crypto');
const path = require('path').posix;
const { createExportRecords } = require('../export/records');
const { createExportChecks, checkProblem } = require('../export/checks');
const { createExportStore } = require('../export/store');
const { createExportRuns, stepLabel, whatToDo } = require('../export/runs');
const { ACCESS, AGAIN, FINISHED, recipientsOf } = require('../export/mail');
const { createLookup, ownerProblem, cryosparcUserOf } = require('../export/lookup');
const { shareProjectNow } = require('../export/sharing');
const { CryosparcError } = require('../cryosparc/client');
const { createWriter } = require('../export/client');
const { addAiRoutes } = require('./aiExport');
const { readGpuLimit } = require('../export/gpuLimit');
const { prefill } = require('../export/prefill');
const { diametersOfJobs } = require('../export/picking');
const { addReportPrefillRoutes } = require('./reportPrefillRoutes');
const evidenceOf = require('../export/microscopeEvidence');
const { suggested, extensionOf } = require('../export/pattern');
const { readSettings, jobPlan, labelOf, readNotify, firstAddress, unsharedBy } = require('../export/plan');
const { runWorker } = require('../cryosparc/runWorker');
const { readConfig, NO_SUCH_TABLE } = require('../cryosparc/config');
const { cleanPath } = require('../cryosparc/paths');
const { addBrowserRoute, coreCheck } = require('../folders/browser');
const { outsideGainProblem } = require('../export/gainFiles');
const { withGroups } = require('../export/links');
const { holding } = require('../utils/access');
const { coreDirectory } = require('../cryosparc/coreDirectory');
const { createStore: createCsStore } = require('../cryosparc/store');
const { shownRows } = require('../cryosparc/service');
const { awayReason } = require('../folders/folders');

const EXPORT = 'cryosparc_export';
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

// why nothing can be made in cryoSPARC for this person, or ''
const notFor = (user, lists, config) => ownerProblem(user, lists, (config.connection || {}).email);

// the pop-up waits at most this long for cryoSPARC's answer about its exports
const REFRESH_WAIT_MS = 6000;
// longer for closing lost exports, which also gives access back
const CLOSE_WAIT_MS = 30000;

// the jobs of an export that cryoSPARC no longer has, by name
const deletedJobs = row => ((row.progress || {}).jobs || []).filter(j => j.uid && j.status === 'gone')
  .map(j => `${labelOf(j.key)} (${j.uid})`).join(', ');

// what an export is doing, in a few words, with how it should look
function stateWords(row) {
  const at = stepLabel(row.step);
  if (row.status === 'creating') return { key: 'creating', label: `Creating: ${at}`, tone: 'busy' };
  if (row.status === 'stopped') return { key: 'stopped', label: `Stopped at ${at}`, tone: 'bad' };
  if (row.status === 'unknown') return { key: 'unknown', label: `Stopped at ${at}: not known if done`, tone: 'bad' };
  if (row.status === 'closed') {
    const lost = ((row.progress || {}).lost || {}).what;
    return { key: 'closed', label: lost ? `Closed: ${lost} not in cryoSPARC` : 'Left unfinished', tone: 'plain' };
  }
  if (row.status === 'failed') return { key: 'not_made', label: 'Failed', tone: 'bad' };
  const job = row.stateJob ? labelOf(row.stateJob) : '';
  const words = {
    built: ['Built, not queued', 'plain'],
    queued: [`Queued: ${job}`, 'busy'],
    running: [`Running: ${job}`, 'busy'],
    waiting: [`Waiting for you: ${job}`, 'warn'],
    partial: [`Some jobs deleted in cryoSPARC: ${deletedJobs(row)}`, 'warn'],
    done: ['Done', 'good'],
    failed: [`Failed: ${job}`, 'bad'],
    gone: [(row.progress || {}).projectGone ? `Deleted in cryoSPARC${(row.progress.projectGone === 'detached') ? ' (the project was detached)' : ''}` : 'Deleted in cryoSPARC', 'plain']
  }[row.state] || ['Made in cryoSPARC', 'plain'];
  return { key: row.state || 'created', label: words[0], tone: words[1] };
}

const uidsOf = row => ({
  projectUid: ((row.progress || {}).project || {}).uid || '',
  workspaceUid: ((row.progress || {}).workspace || {}).uid || ''
});

function addExportRoutes(router, {
  coreApi, need, guards, handle, theParts, oneDataset, showing, toId, checks: givenChecks, mountsReader, exporting = {},
  listed, tab = null
}) {
  // seeing the dataset needs read only; need(EXPORT) asks for write to change
  const see = coreApi.pageLevels === true ? holding(coreApi, guards.view) : need(guards.view);
  const guard = [coreApi.authenticateToken, see, need(EXPORT), guards.directUserOnly, guards.asSelf];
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
  const checks = givenChecks || createExportChecks();
  const disc = exporting.run || runWorker;
  const lookUp = exporting.lookUp || createLookup({ clientFor: exporting.clientFor });
  const notify = coreApi.notify ? (to, message) => coreApi.notify(to, message) : null;
  const listUsers = coreApi.listUsers ? () => coreApi.listUsers() : null;
  const runs = exporting.runs || createExportRuns({
    store, notify, listUsers, run: disc, notifyCc: coreApi.notifyCc === true, notifyExtra: () => coreApi.notifyExtraTo === true,
    webBase: () => readConfig(coreApi).webUrl, copyTo: () => readConfig(coreApi).mailCopy,
    ...(exporting.clientFor ? { clientFor: exporting.clientFor } : {}),
    ...(tab ? { tabChanged: tab.changed, tabTick: tab.tick } : {}),
    ...(exporting.runOptions || {})
  });
  if (exporting.timer !== false) {
    // the settings are read at each turn: they are not needed to load the module
    runs.startTimer(() => readConfig(coreApi));
  }
  // datasets an export is being started for at this moment
  const starting = new Set();
  // how the person's GPU limit is asked: with their own token, or, for a call made
  // for them by the AI module, through core
  const gpuWho = req => (req.delegatedFrom ? { userId: req.user.id } : req.headers.authorization);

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
      results: at.results.map(r => ({ login: r.login, name: r.name, level: r.level, result: r.result })),
      // when MFF shares by itself, in words
      moment: runs.sharing.moment(jobPlan(settings, row.request.files || {})),
      sharedAt: at.sharedAt,
      sharedByName: at.sharedByName,
      // a project that was there already: shared with nobody while the export ran,
      // and shared again
      again: unsharedBy(row),
      waitSeconds: runs.sharing.waitLeft(at),
      canShareNow: at.state === 'held' && !!project && row.status !== 'creating' && !(row.progress || {}).projectGone
    };
  }

  // an export as a person with the export permission sees it
  // why e-mails of this export did not go, or ''
  const mailProblem = (mails, id) => mails.filter(m => m.exportId === id && m.state === 'failed')
    .map(m => (m.mark.startsWith(ACCESS) ? `To ${m.mark.slice(ACCESS.length)}: ${m.error}` : m.error)).join(' ');

  // which e-mail it is, in words
  const mailLabel = mark => {
    if (mark === FINISHED) return 'Finished';
    if (mark.startsWith(AGAIN)) return 'Finished, sent again';
    if (mark.startsWith('ended ')) return 'Export stopped or failed';
    if (mark.startsWith('jobs ')) return 'A job failed';
    if (mark.startsWith('not shared ')) return 'Not shared';
    return '';
  };

  function detail(row, shares, mails) {
    const settled = runs.settle(row);
    const { settings = {}, files = {} } = settled.request;
    const progress = settled.progress || {};
    // of one that ended early: what was seen in cryoSPARC, and only that is said
    const early = ['stopped', 'unknown'].includes(settled.status);
    const seen = early && runs.looked ? runs.looked(settled.id) : null;
    const found = early ? seen || progress.found : null;
    const checked = found && !found.failed ? found : null;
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
      // for one that ended early: what to do about it, from what was seen
      todo: whatToDo({ ...settled, progress: { ...progress, ...(seen ? { found: seen } : {}) } },
        (exporting.runOptions || {}).unknownWaitMs, true),
      // what MFF did that was not asked for, e.g. a new workspace on "Continue"
      note: progress.note || '',
      ...uidsOf(settled),
      workspaceMissing: (!!checked && !!progress.workspace && !checked.workspace) || !!(progress.lost || {}).workspace,
      projectTitle: (progress.project && progress.project.title) || settings.projectTitle ||
        (settings.project && settings.project.title) || '',
      projectDir: (progress.project && progress.project.dir) || '',
      // the folder a new project was to go in
      parent: settled.request.parent || '',
      // '' for the Export button, 'ai' for one started from the AI chat
      origin: settled.request.origin || '',
      settings,
      files,
      projectGone: progress.projectGone || '',
      // when MFF last asked cryoSPARC about the project and its jobs
      checkedAt: progress.checkedAt || 0,
      jobs: (progress.jobs || []).map(j => ({
        ...j, label: labelOf(j.key),
        ...(j.uid && checked && !checked.jobs.includes(j.uid) ? { status: 'gone', queueStatus: '', queueMessage: '' } : {})
      })),
      // where the diameter was tuned: what each window gave, and the one kept
      tune: progress.tune ? { windows: progress.tune.scores, chosen: Number.isInteger(progress.tune.chosen) ? progress.tune.chosen : null } : null,
      // as exports made before 0.1.65 shared, while they were being made
      shared: progress.share || [],
      sharing: shareDetail(settled, shares.get(settled.id)),
      mailProblem: mailProblem(mails, settled.id),
      // the finished e-mail sent again by hand: when, and how it went
      resent: mails.filter(m => m.exportId === settled.id && m.mark.startsWith(AGAIN))
        .map(m => ({ at: m.createdAt, state: m.state })).sort((a, b) => b.at - a.at),
      // each e-mail it sent, and who it went to (all in To), newest first
      mails: mails.filter(m => m.exportId === settled.id && mailLabel(m.mark) && m.recipients.length)
        .map(m => ({ mark: m.mark, label: mailLabel(m.mark), at: m.updatedAt, state: m.state, recipients: m.recipients }))
        .sort((a, b) => b.at - a.at)
    };
  }

  // who may have the finished e-mail sent again: the person who asked for the
  // export, administrators and developers. One check for the route and for what
  // the page is told (canResend)
  const mayResend = (user, row) => Number(row.createdBy) === Number(user.id) ||
    (user.roles || []).some(r => ['administrator', 'developer'].includes(String(r).toLowerCase()));

  // exports as the pop-up shows them, each with its sharing; for a `user`, with
  // what that person may do
  async function detailed(rows, user) {
    const shares = rows.length ? await store().shares() : new Map();
    const mails = rows.length ? await store().mails() : [];
    return rows.map(row => ({
      ...detail(row, shares, mails), ...(user ? { canResend: mayResend(user, row) } : {})
    }));
  }

  const oneDetail = async (id, user) => (await detailed([await store().get(id)], user))[0];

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

  // { status, json }: what the pop-up is opened with, for the Export button and the AI
  async function optionsFor(req, id) {
    const all = theParts();
    const found = await offered(all, id);
    if (!found) return { status: 404, json: { error: 'That dataset is not listed any more.' } };
    const settings = readConfig(coreApi);
    const { candidates, unusable, capped } = found.movies;
    // first: one left unfinished whose workspace or jobs are not in cryoSPARC any
    // more is closed, so that the window never shows it as waiting for somebody
    await Promise.race([runs.closeLost(settings, found.dataset.id), new Promise(done => setTimeout(done, CLOSE_WAIT_MS).unref())]);
    // what is in cryoSPARC now, asked for the exports shown (cryoSPARC not answering in time leaves them as they were)
    await Promise.race([runs.refresh(settings, found.dataset.id), new Promise(done => setTimeout(done, REFRESH_WAIT_MS).unref())]);
    const rows = await store().ofDataset(found.dataset.id);
    if (rows.length) runs.watch(settings);
    return { status: 200, json: {
      dataset: found.shown,
      blocked: found.blocked,
      candidates,
      suggested: suggested(candidates),
      unusable,
      capped,
      gains: found.references.gains,
      defects: found.references.defects,
      cryosparc: { configured: !!settings.connection, problem: settings.connectionProblem },
      // how many GPUs each GPU job will ask for, read again when it starts
      gpu: await readGpuLimit(coreApi, gpuWho(req)),
      shareCurationAt: runs.sharing.curationAt,
      exports: await detailed(rows, req.user),
      followProblem: runs.followProblem()
    } };
  }
  const exportOptions = async (req, res) => {
    const answer = await optionsFor(req, toId(req.params.id));
    return res.status(answer.status).json(answer.json);
  };
  router.get('/rawdata/datasets/:id/export', guard, handle('export options', exportOptions));

  // the exports alone, asked again while the pop-up is open: the records and the
  // disc are not looked at
  router.get('/rawdata/datasets/:id/exports', guard, handle('export list', async (req, res) => {
    const rows = await store().ofDataset(toId(req.params.id));
    if (rows.length) runs.watch(readConfig(coreApi));
    return res.json({
      exports: await detailed(rows, req.user), followProblem: runs.followProblem()
    });
  }));

  // what the form is filled in with before the whole check: the first movie the
  // pattern finds, the sample's cremp_acquisition.json, one EPU XML and the
  // gain's header. cryoSPARC is not asked
  // { status, json }
  async function valuesFor(id, body) {
    const all = theParts();
    const found = await offered(all, id);
    if (!found) return { status: 404, json: { error: 'That dataset is not listed any more.' } };
    if (found.blocked) return { status: 409, json: { error: found.blocked } };
    const candidate = found.movies.candidates.find(c => c.key === body.candidate);
    if (!candidate) return { status: 409, json: { error: 'Choose the movies to import. The choices may have changed.' } };
    const gain = typeof body.gain === 'string' ? body.gain : '';
    const badGain = await gainProblem(gain, found);
    if (badGain) return { status: 409, json: { error: badGain } };
    const under = d => !candidate.sampleRoot || d.path.startsWith(`${candidate.sampleRoot}/`);
    let answer;
    try {
      answer = await disc({
        task: 'exportCheck', quick: true, dataset: found.dataset.path, pattern: candidate.pattern,
        xml: await read().epuXml(found.dataset.id, candidate.sampleRoot), gain: gain || null, parent: null,
        rawFolders: [], home: all.config.home, sampleRoot: candidate.sampleRoot || ''
      }, { timeoutMs: VALUES_TIMEOUT_MS });
    } catch (err) {
      return { status: 503, json: { error: `The files could not be looked at: ${err.message}.` } };
    }
    if (!answer.dataset.ok) return { status: 409, json: { error: `The dataset folder cannot be used: ${answer.dataset.why}.` } };
    const full = rel => path.resolve(found.dataset.path, rel);
    const filled = prefill({
      pattern: full(candidate.pattern),
      gain: gain ? full(gain) : '',
      defects: found.references.defects.filter(under).map(d => full(d.path)),
      sample: candidate.sample
    }, answer);
    return {
      status: 200,
      json: {
        candidate: candidate.key, gain, values: filled.values, problems: filled.errors,
        gainNamed: namedGain(answer, found.references.gains)
      }
    };
  }
  // What one dataset's own files and record say of its microscope: EPU's session
  // file, one EPU image XML, the first movie's header and the dataset's place.
  // Read only. { status, json: { dataset, evidence, problems } }; no path leaves
  async function datasetEvidence(id) {
    const all = theParts();
    const found = await offered(all, id);
    if (!found) return { status: 404, json: { error: 'That dataset is not listed any more.' } };
    const evidence = evidenceOf.ofRecord(found.shown);
    const problems = [];
    const dataset = { id: found.dataset.id, name: found.shown.name };
    if (found.blocked) {
      problems.push('The files of this dataset cannot be looked at now.');
      return { status: 200, json: { dataset, evidence, problems } };
    }
    const { candidates } = found.movies;
    const key = suggested(candidates);
    const candidate = candidates.find(c => c.key === key) || candidates[0] || null;
    if (candidates.length > 1 && !key) problems.push(`The dataset has ${candidates.length} folders of movies and none is the obvious one: the first was read.`);
    if (!candidate) problems.push('No movie files are recorded for this dataset.');
    const sampleRoot = candidate ? candidate.sampleRoot : '';
    // not part of the AI's answer: the session report's "fill from a dataset" counts them
    const movies = candidate ? candidate.files : 0;
    const [xml, session] = [await read().epuXml(found.dataset.id, sampleRoot), await read().epuSession(found.dataset.id, sampleRoot)];
    const documents = await read().documents(found.dataset.id);
    // the gain references kept with these movies
    const gains = found.references.gains.filter(g => !sampleRoot || g.path.startsWith(`${sampleRoot}/`));
    evidence.push(...evidenceOf.ofGains(gains));
    let answer;
    try {
      answer = await disc({
        task: 'microscopeFiles', dataset: found.dataset.path, pattern: candidate ? candidate.pattern : null, xml, session, documents, gains: gains.map(g => g.path), home: all.config.home
      }, { timeoutMs: VALUES_TIMEOUT_MS });
    } catch (err) {
      problems.push('The files of this dataset could not be looked at now.');
      return { status: 200, movies, json: { dataset, evidence, problems } };
    }
    if (!answer.ok) {
      problems.push(`The dataset folder cannot be looked at (${evidenceOf.reason(answer.why)}).`);
      return { status: 200, movies, json: { dataset, evidence, problems } };
    }
    const use = (what, one, ofValues) => {
      if (!one) problems.push(`No ${what} is recorded for this dataset.`);
      else if (one.why || one.problem) problems.push(`${one.file} (${what}) ${evidenceOf.reason(one.why || one.problem)}.`);
      else {
        const facts = ofValues(one.file, one.values);
        if (!facts.length) problems.push(`${one.file} (${what}) does not say anything of the microscope.`);
        evidence.push(...facts);
      }
    };
    evidence.push(...evidenceOf.ofGains([], answer.gainHeaders || []));
    use('EPU session file', session ? answer.session : null, evidenceOf.ofSession);
    use('EPU image XML', xml ? answer.xml : null, evidenceOf.ofImageXml);
    if (answer.movie && answer.movie.problem) problems.push(`${answer.movie.file} (a movie) ${evidenceOf.reason(answer.movie.problem)}.`);
    else if (answer.movie) evidence.push(...evidenceOf.ofMovie(answer.movie));
    else if (candidate) problems.push('The first movie of the dataset could not be found.');
    for (const doc of answer.documents || []) {
      if (doc.why || doc.problem) problems.push(`${doc.file} (a document) ${evidenceOf.reason(doc.why || doc.problem)}.`);
      else evidence.push(...evidenceOf.ofDocument(doc.file, doc.lines));
    }
    return { status: 200, movies, json: { dataset, evidence: evidenceOf.scrub(evidence), problems: problems.map(evidenceOf.hideServer) } };
  }

  const exportValues = async (req, res) => {
    const answer = await valuesFor(toId(req.params.id), req.body || {});
    return res.status(answer.status).json(answer.json);
  };
  router.post('/rawdata/datasets/:id/export/values', guard, express.json(), handle('export values', exportValues));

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

  // the cryoSPARC tab as it is now: the projects it shows, and the groups given by
  // hand there
  async function tabProjects() {
    try {
      const store = createCsStore(coreApi.pool);
      const [folders, reading] = await Promise.all([store.listFolders(), store.getValue('snapshot')]);
      return {
        onTab: shownRows((reading && reading.rows) || [], folders).map(r => r.path),
        hand: folders.filter(f => f.groupId !== null).map(f => ({ path: f.path, groupId: Number(f.groupId) })),
        problems: []
      };
    } catch (err) {
      if (err.errno === NO_SUCH_TABLE) return { onTab: [], hand: [], problems: [] };
      console.error(`[cryoem] export tab projects: ${err.message}`);
      return { onTab: [], hand: [], problems: [{ path: '', why: 'The projects on the cryoSPARC tab could not be read.' }] };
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
  async function listsFor(user, fresh) {
    const config = readConfig(coreApi);
    let watch = [];
    if (fresh) {
      // the cryoSPARC tab's list is read again too (not more than once a minute)
      if (tab) Promise.resolve().then(() => tab.tick()).catch(err => console.warn(`[cryoem] export: the cryoSPARC tab's list was not read: ${err.message}`));
      try {
        watch = (await store().all()).map(r => ((r.progress || {}).project || {}).uid).filter(Boolean);
      } catch (err) {
        if (err.errno !== NO_SUCH_TABLE) console.error(`[cryoem] export lists, earlier projects: ${err.message}`);
      }
    }
    const lists = await lookUp(config, { fresh, watch });
    if (lists.problem) return lists;
    const folders = coreApi.serverFolders;
    const answer = await withGroups(lists, {
      directory: await coreDirectory(coreApi),
      ...await tabProjects(),
      added: await tabFolders(theParts()),
      home: theParts().config.home,
      list: folders && typeof folders.list === 'function' ? dir => folders.list(dir) : null,
      siteFolders: readConfig(coreApi).groupFolders
    });
    // why nothing can be made for this person, or ''
    return { ...answer, me: lists.me, others: lists.others || [], submitProblem: notFor(user, lists, config) };
  }
  const exportLists = async (req, res) => res.json(await listsFor(req.user, req.query.fresh === '1'));
  router.get('/rawdata/export/cryosparc', guard, handle('export cryoSPARC lists', exportLists));

  // The particle diameters earlier processing of this sample picked with: from the
  // project chosen, else one an earlier export of the dataset went into, else one
  // that imported this dataset's movies. Read only.
  // { found: { minDiameterA, maxDiameterA, project, job, type } | null, problem }
  async function earlierDiameters(dataset, chosenUid) {
    const config = readConfig(coreApi);
    const lists = await lookUp(config);
    if (lists.problem) return { found: null, problem: lists.problem };
    const client = (exporting.clientFor || createWriter)(config.connection);
    const looked = new Set();
    const lookIn = async uids => {
      for (const uid of uids) {
        if (!/^P\d{1,9}$/.test(uid || '') || looked.has(uid)) continue;
        looked.add(uid);
        let jobs = [];
        try {
          jobs = await client.jobsOfProject(uid);
        } catch (err) {
          if (!(err instanceof CryosparcError) || ![403, 404].includes(err.status)) throw err;
        }
        const found = diametersOfJobs(jobs);
        if (found) return { ...found, project: uid };
      }
      return null;
    };
    try {
      const rows = await store().ofDataset(dataset.id);
      const chosen = lists.projects.some(p => p.uid === chosenUid) ? [chosenUid] : [];
      let found = await lookIn([...chosen, ...rows.map(r => ((r.progress || {}).project || {}).uid)]);
      if (!found) {
        const imports = await client.importJobs();
        found = await lookIn(imports.filter(j => j.path.startsWith(`${dataset.path}/`)).map(j => j.project));
      }
      return { found };
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      return { found: null, problem: err.message };
    }
  }
  router.get('/rawdata/datasets/:id/export/diameters', guard, handle('export diameters', async (req, res) => {
    const found = await oneDataset(theParts(), toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    return res.json(await earlierDiameters(found.dataset, String(req.query.project || '')));
  }));

  // Who will get the e-mail when the export ends, as the form stands: whoever asks,
  // the account copied on every export e-mail, everyone the project is (to be)
  // shared with and everyone named. The same rule the e-mail itself follows
  // (mail.js, recipientsOf). { recipients: [{ name, address, as }], missing: [{ name, why }] }
  router.post('/rawdata/export/recipients', guard, express.json(), handle('export recipients', async (req, res) => {
    const config = readConfig(coreApi);
    const lists = await lookUp(config);
    if (lists.problem) return res.status(409).json({ error: lists.problem });
    const form = (req.body || {}).form && typeof req.body.form === 'object' ? req.body.form : {};
    const accounts = listUsers ? await listUsers() : [];
    const pick = list => (Array.isArray(list) ? list : []).map(s => {
      const user = lists.users.find(u => u.id === (s && s.userId));
      return user ? { login: user.login, name: user.name, level: s.level, email: firstAddress(user.emails) } : null;
    }).filter(Boolean);
    let people;
    if (form.mode === 'existing') {
      const project = lists.projects.find(p => p.id === form.projectId);
      people = form.shareChanged === true ? pick(form.share) : pick(project ? project.shared : []);
    } else people = pick(form.share);
    const named = readNotify(form.notify, accounts, () => {});
    const found = recipientsOf({
      accounts, clickerId: req.user.id, copyName: config.mailCopy, people, named,
      canExtra: coreApi.notifyCc === true && coreApi.notifyExtraTo === true
    });
    // every row, ticked or not: `keys` is what the form keeps for an unticked one
    return res.json({
      recipients: found.shown.map((r, i) => ({ ...r, keys: found.keys[i] })),
      missing: found.missing.map(m => ({ name: m.name, why: m.why }))
    });
  }));

  // an export asked for: it is recorded and answered at once, and then checked
  // and made. Everything but the parent folder is chosen from what the records
  // offer: no path or pattern is taken as typed
  // origin: '' for the Export button, 'ai' for a start from the AI chat, with
  // `confirmation` the words the person clicked. `dry`: given, nothing is made;
  // it is called with what the checks worked out and answers the request
  async function startExport(req, res, {
    id = toId(req.params.id), body: given = req.body, origin = '', confirmation = '', dry = null
  } = {}) {
    const all = theParts();
    const no = (error, status = 409, extra = {}) => {
      console.log(`[cryoem] export refused: user ${req.user.id}, dataset ${id}: ${error}`);
      return res.status(status).json({ error, ...extra });
    };
    if (starting.has(id)) return no('An export of this dataset is being started.');
    starting.add(id);
    try {
      const found = await offered(all, id);
      if (!found) return no('That dataset is not listed any more.', 404);
      if (found.blocked) return no(found.blocked);
      // fails here, before anything is made, where its tables are not there yet
      await store().shares();
      await store().mails();
      const body = given || {};
      const form = body.form && typeof body.form === 'object' ? body.form : {};
      const newProject = form.mode !== 'existing';
      const candidate = found.movies.candidates.find(c => c.key === body.candidate);
      if (!candidate) return no('Choose the movies to import. The choices may have changed.');
      const gain = typeof body.gain === 'string' ? body.gain : '';
      const badGain = await gainProblem(gain, found);
      if (badGain) return no(badGain);
      let parent = '';
      if (newProject) {
        if (typeof body.parent !== 'string' || !body.parent) return no('Choose the folder for the new project.', 400);
        parent = cleanPath(body.parent) || '';
        if (!parent || Buffer.byteLength(parent) > 2000 || /\p{Cc}/u.test(parent)) {
          return no('The folder for a new project is not a usable path.', 400);
        }
        const agreed = await coreCheck(coreApi, parent);
        if (agreed.problem) return no(agreed.problem, 400);
      }
      const config = readConfig(coreApi);
      const lists = await lookUp(config, { fresh: true });
      if (lists.problem) return no(lists.problem);
      const notTheirs = notFor(req.user, lists, config);
      if (notTheirs) return no(notTheirs);
      // the defect files of the same sample
      const under = d => !candidate.sampleRoot || d.path.startsWith(`${candidate.sampleRoot}/`);
      const defects = found.references.defects.filter(under).map(d => d.path);
      const full = rel => path.resolve(found.dataset.path, rel);
      const rawFolders = await rawFoldersOf(all, found.dataset.path);
      const files = {
        pattern: path.join(found.dataset.path, candidate.pattern),
        gain: gain ? full(gain) : '',
        defect: defects.length === 1 ? full(defects[0]) : ''
      };
      // asked now, with the person's own sign-in, and only for GPU jobs
      const gpu = (form.motion || {}).on === true ? await readGpuLimit(coreApi, gpuWho(req)) : null;
      let accounts = [];
      try {
        accounts = coreApi.listUsers ? await coreApi.listUsers() : [];
      } catch (err) {
        console.error(`[cryoem] export, MFF users: ${err.message}`);
      }
      const offer = {
        lanes: lists.lanes, projects: lists.projects, users: lists.users, ownerId: lists.me.id, readOnly: lists.readOnly, accounts
      };
      const readWith = (frames, defect) => readSettings(form, {
        gpu, eer: extensionOf(files.pattern) === 'eer', frames, gain: files.gain, defect
      }, offer);
      // what is missing or wrong in the form itself is said at once
      const asked = readWith(null, files.defect);
      if (asked.problems) return no(asked.problems.join(' '), 400, { problems: asked.problems });
      if (dry) {
        return res.json(await dry({
          found, candidate, gain, parent, newProject, settings: asked.settings, files, lists, gpu, defects
        }));
      }
      const via = origin ? { origin, confirmation } : {};

      const checkRequest = {
        dataset: { id: found.dataset.id, path: found.dataset.path },
        candidate,
        xml: await read().epuXml(found.dataset.id, candidate.sampleRoot),
        gain,
        defects,
        parent,
        rawFolders,
        home: all.config.home
      };
      const prepare = async () => {
        const result = await checks.check(config, checkRequest);
        const checked = { steps: result.steps.map(({ key, status, text }) => ({ key, status, text })) };
        const problem = checkProblem(result, { newProject });
        if (problem) return { checked, problem };
        const valueOf = key => (result.values.find(v => v.key === key) || {}).value || '';
        const made = { ...files, defect: valueOf('defect_path') };
        // what only the files could say is looked at too: the frames of a movie
        const settled = readWith(Number(valueOf('frames')) || null, made.defect);
        if (settled.problems) return { checked, problem: settled.problems.join(' ') };
        return {
          checked,
          request: {
            settings: settled.settings, files: made, parent, movies: result.match.count, pattern: candidate.pattern, ...via
          },
          discRequest: {
            task: 'exportCheck', dataset: found.dataset.path, pattern: candidate.pattern, xml: null, gain: null,
            parent: parent || null, rawFolders, home: all.config.home
          }
        };
      };
      const exportId = await runs.start({
        user: req.user,
        config,
        datasetId: id,
        datasetPath: found.dataset.path,
        marker: randomBytes(8).toString('hex'),
        request: { settings: asked.settings, files, parent, pattern: candidate.pattern, ...via },
        prepare,
        account: lists.me.name
      });
      if (origin === 'ai') {
        console.log(`[cryoem] export ${exportId}: started from the AI chat by user ${req.user.id}, dataset ${id}, ` +
          `confirmed with "${confirmation}"`);
      }
      return res.status(202).json({ export: await oneDetail(exportId, req.user) });
    } finally {
      starting.delete(id);
    }
  }
  router.post('/rawdata/datasets/:id/export', guard, express.json(), handle('export start', (req, res) => startExport(req, res)));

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
    const no = error => {
      console.log(`[cryoem] export ${row.id}: "Continue" refused for user ${req.user.id}: ${error}`);
      return res.status(409).json({ error });
    };
    const wait = runs.waitLeft(row);
    if (wait) {
      return no(`cryoSPARC may still be doing what was last asked. Look in cryoSPARC, and try again in ${wait} seconds.`);
    }
    const importMade = (row.progress.jobs || []).some(j => j.key === 'import' && j.uid);
    if (!importMade) {
      // the movies will be looked at again: the dataset must still be usable
      const found = await offered(all, row.datasetId);
      if (!found || found.blocked) return no(found ? found.blocked : 'That dataset is not listed any more.');
    }
    const config = readConfig(coreApi);
    const lists = await lookUp(config, { fresh: true });
    if (lists.problem) return no(lists.problem);
    const notTheirs = notFor(req.user, lists, config);
    if (notTheirs) return no(notTheirs);
    const projectMade = !!row.progress.project;
    await runs.resume({
      user: req.user,
      config,
      row,
      discRequest: {
        task: 'exportCheck', dataset: row.datasetPath, pattern: row.request.pattern, xml: null, gain: null,
        parent: projectMade ? null : (row.request.parent || null),
        rawFolders: await rawFoldersOf(all, row.datasetPath), home: all.config.home
      }
    });
    return res.status(202).json({ export: await oneDetail(row.id, req.user) });
  }));

  // "Close export": MFF stops working on it. What is there in cryoSPARC stays
  // there, and another export of the dataset can be made
  router.post('/rawdata/exports/:exportId/close', guard, handle('export close', async (req, res) => {
    const row = await unfinishedOne(req, res);
    if (!row) return undefined;
    await runs.close(row, readConfig(coreApi));
    console.log(`[cryoem] export ${row.id}: closed by user ${req.user.id}`);
    return res.json({ export: await oneDetail(row.id, req.user) });
  }));

  // "Share now": a person has seen why MFF did not share a new project by itself
  router.post('/rawdata/exports/:exportId/share', guard, handle('export share now', async (req, res) => {
    const no = error => {
      console.log(`[cryoem] export ${req.params.exportId}: "Share now" refused for user ${req.user.id}: ${error}`);
      return res.status(409).json({ error });
    };
    const row = await store().get(toId(req.params.exportId));
    if (!row) return res.status(404).json({ error: 'That export is not listed.' });
    const share = runs.sharing.settle(await store().shareOf(row.id));
    if ((row.progress || {}).projectGone) return no('The project is not in cryoSPARC any more.');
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
    const config = readConfig(coreApi);
    if (!config.connection) return no(config.connectionProblem);
    const lists = await lookUp(config, { fresh: true });
    if (lists.problem) return no(lists.problem);
    const notTheirs = notFor(req.user, lists, config);
    if (notTheirs) return no(notTheirs);
    console.log(`[cryoem] export ${row.id}: "Share now" by user ${req.user.id}`);
    if (!(await runs.shareNow({ user: req.user, config, row: settled, share }))) {
      return no('It is being shared at this moment.');
    }
    return res.json({ export: await oneDetail(row.id, req.user) });
  }));

  // Share a project that is there already with one person, from the export screen:
  // at once, and only ever adding access. The person is an MFF user; their
  // cryoSPARC user is the one with the same user name, else the same e-mail address
  router.post('/rawdata/export/projects/:uid/share', guard, express.json(), handle('export share project', async (req, res) => {
    const no = (error, status = 409) => {
      console.log(`[cryoem] sharing ${req.params.uid} refused for user ${req.user.id}: ${error}`);
      return res.status(status).json({ error });
    };
    const uid = String(req.params.uid);
    if (!/^P\d{1,9}$/.test(uid)) return no('That is not a cryoSPARC project number.', 400);
    const level = (req.body || {}).level;
    const config = readConfig(coreApi);
    if (!config.connection) return no(config.connectionProblem);
    const lists = await lookUp(config, { fresh: true });
    if (lists.problem) return no(lists.problem);
    const notTheirs = notFor(req.user, lists, config);
    if (notTheirs) return no(notTheirs);
    if (!lists.projects.some(p => p.uid === uid)) return no(`${uid} is not a project MFF may share: it must belong to the account MFF signs in with.`);
    const accounts = listUsers ? await listUsers() : [];
    const wanted = accounts.find(u => Number(u.id) === Number((req.body || {}).mffUserId));
    if (!wanted) return no('That person is not an MFF user.', 404);
    const person = [wanted.first_name, wanted.last_name].filter(Boolean).join(' ') || wanted.username;
    const found = cryosparcUserOf(wanted, lists, (config.connection || {}).email);
    if (found.signedIn) return no(`${person} is the account that owns the project.`);
    if (!found.id) return no(`${person} has no cryoSPARC user MFF can match: it needs the same user name or the same e-mail address.`);
    const client = (exporting.clientFor || createWriter)(config.connection);
    let done;
    try {
      done = await shareProjectNow({ client, config, uid, userId: found.id, level });
    } catch (err) {
      if (err.status) return no(err.message, err.status);
      if (err instanceof CryosparcError) return no(err.message, 502);
      throw err;
    }
    console.log(`[cryoem] ${uid}: shared with ${done.login} (${level}) by user ${req.user.id}: ${done.result}`);
    const again = await lookUp(config, { fresh: true });
    const project = again.problem ? null : again.projects.find(p => p.uid === uid);
    return res.json({ result: done.result, shared: project ? project.shared : null });
  }));

  // "Send the finished e-mail again": for an export whose jobs are all finished and
  // whose project is shared (or needed no sharing); mayResend says who may
  router.post('/rawdata/exports/:exportId/resend', guard, handle('export resend e-mail', async (req, res) => {
    const no = (error, status = 409) => {
      console.log(`[cryoem] export ${req.params.exportId}: finished e-mail again refused for user ${req.user.id}: ${error}`);
      return res.status(status).json({ error });
    };
    const row = await store().get(toId(req.params.exportId));
    if (!row) return res.status(404).json({ error: 'That export is not listed.' });
    if (!mayResend(req.user, row)) {
      return no('Only the person who asked for the export, an administrator or a developer can send it again.', 403);
    }
    // what is in cryoSPARC now, as far as it answers in time
    const config = readConfig(coreApi);
    if (!config.connection) return no(config.connectionProblem);
    await Promise.race([runs.refresh(config, row.datasetId), new Promise(done => setTimeout(done, REFRESH_WAIT_MS).unref())]);
    const settled = runs.settle(await store().get(row.id));
    if (runs.isActive(row.id) || settled.status !== 'created') return no('The export is not finished.');
    if ((settled.progress || {}).projectGone) return no('The project is not in cryoSPARC any more.');
    if (stateWords(settled).key !== 'done') return no('Its jobs are not all finished.');
    const share = await store().shareOf(row.id);
    if (share && runs.sharing.settle(share).state !== 'shared') return no('The project is not shared yet.');
    const done = await runs.resendFinished({ config, row: settled, share: share && runs.sharing.settle(share) });
    if (done.problem) return no(done.problem);
    console.log(`[cryoem] export ${row.id}: finished e-mail sent again by user ${req.user.id}`);
    return res.json({ export: await oneDetail(row.id, req.user) });
  }));

  addReportPrefillRoutes(router, {
    coreApi, need, view: guards.view, directUserOnly: guards.directUserOnly, handle, toId, datasetEvidence,
    records: async () => (await listed(theParts())).datasets
  });

  addAiRoutes(router, {
    coreApi, guards, handle, theParts, oneDataset, showing, listed, toId, express, optionsFor, valuesFor,
    listsFor, lookUp, store, detailed, summaries, startExport, clientFor: exporting.clientFor || createWriter,
    earlierDiameters, datasetEvidence
  });

  return { runs, summaries, datasetEvidence };
}

module.exports = { addExportRoutes, blockedExport, stateWords, EXPORT };
