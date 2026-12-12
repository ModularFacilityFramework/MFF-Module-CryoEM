// An export: recorded as soon as it is asked for, checked (checks.js), then the
// project or workspace, the jobs and their connections are made in cryoSPARC and
// the jobs queued, in that order; then what the jobs do is followed. A new
// project is shared only once the last job is finished (sharing.js), and whoever
// asked, and whoever was given access, is e-mailed once all of it is done
// (mail.js). A project that was there already is shared with nobody while the
// export runs in it (unshare, below): whoever had access is written down first,
// and given it back at the end, or at once if the export stops or fails.
//
// cryoSPARC has no call that is safe to send twice, and a repeated project title
// silently makes a second folder. So: each number is saved as soon as it comes
// back; before anything is made, MFF looks for it by that number or by the mark
// in its description; a call that writes is never repeated; and when an answer is
// lost, the export stops as "outcome unknown" until a person asks it to go on.
// Nothing is ever deleted, cleared, killed or queued a second time; the only thing
// taken away is people's access, while the export runs.
const { CryosparcError } = require('../cryosparc/client');
const { runWorker } = require('../cryosparc/runWorker');
const { createWriter } = require('./client');
const { NO_SUCH_TABLE } = require('../cryosparc/config');
const { TESTED_VERSIONS } = require('./checks');
const {
  jobPlan, differences, hasMarker, descriptionOf, jobTitle, stateOf, unsharedBy, firstAddress, labelOf, tunePending, laterKeys
} = require('./plan');
const picking = require('./picking');
const { createSharing } = require('./sharing');
const { createExportMail, mails, FINISHED, ADDRESS } = require('./mail');
const { datesInText } = require('../utils/dates');

const DISC_TIMEOUT_MS = 5 * 60 * 1000;
// a call whose answer was lost may still be at work in cryoSPARC
const UNKNOWN_WAIT_MS = 5 * 60 * 1000;
// how often jobs are asked about while somebody looks, and while nobody does
const WATCHED_EVERY_MS = 30 * 1000;
// how often the exports' projects are looked for in cryoSPARC while somebody looks
const VERIFY_EVERY_MS = 30 * 1000;
const TIMER_MS = 5 * 60 * 1000;
// while a project waits to be shared, its jobs are asked about this often
const SHARE_EVERY_MS = 60 * 1000;
const UNFINISHED = ['creating', 'stopped', 'unknown'];
// what the jobs add up to that the person is told of before everything is done
// the only job event a person is e-mailed about before the end: a failure. Nothing is
// sent while the chain is still going, and never for a job waiting for a person
const TOLD = ['failed'];
// while nobody looks, jobs are asked about this long for the finished e-mail
const OWED_FOR_MS = 30 * 24 * 60 * 60 * 1000;

const stepLabel = key => ({
  preflight: 'the checks', project: 'the project', workspace: 'the workspace', share: 'sharing'
}[key] || labelOf(key));

// What to do about an export that ended early, in plain words; '' for any other.
// The e-mail and the history both say it, and they speak only of what was seen
// in cryoSPARC (progress.found).
//   onPage  said on the export's own row, where the buttons are just below
function whatToDo(row, waitMs = UNKNOWN_WAIT_MS, onPage = false) {
  if (row.status === 'failed') {
    return 'Nothing was made in cryoSPARC. Correct what the message says, then press Export to cryoSPARC again.';
  }
  if (row.status !== 'stopped' && row.status !== 'unknown') return '';
  const progress = row.progress || {};
  const project = progress.project || {};
  const found = progress.found;
  const ws = (progress.workspace || {}).uid;
  const jobs = (progress.jobs || []).filter(j => j.uid);
  const history = 'under "Exports of this dataset" (press Export to cryoSPARC on the dataset to see it)';
  const goOn = onPage ? 'the Continue button just below' : `Continue ${history}`;
  const closeIt = onPage ? 'the Close export button just below' : `Close export ${history}`;
  const lost = 'There is nothing to continue: MFF closes this export by itself when the export window of the dataset ' +
    'is opened, and you can then export again.';
  let seen = '';
  if (ws && !found) seen = `MFF has not looked in cryoSPARC for ${ws} of ${project.uid} yet. `;
  else if (ws && found.failed) seen = `MFF could not look in cryoSPARC, so does not say what is there. `;
  else if (ws && !found.workspace) return `cryoSPARC has no workspace ${ws} in ${project.uid} (MFF looked). ${lost}`;
  else if (ws) {
    const missing = jobs.filter(j => !found.jobs.includes(j.uid));
    if (missing.length) {
      return `cryoSPARC has workspace ${ws} of ${project.uid}, but not ${missing.map(j => j.uid).join(', ')} (MFF looked). ${lost}`;
    }
    seen = `cryoSPARC has workspace ${ws} of ${project.uid}${jobs.length
      ? ` with ${jobs.length} job${jobs.length > 1 ? 's' : ''}, ${found.queued.length || 'none'} queued` : ''} (MFF looked). `;
  } else if (project.made) seen = `The new project ${project.uid} was made. `;
  // the tries of a tuned one gave nothing to go on with: going on would not help
  if (row.step === 'pick' && progress.tune && !Number.isInteger(progress.tune.chosen)) {
    return `${seen}Look at the 2D classes of the tries. Then press ${closeIt} and export again with the diameter typed.`;
  }
  if (row.status === 'unknown') {
    return `${seen}MFF does not know whether cryoSPARC did the last step. Press ${goOn}, from ` +
      `${Math.ceil(waitMs / 60000)} minutes after it stopped: MFF looks first and makes only what is missing.`;
  }
  return `${seen}Correct what the message says, then press ${goOn}: only what is missing is made. ` +
    `If it cannot be corrected, press ${onPage ? 'the Close export button' : 'Close export'} and export again.`;
}

// what the jobs add up to: an export whose diameter is still to be chosen is not
// done when the tries are
const totalOf = (row, jobs) => {
  const total = stateOf(jobs);
  return total.state === 'done' && tunePending(row) ? { state: 'running', job: 'pick' } : total;
};

// an export stopped for a reason that leaves nothing in doubt
class Stop extends Error {}

function createExportRuns({
  store, clientFor = createWriter, run = runWorker, notify = null, listUsers = null, now = Date.now, log = console,
  unknownWaitMs = UNKNOWN_WAIT_MS, discTimeoutMs = DISC_TIMEOUT_MS, curationAt, shareEveryMs = SHARE_EVERY_MS,
  notifyCc = false, notifyExtra = false, webBase = null, copyTo = '',
  // the cryoSPARC tab's list: `tabChanged` when an export has made a project or a
  // workspace, `tabTick` on the timer's long turn
  tabChanged = null, tabTick = null, timerMs = TIMER_MS
}) {
  // never in the export's way, and never an error to it
  const tellTab = (call, what) => {
    if (!call) return;
    Promise.resolve().then(() => call()).catch(err => log.error(`[cryoem] export: the cryoSPARC tab's list was not read after ${what}: ${err.message}`));
  };
  const mail = createExportMail({
    store, notify, listUsers, now, log, notifyCc, notifyExtra, webBase, copyTo, ...(curationAt ? { curationAt } : {})
  });
  const active = new Map();
  // what was last seen in cryoSPARC of the exports that ended early
  const looked = new Map();
  const sharing = createSharing({
    store, mail, listUsers, now, log, unknownWaitMs, ...(curationAt ? { curationAt } : {}), isRunning: id => active.has(id)
  });
  let follower = null;
  let following = null;
  let followedAt = 0;
  let followProblem = '';

  async function preflight(ctx) {
    const { client, config, settings, progress } = ctx;
    const version = await client.version();
    if (!TESTED_VERSIONS.includes(version)) {
      throw new Stop(`cryoSPARC reports version ${version}. The export was worked out on ${TESTED_VERSIONS.join(', ')} only.`);
    }
    await client.signIn();
    const me = await client.me();
    if (!me.admin || !me.id) throw new Stop(`MFF is signed in as "${me.name}", which is not a cryoSPARC administrator.`);
    if (config.exportAccount && me.name !== config.exportAccount) {
      throw new Stop(`MFF is signed in to cryoSPARC as "${me.name}", but exports are to belong to "${config.exportAccount}".`);
    }
    if (progress.ownerId && progress.ownerId !== me.id) {
      throw new Stop(`This export was started with the cryoSPARC account "${progress.account}", and MFF is now ` +
        `signed in as "${me.name}".`);
    }
    ctx.me = me;
    progress.ownerId = me.id;
    progress.account = me.name;
    if (settings.share.some(s => s.level === 'read') && !(await client.hasReadOnlySharing())) {
      throw new Stop('This cryoSPARC cannot share read-only at the moment. MFF does not give full access instead.');
    }
    if (settings.share.length) {
      const users = await client.users();
      const missing = settings.share.filter(s => !users.some(u => u.id === s.userId && u.login === s.login));
      if (missing.length) throw new Stop(`Not a cryoSPARC user any more: ${missing.map(s => s.login).join(', ')}.`);
    }
    if (settings.queue) {
      const lanes = await client.targets();
      if (!lanes.some(l => l.lane === settings.lane && l.cluster && l.asCreator)) {
        throw new Stop(`The lane ${settings.lane} is not there, or its jobs would not start as whoever created them.`);
      }
    }
    // Import Movies looks for the files only once, so they are looked at again
    // when an export goes on and that job does not exist yet
    if (!ctx.fresh && !(progress.jobs || []).some(j => j.key === 'import' && j.uid)) await discAgain(ctx);
  }

  async function discAgain({ row, discRequest }) {
    let answer;
    try {
      answer = await run(discRequest, { timeoutMs: discTimeoutMs });
    } catch (err) {
      // cut short by a restart: the export is left as it is, for the next start
      if (err.stopped) await new Promise(() => {});
      throw new Stop(`The movies could not be looked at again: ${err.message}.`);
    }
    if (!answer.dataset.ok) throw new Stop(`The dataset folder cannot be used: ${answer.dataset.why}.`);
    const m = answer.match;
    if (m.capped || Object.keys(m.refused).length || m.count !== row.request.movies) {
      throw new Stop(`The movies on disc are not those that were checked: ${m.count} now, ${row.request.movies} then.`);
    }
    if (answer.parent && !answer.parent.ok) throw new Stop(`The folder for the new project cannot be used: ${answer.parent.problem}.`);
  }

  async function theProject(ctx) {
    const { client, settings, progress, me, row } = ctx;
    const kept = progress.project || (settings.mode === 'existing' ? settings.project : null);
    let project;
    if (kept) {
      project = await client.project(kept.uid);
      if (!project || project.id !== kept.id) throw new Stop(`cryoSPARC no longer has the project ${kept.uid} that was chosen.`);
    } else {
      const marked = (await client.projectsOf(me.id)).filter(p => hasMarker(p.description, row.marker, 'project'));
      if (marked.length > 1) {
        throw new Stop(`More than one project carries this export's mark: ${marked.map(p => p.uid).join(', ')}.`);
      }
      // a new project is never made without its folder, or when another was asked for
      if (!marked[0] && settings.mode !== 'new') throw new Stop('Choose the project.');
      if (!marked[0] && !row.request.parent) throw new Stop('Choose the folder for the new project.');
      project = marked[0] || await ctx.write(() => client.createProject({
        parent: row.request.parent,
        title: settings.projectTitle,
        description: ctx.describe('project')
      }));
      // the cryoSPARC tab shows it at once
      tellTab(tabChanged, `making ${project.uid}`);
    }
    // its number is kept before anything else is looked at: going on must find
    // this project again and never make a second one
    progress.project = {
      id: project.id, uid: project.uid, title: project.title, dir: project.dir, made: settings.mode === 'new'
    };
    await ctx.keep();
    // the account MFF signs in with is always the owner; MFF changes no owner
    if (project.ownerId !== me.id) {
      throw new Stop(`cryoSPARC says ${project.uid} belongs to someone other than "${me.name}".`);
    }
    if (project.unusable) throw new Stop(`Nothing can be added to ${project.uid}: ${project.unusable}.`);
  }

  // A project that was there already: everyone who has access to it (full and
  // read-only, never the owner) is written down, and then has it taken away while
  // the export runs. sharing.js gives it back. Going on with an export whose access
  // was not given back yet keeps what was written down, with anyone added since
  async function unshare(ctx) {
    const { client, settings, progress, me, row } = ctx;
    if (settings.mode !== 'existing') return;
    const { uid } = progress.project;
    const project = await client.project(uid);
    if (!project || project.id !== progress.project.id) throw new Stop(`cryoSPARC no longer has the project ${uid} that was chosen.`);
    const users = await client.users();
    const userOf = id => users.find(u => u.id === id) || { id, login: '', name: '', emails: [] };
    const has = [
      ...project.fullAccess.filter(id => id !== me.id).map(id => ({ id, level: 'full' })),
      ...project.readOnly.filter(id => id !== me.id && !project.fullAccess.includes(id)).map(id => ({ id, level: 'read' }))
    ].map(({ id, level }) => {
      const user = userOf(id);
      return { userId: id, login: user.login || id, name: user.name || '', level, email: firstAddress(user.emails) };
    });
    const share = await store().shareOf(row.id);
    const open = !!progress.unshare && !!share && share.state !== 'shared';
    const kept = open ? progress.unshare.snapshot || [] : [];
    progress.unshare = { snapshot: [...kept, ...has.filter(h => !kept.some(k => k.userId === h.userId))], at: now() };
    // written down before anything is taken away
    await ctx.keep();
    if (!(await store().resetShare(row.id, now()))) {
      throw new Stop(`${uid} is being shared again at this moment. Try again in a minute.`);
    }
    for (const person of has) {
      await ctx.write(() => (person.level === 'full'
        ? client.removeFullAccess(uid, person.userId) : client.removeReadOnly(uid, person.userId)));
    }
    const after = await client.project(uid);
    const left = after ? [...after.fullAccess, ...after.readOnly].filter(id => id !== me.id) : [];
    if (left.length) {
      throw new Stop(`After taking access away, cryoSPARC still lists ${left.map(id => userOf(id).login || id).join(', ')} on ${uid}.`);
    }
    const named = progress.unshare.snapshot.map(p => `${p.login} (${p.level})`).join(', ') || 'nobody';
    log.log(`[cryoem] export ${row.id}: ${uid} shared with nobody while the export runs; ` +
      `taken away now from ${has.map(p => `${p.login} (${p.level})`).join(', ') || 'nobody'}; written down to give back: ${named}`);
  }

  async function theWorkspace(ctx) {
    const { client, settings, progress, row } = ctx;
    const list = (await client.workspaces(progress.project.uid)).filter(w => !w.deleted);
    if (progress.workspace) {
      if (!list.some(w => w.uid === progress.workspace.uid)) {
        throw new Stop(`The workspace ${progress.workspace.uid} is not in cryoSPARC any more.`);
      }
      return;
    }
    const marked = list.filter(w => !(progress.dropped || []).includes(w.uid) && hasMarker(w.description, row.marker, 'workspace'));
    if (marked.length > 1) {
      throw new Stop(`More than one workspace carries this export's mark: ${marked.map(w => w.uid).join(', ')}.`);
    }
    const workspace = marked[0] || await ctx.write(() => client.createWorkspace(progress.project.uid,
      { title: settings.workspaceTitle, description: ctx.describe('workspace') }));
    // nothing is built into a workspace that cryoSPARC does not list
    if (!marked[0] && !(await liveWorkspace(client, progress.project.uid, workspace.uid))) {
      throw new Stop(`cryoSPARC answered that it made workspace ${workspace.uid} in ${progress.project.uid}, but does not ` +
        'list it. Nothing was built in it.');
    }
    progress.workspace = { uid: workspace.uid };
    await ctx.keep();
    tellTab(tabChanged, `making ${workspace.uid} in ${progress.project.uid}`);
  }

  const record = (progress, key) => progress.jobs.find(j => j.key === key);

  // cryoSPARC keeps the records of what was deleted: those are not there
  const liveWorkspace = async (client, project, uid) =>
    (await client.workspaces(project)).some(w => w.uid === uid && !w.deleted);
  const inPlace = (job, workspace) => !!job && !job.deleted && (!job.workspaces || job.workspaces.includes(workspace));

  // What cryoSPARC has of an export at this moment, read and nothing else:
  // { at, workspace: whether it is there, jobs: the numbers found in it,
  //   queued: of those, the ones no longer waiting to be queued, unconnected }
  // or { at, failed: true } where cryoSPARC could not be asked
  async function lookFor(client, progress, planned = []) {
    const at = now();
    try {
      const P = (progress.project || {}).uid;
      const ws = (progress.workspace || {}).uid;
      if (!P || !ws || !(await liveWorkspace(client, P, ws))) return { at, workspace: false, jobs: [], queued: [], unconnected: [] };
      const made = (progress.jobs || []).filter(j => j.uid);
      const found = made.length ? await client.jobsNamed(P, made.map(j => j.uid)) : [];
      const there = made.map(j => found.find(f => f.uid === j.uid)).filter(job => inPlace(job, ws));
      const unconnected = [];
      for (const step of planned) {
        const job = there.find(j => j.uid === (record(progress, step.key) || {}).uid);
        if (job && step.inputs.some(input => !feeds(job, { ...input, parent: (record(progress, input.of) || {}).uid }))) {
          unconnected.push(job.uid);
        }
      }
      return {
        at, workspace: true, jobs: there.map(j => j.uid),
        queued: there.filter(j => j.status !== 'building').map(j => j.uid), unconnected
      };
    } catch (err) {
      if (!(err instanceof CryosparcError)) log.error(`[cryoem] export check: ${err.stack || err.message}`);
      return { at, failed: true };
    }
  }

  // "Continue": what was made before is used again only if cryoSPARC still has
  // all of it. Otherwise: a new workspace and new jobs, and it is said
  async function startAfresh(ctx) {
    const { client, progress, settings, row } = ctx;
    if (!progress.workspace) return;
    const P = progress.project.uid;
    const ws = progress.workspace.uid;
    const made = progress.jobs.filter(j => j.uid);
    let why = '';
    if (!(await liveWorkspace(client, P, ws))) why = `cryoSPARC has no workspace ${ws} in ${P}`;
    else if (made.length) {
      const found = await client.jobsNamed(P, made.map(j => j.uid));
      const lost = made.filter(j => !inPlace(found.find(f => f.uid === j.uid), ws)).map(j => j.uid);
      if (lost.length) why = `cryoSPARC does not have ${lost.join(', ')} in ${ws} of ${P}`;
    }
    if (!why) return;
    const old = made.map(j => j.uid);
    progress.note = `${why}, so MFF made a new workspace and new jobs.` +
      (old.length ? ` Not used again: ${old.join(', ')}.` : '');
    log.log(`[cryoem] export ${row.id}: ${progress.note}`);
    // the workspace given up carries this export's mark: it is not to be found by it
    progress.dropped = [...(progress.dropped || []), ws];
    delete progress.workspace;
    delete progress.tune;
    ctx.planned = jobPlan(settings, row.request.files);
    progress.jobs = [...ctx.planned.map(j => j.key), ...laterKeys(settings)].map(key => ({ key, uid: null, status: '' }));
    await ctx.keep();
  }

  async function makeJobs(ctx) {
    const { client, settings, progress, planned, row } = ctx;
    const P = progress.project.uid;
    const there = await client.jobsIn(P, progress.workspace.uid);
    for (const job of planned) {
      await ctx.at(job.key);
      const kept = record(progress, job.key);
      if (kept.uid) {
        if (!inPlace(await client.job(P, kept.uid), progress.workspace.uid)) {
          throw new Stop(`${kept.uid} is not in ${progress.workspace.uid} of ${P} in cryoSPARC any more.`);
        }
        continue;
      }
      const marked = there.filter(j => !j.deleted && hasMarker(j.description, row.marker, job.key));
      if (marked.length > 1) {
        throw new Stop(`More than one job carries this export's mark: ${marked.map(j => j.uid).join(', ')}.`);
      }
      const made = marked[0] || await ctx.write(() => client.createJob(P, progress.workspace.uid, {
        type: job.type, title: jobTitle(settings, job), description: ctx.describe(job.key), params: job.params
      }));
      kept.uid = made.uid;
      kept.status = made.status;
      await ctx.keep();
    }
  }

  const feeds = (job, input) => (job.connections[input.slot] || [])
    .some(c => c.job === input.parent && c.output === input.output);

  async function connectAndVerify(ctx) {
    const { client, progress, planned } = ctx;
    const P = progress.project.uid;
    for (const step of planned) {
      await ctx.at(step.key);
      const uid = record(progress, step.key).uid;
      let job = await client.job(P, uid);
      if (!job) throw new Stop(`${uid} is not in cryoSPARC any more.`);
      // one that has been queued already, by MFF or by a person, is not touched
      if (job.status !== 'building') continue;
      const wanted = step.inputs.map(input => ({ ...input, parent: record(progress, input.of).uid }));
      for (const input of wanted) {
        if (feeds(job, input)) continue;
        if ((job.connections[input.slot] || []).length) throw new Stop(`${uid} has another input connected.`);
        await ctx.write(() => client.connect(P, uid, input.slot, input.parent, input.output));
        job = await client.job(P, uid);
        if (!job) throw new Stop(`${uid} is not in cryoSPARC any more.`);
      }
      const wrong = differences(step, job);
      for (const input of wanted) {
        if (!feeds(job, input)) wrong.push(`its ${input.slot} are not connected to ${input.parent}`);
      }
      if (wrong.length) throw new Stop(`${uid} (${step.label}) is not as it was asked for: ${wrong.join('; ')}.`);
    }
  }

  async function queue(ctx) {
    const { client, settings, progress, planned } = ctx;
    const P = progress.project.uid;
    if (!settings.queue) return;
    for (const step of planned) {
      await ctx.at(step.key);
      const kept = record(progress, step.key);
      const job = await client.job(P, kept.uid);
      if (!job) throw new Stop(`${kept.uid} is not in cryoSPARC any more.`);
      if (['failed', 'killed'].includes(job.status)) {
        throw new Stop(`${kept.uid} (${step.label}) has ${job.status}: the jobs after it were not queued.`);
      }
      // one that MFF queued before is not queued again, though a person may
      // since have cleared it
      if (kept.queued || job.status !== 'building') continue;
      // curation runs on cryoSPARC's own machine: it takes no lane
      await ctx.write(() => client.enqueue(P, kept.uid, step.key === 'curate' ? null : settings.lane));
      kept.queued = true;
      kept.status = 'queued';
      await ctx.keep();
    }
  }

  // whether anything exists in cryoSPARC for an export
  const madeSomething = progress => !!((progress.project && progress.project.made) || progress.workspace ||
    (progress.jobs || []).some(j => j.uid));

  // whoever asked is told how an export ended, as they need not have waited for it
  const tellEnd = (row, detail, progress, status, step) => {
    const ended = { ...row, progress, status, step };
    return mail.tell(row, `ended ${now()}`,
      mails.ended(ended, detail, step ? stepLabel(step) : '', whatToDo(ended, unknownWaitMs)), true);
  };

  // ends one for which nothing was made: another can be asked for at once. Access
  // taken away from a project that was there already is given back
  async function failed(row, step, detail, progress, ctx = null) {
    log.log(`[cryoem] export ${row.id} failed at ${step}, nothing was made: ${detail}`);
    const taken = unsharedBy({ ...row, progress });
    if (!taken) await store().dropShare(row.id);
    await mail.forget(row.id);
    await store().save(row.id, { status: 'failed', step, detail, progress, updatedAt: now() });
    if (taken && ctx) await sharing.giveBack({ client: ctx.client, config: ctx.config, row: { ...row, status: 'failed', progress } });
    await tellEnd(row, detail, progress, 'failed', step);
  }

  // The first part of a new export: what is asked for is looked at, and what is
  // to be made is settled and recorded. `prepare` resolves { checked, problem }
  // or { checked, request, discRequest }. Resolves the row to make, or null
  async function prepared(row, prepare) {
    let ready;
    try {
      ready = await prepare();
    } catch (err) {
      log.error(`[cryoem] export ${row.id}: ${err.stack || err.message}`);
      ready = { problem: 'The export failed on the server.' };
    }
    const progress = { jobs: [], ...(ready.checked ? { check: ready.checked } : {}) };
    for (const step of (ready.checked || {}).steps || []) {
      if (step.status !== 'ok') log.log(`[cryoem] export ${row.id}: ${step.key} ${step.status}: ${step.text}`);
    }
    if (ready.problem) {
      await failed(row, 'preflight', datesInText(ready.problem), progress);
      return null;
    }
    await store().save(row.id, { request: ready.request, progress, updatedAt: now() });
    // what is to be shared is written down before anything is made
    const { settings } = ready.request;
    if (settings.mode === 'new' && settings.share.length) await store().createShare(row.id, now());
    await mail.expect(row.id, row.createdBy);
    return { row: { ...row, request: ready.request, progress }, discRequest: ready.discRequest };
  }

  //   fresh  its movies have just been looked at, and nothing has been asked of
  //          cryoSPARC for it before
  //   goingOn  a person asked to go on with one that stopped
  async function perform(row, config, discRequest, fresh, goingOn = false) {
    const progress = { jobs: [], ...row.progress };
    const settings = row.request.settings;
    const planned = jobPlan(settings, row.request.files, (progress.tune || {}).chosen);
    // those the tries will choose are listed from the start, so that nothing is
    // taken as finished before they are
    for (const key of [...planned.map(j => j.key), ...laterKeys(settings)]) {
      if (!progress.jobs.some(j => j.key === key)) progress.jobs.push({ key, uid: null, status: '' });
    }
    let writing = false;
    let step = 'preflight';
    const ctx = {
      row, config, settings, progress, planned, discRequest, fresh, me: null,
      client: clientFor(config.connection),
      describe: at => descriptionOf({ marker: row.marker, step: at, datasetPath: row.datasetPath, at: row.createdAt }),
      keep: () => store().save(row.id, { progress, updatedAt: now() }),
      at: async key => {
        step = key;
        await store().save(row.id, { step: key, updatedAt: now() });
      },
      write: async act => {
        writing = true;
        const answer = await act();
        writing = false;
        return answer;
      }
    };
    try {
      await ctx.at('preflight');
      await preflight(ctx);
      await ctx.keep();
      await ctx.at('project');
      await theProject(ctx);
      await unshare(ctx);
      await ctx.at('workspace');
      if (goingOn) await startAfresh(ctx);
      await theWorkspace(ctx);
      await makeJobs(ctx);
      await connectAndVerify(ctx);
      await queue(ctx);
      // it says "made" only of what cryoSPARC shows now
      progress.found = await lookFor(ctx.client, progress, ctx.planned);
      if (!progress.found.failed) {
        const missing = ctx.planned.map(j => record(progress, j.key).uid).filter(uid => !progress.found.jobs.includes(uid));
        if (!progress.found.workspace) throw new Stop(`cryoSPARC has no workspace ${progress.workspace.uid} after the jobs were made.`);
        if (missing.length) throw new Stop(`cryoSPARC does not show ${missing.join(', ')} after they were made.`);
        if (progress.found.unconnected.length) throw new Stop(`Not connected in cryoSPARC: ${progress.found.unconnected.join(', ')}.`);
      }
      const jobs = await jobsAsMade(ctx);
      const total = totalOf({ ...row, progress }, jobs);
      await store().save(row.id, {
        status: 'created', step: '', detail: '', progress, state: total.state, stateJob: total.job, stateAt: now(),
        updatedAt: now()
      });
      const { uid, dir, made } = progress.project;
      log.log(`[cryoem] export ${row.id}: ${made ? `new project ${uid} made in ${dir}, with workspace ${progress.workspace.uid}`
        : `workspace ${progress.workspace.uid} added to the existing project ${uid} (${dir}); no project made`}`);
    } catch (err) {
      // a refusal says nothing was done; anything else during a write is open
      const open = writing && err.refused !== true;
      const known = err instanceof Stop || err instanceof CryosparcError;
      if (!known) log.error(`[cryoem] export ${row.id}: ${err.stack || err.message}`);
      let detail = known ? datesInText(err.message) : 'The export failed on the server.';
      if (open) detail += ' It is not known whether cryoSPARC did it.';
      if (fresh && !open && !madeSomething(progress)) {
        await failed(row, step, detail, progress, ctx);
        return;
      }
      log.log(`[cryoem] export ${row.id} ${open ? 'outcome unknown' : 'stopped'} at ${step}: ${detail}`);
      const status = open ? 'unknown' : 'stopped';
      // what is said to be there is what cryoSPARC shows, not what was asked for
      if (progress.project) progress.found = await lookFor(ctx.client, progress, ctx.planned);
      await store().save(row.id, { status, step, detail, progress, updatedAt: now() });
      // nobody is left without their access
      if (unsharedBy({ ...row, progress })) await sharing.giveBack({ client: ctx.client, config, row: { ...row, status, progress } });
      await tellEnd(row, detail, progress, status, step);
    }
  }

  // the jobs' states right after making them, for the first thing shown
  async function jobsAsMade({ client, progress }) {
    try {
      const found = await client.jobsNamed(progress.project.uid, progress.jobs.filter(j => j.uid).map(j => j.uid));
      for (const job of progress.jobs) {
        const now3 = found.find(f => f.uid === job.uid);
        if (now3) job.status = now3.status;
      }
    } catch (err) {
      // they are asked about again later
    }
    return progress.jobs.filter(j => j.uid);
  }

  function begin(row, config, discRequest, prepare = null, goingOn = false) {
    const work = async () => {
      if (!prepare) return perform(row, config, discRequest, false, goingOn);
      const next = await prepared(row, prepare);
      return next ? perform(next.row, config, next.discRequest, true) : undefined;
    };
    const done = work()
      .catch(err => log.error(`[cryoem] export ${row.id}: ${err.stack || err.message}`))
      .finally(() => active.delete(row.id));
    active.set(row.id, done);
  }

  // an export that says it is being made, but is not: MFF was restarted. One
  // still being checked had made nothing; of the others, what the last call did
  // is not known
  const settle = row => {
    if (row.status !== 'creating' || active.has(row.id)) return row;
    return (row.request || {}).movies === undefined
      ? { ...row, status: 'failed', detail: 'MFF was restarted before anything was made in cryoSPARC.' }
      : { ...row, status: 'unknown', detail: 'MFF was restarted while making it.' };
  };

  // seconds still to wait before an export whose outcome is unknown may go on
  const waitLeft = row => (row.status === 'unknown'
    ? Math.max(0, Math.ceil((row.updatedAt + unknownWaitMs - now()) / 1000)) : 0);

  // the jobs of an export, as cryoSPARC has them now: written into `progress`.
  // false when there is nothing to ask about
  async function askJobs(client, progress) {
    const known = (progress.jobs || []).filter(j => j.uid);
    if (!progress.project || !known.length) return false;
    const project = await client.project(progress.project.uid);
    let found = [];
    if (project && project.id === progress.project.id) {
      if (project.removed) progress.projectGone = project.removed;
      else found = await client.jobsNamed(progress.project.uid, known.map(j => j.uid));
    } else {
      progress.projectGone = 'deleted';
    }
    for (const job of known) {
      const at = found.find(f => f.uid === job.uid && !f.deleted);
      Object.assign(job, at ? {
        status: at.status, queueStatus: at.queueStatus, queueMessage: at.queueMessage, error: at.error, items: at.items
      } : { status: 'gone', queueStatus: '', queueMessage: '', error: '' });
    }
    return true;
  }

  // An export's project is deleted or detached in cryoSPARC: the export is shown
  // as gone, plainly. Nothing that was still to come is done: its sharing is
  // dropped and the e-mails not yet sent are forgotten. It blocks nothing.
  async function settleGone(row, progress) {
    for (const job of progress.jobs || []) {
      if (job.uid) Object.assign(job, { status: 'gone', queueStatus: '', queueMessage: '', error: '' });
    }
    progress.checkedAt = now();
    await store().save(row.id, { progress, state: 'gone', stateJob: '', stateAt: now() });
    await store().dropShare(row.id);
    for (const kept of await store().mails()) {
      if (kept.exportId === row.id && ['pending', 'failed'].includes(kept.state)) await store().dropMail(row.id, kept.mark);
    }
    log.log(`[cryoem] export ${row.id}: its project ${((progress.project || {}).uid) || ''} is ${progress.projectGone} in cryoSPARC`);
  }

  // `share` with, for each person who has no MFF account and no address kept (shared
  // before the address was kept), the address cryoSPARC holds for them now
  const withAddresses = client => async share => {
    const results = (share && share.results) || [];
    if (!results.some(r => !r.mffUser && !r.email)) return share;
    const users = await client.users();
    return {
      ...share,
      results: results.map(r => {
        if (r.mffUser || r.email) return r;
        const user = users.find(u => u.login === r.login);
        const email = user ? user.emails.map(e => String(e).trim()).find(e => ADDRESS.test(e)) : '';
        return email ? { ...r, email } : r;
      })
    };
  };

  async function followOne(client, row, share) {
    const progress = row.progress;
    if (!(await askJobs(client, progress))) return;
    if (progress.projectGone) {
      await settleGone(row, progress);
      return;
    }
    const known = progress.jobs.filter(j => j.uid);
    const total = totalOf(row, known);
    progress.checkedAt = now();
    const changes = { progress, state: total.state, stateJob: total.job, stateAt: now() };
    // told once for each of these
    const mark = `${total.state}:${total.job}`;
    if (TOLD.includes(total.state) && row.notified !== mark) {
      changes.notified = mark;
      await mail.tell(row, `jobs ${mark}`, mails.jobs(row, total, share), true);
    }
    await store().save(row.id, changes);
  }

  // whether the tries of a tuned export have all finished, and nothing is chosen yet
  const triesDone = row => {
    if (row.status !== 'created' || !tunePending(row) || (row.progress || {}).projectGone) return false;
    const last = (row.progress.jobs || []).filter(j => /^trycls\d$/.test(j.key));
    return last.length > 0 && last.every(j => j.uid && j.status === 'completed');
  };

  // The tries have finished: each window's particles in classes better than
  // GOOD_CLASS_A are counted from the 2D jobs' own result files, the best window
  // is kept, and the export goes on to pick and extract with it. Where no window
  // has a good class the export stops and says so
  async function chooseWindow(client, config, row) {
    const progress = row.progress;
    const P = progress.project.uid;
    const settings = row.request.settings;
    const jobs = [];
    for (const job of progress.jobs.filter(j => /^trycls\d$/.test(j.key))) {
      const files = await client.classFiles(P, job.uid);
      if (!files || !files.averages || !files.particles) {
        log.error(`[cryoem] export ${row.id}: ${job.uid} names no result files to tune by`);
        return;
      }
      jobs.push({ uid: job.uid, ...files });
    }
    let answer;
    try {
      answer = await run({ task: 'classScores', dir: progress.project.dir, jobs, limitA: picking.GOOD_CLASS_A },
        { timeoutMs: discTimeoutMs });
    } catch (err) {
      // asked again on the next turn
      log.error(`[cryoem] export ${row.id}: the 2D results could not be read: ${err.message}`);
      return;
    }
    const scores = answer.results.map((r, i) => ({ ...settings.pick.tune.windows[i], job: r.uid, particles: r.particles }));
    const chosen = picking.bestWindow(scores);
    progress.tune = { scores, at: now(), ...(chosen === null ? {} : { chosen }) };
    if (chosen === null) {
      const detail = `No window tried gave a 2D class better than ${picking.GOOD_CLASS_A} Å.`;
      const status = 'stopped';
      progress.found = await lookFor(client, progress);
      await store().save(row.id, { status, step: 'pick', detail, progress, updatedAt: now() });
      log.log(`[cryoem] export ${row.id} stopped: ${detail}`);
      if (unsharedBy(row)) await sharing.giveBack({ client, config, row: { ...row, status, progress } });
      await tellEnd(row, detail, progress, status, 'pick');
      return;
    }
    const window = scores[chosen];
    log.log(`[cryoem] export ${row.id}: tuning chose ${window.minDiameterA} to ${window.maxDiameterA} Å ` +
      `(${scores.map(s => s.particles).join(', ')} particles in good classes)`);
    await store().save(row.id, { status: 'creating', step: 'preflight', detail: '', progress, updatedAt: now() });
    begin(await store().get(row.id), config, null);
  }

  const followerFor = config => {
    const key = JSON.stringify(config.connection);
    if (!follower || follower.key !== key) follower = { key, client: clientFor(config.connection) };
    return follower.client;
  };

  // Whether the projects of the exports are still in cryoSPARC: one call lists them
  // all. A project that is deleted, or detached, is shown as gone (settleGone).
  // Not more often than every VERIFY_EVERY_MS, and never in the way of a page
  let verifying = null;
  let verifiedAt = 0;
  function verify(config, { force = false } = {}) {
    if (verifying || (!force && now() - verifiedAt < VERIFY_EVERY_MS)) return verifying || Promise.resolve();
    verifying = (async () => {
      const rows = (await store().all()).filter(r => r.status === 'created' && r.progress && r.progress.project &&
        r.progress.project.uid && !r.progress.projectGone);
      verifiedAt = now();
      if (!rows.length || !config.connection) return;
      const listed = await followerFor(config).allProjects();
      const byUid = new Map(listed.map(p => [p.uid, p]));
      for (const row of rows) {
        const project = byUid.get(row.progress.project.uid);
        const why = project && project.id === row.progress.project.id ? project.removed : 'deleted';
        if (!why) continue;
        row.progress.projectGone = why;
        await settleGone(row, row.progress);
      }
    })().catch(err => {
      if (err.errno !== NO_SUCH_TABLE && !(err instanceof CryosparcError)) log.error(`[cryoem] export check: ${err.stack || err.message}`);
    }).finally(() => { verifying = null; });
    return verifying;
  }

  // What is in cryoSPARC now, for the exports of one dataset about to be shown:
  // the project and each job are asked about afresh, whatever the state was. A
  // project that is gone stays gone. Never throws; cryoSPARC not answering leaves
  // the records as they were.
  async function refresh(config, datasetId) {
    try {
      const all = (await store().ofDataset(datasetId)).filter(r => r.progress && r.progress.project &&
        r.progress.project.uid && !r.progress.projectGone);
      const rows = all.filter(r => r.status === 'created');
      const early = all.filter(r => ['stopped', 'unknown'].includes(settle(r).status) && r.progress.workspace);
      if ((!rows.length && !early.length) || !config.connection) return;
      const client = followerFor(config);
      const shares = await store().shares();
      for (const row of rows) await followOne(client, row, shares.get(row.id));
      // kept here only: the row is left to "Continue"
      for (const row of early) looked.set(row.id, await lookFor(client, row.progress));
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE && !(err instanceof CryosparcError)) log.error(`[cryoem] export refresh: ${err.stack || err.message}`);
    }
  }

  // one left unfinished is not shared by MFF; "Share now" still can. Access taken
  // away from a project that was there already is given back
  async function close(row, config = null) {
    await store().save(row.id, { status: 'closed', updatedAt: now() });
    await mail.forget(row.id);
    if (unsharedBy(row)) {
      // if it cannot be done now, the timer does it
      if (config && config.connection) {
        await sharing.giveBack({ client: clientFor(config.connection), config, row: { ...row, status: 'closed' } });
      }
      return;
    }
    await sharing.hold(row.id, 'closed', 'The export was left unfinished, so MFF has not shared the project.');
  }

  // When the export window is opened: an export left unfinished whose project,
  // workspace or jobs are not in cryoSPARC any more is closed by MFF, as if
  // "Close export" had been pressed. Only on an answer from cryoSPARC: where it
  // cannot be asked, the export stays as it is
  async function closeIfLost(client, config, row) {
    const progress = row.progress;
    const P = progress.project.uid;
    const project = await client.project(P);
    const projectGone = !project || project.id !== progress.project.id ? 'deleted' : project.removed || '';
    let lost = projectGone ? [P] : [];
    let found = null;
    if (!projectGone) {
      if (!progress.workspace) return;
      found = await lookFor(client, progress);
      if (found.failed) return;
      lost = found.workspace
        ? (progress.jobs || []).filter(j => j.uid && !found.jobs.includes(j.uid)).map(j => j.uid)
        : [progress.workspace.uid];
    }
    if (!lost.length) return;
    // somebody may have gone on with it while cryoSPARC was asked
    const still = await store().get(row.id);
    if (!still || active.has(row.id) || still.status !== row.status || still.updatedAt !== row.updatedAt) return;
    for (const job of progress.jobs || []) {
      if (job.uid && !(found && found.jobs.includes(job.uid))) {
        Object.assign(job, { status: 'gone', queueStatus: '', queueMessage: '' });
      }
    }
    const what = lost.length > 3 ? `${lost[0]} and ${lost.length - 1} more` : lost.join(', ');
    progress.lost = { what: `${what} ${lost.length > 1 ? 'are' : 'is'}`, workspace: !!found && !found.workspace };
    if (found) progress.found = found;
    if (projectGone) progress.projectGone = projectGone;
    const detail = `MFF closed this export: ${progress.lost.what} not in cryoSPARC. There is nothing to press.`;
    await store().save(row.id, { status: 'closed', detail, progress, updatedAt: now() });
    looked.delete(row.id);
    log.log(`[cryoem] export ${row.id}: closed, ${progress.lost.what} not in cryoSPARC`);
    if (projectGone) {
      // there is no project left to give access to
      await mail.forget(row.id);
      await store().dropShare(row.id);
      return;
    }
    // access taken away and not given back, also one an earlier try left for a
    // person to decide: it is tried now
    const share = unsharedBy(row) ? await store().shareOf(row.id) : null;
    if (share && ['held', 'sharing'].includes(share.state) && !sharing.isActive(row.id)) {
      await store().moveShare(row.id, share.state, { state: 'pending', why: '', detail: '', updatedAt: now() });
    }
    await close({ ...row, status: 'closed', detail, progress }, config);
  }

  async function closeLost(config, datasetId) {
    try {
      if (!config.connection) return;
      const rows = (await store().ofDataset(datasetId)).map(settle).filter(r => ['stopped', 'unknown'].includes(r.status) &&
        r.progress && r.progress.project && r.progress.project.uid && !active.has(r.id));
      if (!rows.length) return;
      const client = followerFor(config);
      for (const row of rows) {
        // one that cannot be asked about does not keep the others waiting
        try {
          await closeIfLost(client, config, row);
        } catch (err) {
          if (!(err instanceof CryosparcError)) log.error(`[cryoem] export ${row.id} closing: ${err.stack || err.message}`);
        }
      }
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) log.error(`[cryoem] export closing: ${err.stack || err.message}`);
    }
  }

  // whether an export's sharing is still MFF's to do. One cut short by a restart
  // counts: it is then handed to a person
  const waitsToShare = (row, share) => !!share && ['pending', 'sharing'].includes(share.state) &&
    settle(row).status !== 'creating' && !sharing.isActive(row.id);

  // asks cryoSPARC what the jobs of finished exports are doing, and shares each
  // project whose time has come. Nothing else is written.
  //   watched     somebody is looking: curation and unqueued jobs are asked about too
  //   sharesOnly  only the exports whose project waits to be shared
  async function follow(config, { watched = true, sharesOnly = false } = {}) {
    if (following) return following;
    following = (async () => {
      const shares = await store().shares();
      if (sharesOnly && ![...shares.values()].some(s => ['pending', 'sharing'].includes(s.state))) return;
      let owed = new Set();
      let owedAgain = new Set();
      if (!sharesOnly) {
        await mail.retry();
        owedAgain = await mail.owedAgain();
        owed = new Set((await store().mails())
          .filter(m => m.mark === FINISHED && m.state === 'pending' && !m.tries).map(m => m.exportId));
      }
      // one whose finished e-mail is still owed is followed whatever its jobs
      // say, so that it goes though nobody looks
      const owes = r => owed.has(r.id) && r.state !== 'gone' && now() - r.createdAt < OWED_FOR_MS;
      const rows = (await store().all()).filter(r => waitsToShare(r, shares.get(r.id)) || (!sharesOnly &&
        r.status === 'created' && (owes(r) || (owedAgain.has(r.id) && r.state !== 'gone') || (!['done', 'gone'].includes(r.state) &&
        // a tuned one goes on by itself, also after it waited for a person
        (watched || ['queued', 'running', ''].includes(r.state) || (r.state === 'waiting' && tunePending(r)))))));
      if (!sharesOnly) followedAt = now();
      if (!rows.length) {
        if (!sharesOnly) followProblem = '';
        return;
      }
      if (!config.connection) {
        followProblem = config.connectionProblem;
        return;
      }
      followerFor(config);
      try {
        if (!TESTED_VERSIONS.includes(await follower.client.version())) {
          throw new CryosparcError('cryoSPARC\'s version is not one the export was worked out on.');
        }
        for (const row of rows) {
          const share = shares.get(row.id);
          // only a finished export's row is written: one that stopped may be
          // gone on with at any moment
          if (row.status === 'created') await followOne(follower.client, row, share);
          else await askJobs(follower.client, row.progress);
          if (triesDone(row)) {
            await chooseWindow(follower.client, config, row);
            continue;
          }
          if (waitsToShare(row, share) && !(row.progress || {}).projectGone) {
            await sharing.consider({ client: follower.client, config, row: settle(row), share });
          }
          // after the sharing, so that it can say the project is shared
          await mail.finishIfDue(row, withAddresses(follower.client));
          if (owedAgain.has(row.id)) await mail.resendOwed(row, shares.get(row.id), withAddresses(follower.client));
        }
        followProblem = '';
      } catch (err) {
        followProblem = err instanceof CryosparcError ? err.message : 'The jobs could not be asked about.';
        if (!(err instanceof CryosparcError)) log.error(`[cryoem] export follow: ${err.stack || err.message}`);
      }
    })().finally(() => { following = null; });
    return following;
  }

  return {
    // makes the row and starts on it; resolves its number
    //   request  what was asked for, as far as it is known before the check
    //   prepare  see prepared()
    //   account  the cryoSPARC user name the export belongs to
    async start({ user, config, datasetId, datasetPath, marker, request, prepare, account }) {
      const at = now();
      const id = await store().create({
        marker, datasetId, datasetPath, userId: user.id, userName: user.name || user.username || '', at, request,
        progress: { jobs: [] }
      });
      log.log(`[cryoem] export ${id}: asked for by user ${user.id} (${user.username}), dataset ${datasetId}, ` +
        `cryoSPARC user ${account}`);
      begin(await store().get(id), config, null, prepare);
      return id;
    },

    // goes on with one that stopped, from what is there already
    async resume({ user, config, row, discRequest }) {
      await store().save(row.id, { status: 'creating', step: 'preflight', detail: '', updatedAt: now() });
      log.log(`[cryoem] export ${row.id}: gone on with by user ${user.id}`);
      looked.delete(row.id);
      begin(await store().get(row.id), config, discRequest, null, true);
    },

    close,

    sharing,
    mail,
    // "Share now": a person has decided
    async shareNow({ user, config, row, share }) {
      const done = await sharing.attempt({ client: clientFor(config.connection), config, row, share, by: user });
      if (done) await mail.finishIfDue(row, withAddresses(clientFor(config.connection)));
      return done;
    },

    // The finished e-mail again, by hand, with today's rules. `share`: the row
    // as it is. An address cryoSPARC holds is read now for each person given
    // access who has no MFF account. Resolves { problem } or { mark }
    async resendFinished({ config, row, share }) {
      const client = clientFor(config.connection);
      await client.signIn();
      return mail.resend(row, await withAddresses(client)(share));
    },

    isActive: id => active.has(id),
    settle,
    waitLeft,
    unfinished: row => UNFINISHED.includes(row.status),

    follow,
    verify,
    refresh,
    closeLost,
    // what the history last saw in cryoSPARC of one that ended early
    looked: id => looked.get(id) || null,
    // while somebody looks: not more often than every half minute, and without
    // making them wait
    watch(config) {
      verify(config);
      if (now() - followedAt < WATCHED_EVERY_MS) return;
      follow(config, { watched: true }).catch(err => log.error(`[cryoem] export follow: ${err.message}`));
    },
    followProblem: () => followProblem,
    // while nobody looks: every minute the exports whose project waits to be
    // shared, and every five minutes those whose jobs are queued or running too
    startTimer(config) {
      let waited = 0;
      const timer = setInterval(() => {
        waited += shareEveryMs;
        const all = waited >= timerMs;
        if (all) {
          waited = 0;
          tellTab(tabTick, 'five minutes');
        }
        follow(config(), { watched: false, sharesOnly: !all }).catch(err => {
          if (err.errno !== NO_SUCH_TABLE) log.error(`[cryoem] export follow: ${err.message}`);
        });
      }, shareEveryMs);
      if (timer.unref) timer.unref();
      return timer;
    },

    // for the tests: resolves when the export has stopped being made and what it
    // had to e-mail by then is recorded
    finished: id => (active.get(id) || Promise.resolve()).then(() => mail.idle())
  };
}

module.exports = { createExportRuns, stepLabel, whatToDo, UNKNOWN_WAIT_MS, UNFINISHED, SHARE_EVERY_MS, Stop };
