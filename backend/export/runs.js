// An export: makes the project or workspace, the jobs and their connections in
// cryoSPARC and queues the jobs, in that order; then follows what the jobs do. A
// new project is shared only once the last job is finished (sharing.js).
//
// cryoSPARC has no call that is safe to send twice, and a repeated project title
// silently makes a second folder. So: each number is saved as soon as it comes
// back; before anything is made, MFF looks for it by that number or by the mark
// in its description; a call that writes is never repeated; and when an answer is
// lost, the export stops as "outcome unknown" until a person asks it to go on.
// Nothing is ever deleted, cleared, killed or queued a second time.
const { CryosparcError } = require('../cryosparc/client');
const { runWorker } = require('../cryosparc/runWorker');
const { createWriter } = require('./client');
const { NO_SUCH_TABLE } = require('../cryosparc/config');
const { TESTED_VERSIONS } = require('./checks');
const { STEPS, jobPlan, differences, hasMarker, descriptionOf, jobTitle, stateOf } = require('./plan');
const { createSharing } = require('./sharing');
const { datesInText } = require('../utils/dates');

const DISC_TIMEOUT_MS = 5 * 60 * 1000;
// a call whose answer was lost may still be at work in cryoSPARC
const UNKNOWN_WAIT_MS = 5 * 60 * 1000;
// how often jobs are asked about while somebody looks, and while nobody does
const WATCHED_EVERY_MS = 30 * 1000;
const TIMER_MS = 5 * 60 * 1000;
// while a project waits to be shared, its jobs are asked about this often
const SHARE_EVERY_MS = 60 * 1000;
const UNFINISHED = ['creating', 'stopped', 'unknown'];
const TOLD = { failed: 'failed', waiting: 'is waiting for you', done: 'is done' };

const stepLabel = key => {
  const job = STEPS.find(s => s.key === key);
  if (job) return job.label;
  return { preflight: 'the checks', project: 'the project', workspace: 'the workspace', share: 'sharing' }[key] || key;
};

// an export stopped for a reason that leaves nothing in doubt
class Stop extends Error {}

function createExportRuns({
  store, clientFor = createWriter, run = runWorker, notify = null, now = Date.now, log = console,
  unknownWaitMs = UNKNOWN_WAIT_MS, discTimeoutMs = DISC_TIMEOUT_MS, curationAt, shareEveryMs = SHARE_EVERY_MS
}) {
  const sharing = createSharing({
    store, notify, now, log, unknownWaitMs, ...(curationAt ? { curationAt } : {})
  });
  const active = new Map();
  let follower = null;
  let following = null;
  let followedAt = 0;
  let followProblem = '';

  // the switch, read again before every write: switched off means stop
  async function allowed(account) {
    const now1 = await store().readSwitch();
    if (!now1.on) throw new Stop('Creating in cryoSPARC is switched off.');
    if (account !== null && now1.account !== account) {
      throw new Stop(`Creating in cryoSPARC is now switched on for "${now1.account}", not "${account}".`);
    }
    return now1;
  }

  async function preflight(ctx) {
    const { client, config, settings, progress } = ctx;
    const version = await client.version();
    if (!TESTED_VERSIONS.includes(version)) {
      throw new Stop(`cryoSPARC reports version ${version}. The export was worked out on ${TESTED_VERSIONS.join(', ')} only.`);
    }
    await client.signIn();
    const me = await client.me();
    const on = await allowed(null);
    if (!me.admin || !me.id) throw new Stop(`MFF is signed in as "${me.name}", which is not a cryoSPARC administrator.`);
    for (const wanted of [on.account, config.exportAccount]) {
      if (wanted && me.name !== wanted) {
        throw new Stop(`MFF is signed in to cryoSPARC as "${me.name}", but exports are to belong to "${wanted}".`);
      }
    }
    if (progress.ownerId && progress.ownerId !== me.id) {
      throw new Stop('This export was started with another cryoSPARC account.');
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
    // for as long as that job does not exist
    if (!(progress.jobs || []).some(j => j.key === 'import' && j.uid)) await discAgain(ctx);
  }

  async function discAgain({ row, discRequest }) {
    let answer;
    try {
      answer = await run(discRequest, { timeoutMs: discTimeoutMs });
    } catch (err) {
      throw new Stop(`The movies could not be looked at again: ${err.message}.`);
    }
    if (!answer.dataset.ok) throw new Stop(`The dataset folder cannot be used: ${answer.dataset.why}.`);
    const m = answer.match;
    if (m.capped || Object.keys(m.refused).length || m.count !== row.request.movies) {
      throw new Stop(`The movies on disc are not those that were checked: ${m.count} now, ${row.request.movies} then. ` +
        'Check again and start a new export.');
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
      project = marked[0] || await ctx.write(() => client.createProject({
        parent: row.request.parent,
        title: settings.projectTitle,
        description: ctx.describe('project')
      }));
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

  async function theWorkspace(ctx) {
    const { client, settings, progress, row } = ctx;
    const list = await client.workspaces(progress.project.uid);
    if (progress.workspace) {
      if (!list.some(w => w.uid === progress.workspace.uid)) {
        throw new Stop(`The workspace ${progress.workspace.uid} is not in cryoSPARC any more.`);
      }
      return;
    }
    const marked = list.filter(w => hasMarker(w.description, row.marker, 'workspace'));
    if (marked.length > 1) {
      throw new Stop(`More than one workspace carries this export's mark: ${marked.map(w => w.uid).join(', ')}.`);
    }
    const workspace = marked[0] || await ctx.write(() => client.createWorkspace(progress.project.uid,
      { title: settings.workspaceTitle, description: ctx.describe('workspace') }));
    progress.workspace = { uid: workspace.uid };
    await ctx.keep();
  }

  const record = (progress, key) => progress.jobs.find(j => j.key === key);

  async function makeJobs(ctx) {
    const { client, settings, progress, planned, row } = ctx;
    const P = progress.project.uid;
    const there = await client.jobsIn(P, progress.workspace.uid);
    for (const job of planned) {
      await ctx.at(job.key);
      const kept = record(progress, job.key);
      if (kept.uid) {
        if (!(await client.job(P, kept.uid))) throw new Stop(`${kept.uid} is not in cryoSPARC any more.`);
        continue;
      }
      const marked = there.filter(j => hasMarker(j.description, row.marker, job.key));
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

  const feeds = (job, planned, parent) => (job.connections[planned.input] || [])
    .some(c => c.job === parent && c.output === planned.from);

  async function connectAndVerify(ctx) {
    const { client, progress, planned } = ctx;
    const P = progress.project.uid;
    for (let i = 0; i < planned.length; i += 1) {
      const step = planned[i];
      await ctx.at(step.key);
      const uid = record(progress, step.key).uid;
      const parent = i ? record(progress, planned[i - 1].key).uid : null;
      let job = await client.job(P, uid);
      if (!job) throw new Stop(`${uid} is not in cryoSPARC any more.`);
      // one that has been queued already, by MFF or by a person, is not touched
      if (job.status !== 'building') continue;
      if (step.input && !feeds(job, step, parent)) {
        if ((job.connections[step.input] || []).length) throw new Stop(`${uid} has another input connected.`);
        await ctx.write(() => client.connect(P, uid, step.input, parent, step.from));
        job = await client.job(P, uid);
        if (!job) throw new Stop(`${uid} is not in cryoSPARC any more.`);
      }
      const wrong = differences(step, job);
      if (step.input && !feeds(job, step, parent)) wrong.push(`its input is not connected to ${parent}`);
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

  async function perform(row, config, discRequest) {
    const progress = { jobs: [], ...row.progress };
    const settings = row.request.settings;
    const planned = jobPlan(settings, row.request.files);
    for (const job of planned) {
      if (!progress.jobs.some(j => j.key === job.key)) progress.jobs.push({ key: job.key, uid: null, status: '' });
    }
    let writing = false;
    let step = 'preflight';
    const ctx = {
      row, config, settings, progress, planned, discRequest, me: null,
      client: clientFor(config.connection),
      describe: at => descriptionOf({ marker: row.marker, step: at, datasetPath: row.datasetPath, at: row.createdAt }),
      keep: () => store().save(row.id, { progress, updatedAt: now() }),
      at: async key => {
        step = key;
        await store().save(row.id, { step: key, updatedAt: now() });
      },
      write: async act => {
        await allowed(progress.account);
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
      await ctx.at('workspace');
      await theWorkspace(ctx);
      await makeJobs(ctx);
      await connectAndVerify(ctx);
      await queue(ctx);
      const jobs = await jobsAsMade(ctx);
      const total = stateOf(jobs);
      await store().save(row.id, {
        status: 'created', step: '', detail: '', progress, state: total.state, stateJob: total.job, stateAt: now(),
        updatedAt: now()
      });
      log.log(`[cryoem] export ${row.id}: made ${progress.project.uid} ${progress.workspace.uid}`);
    } catch (err) {
      // a refusal says nothing was done; anything else during a write is open
      const open = writing && err.refused !== true;
      const known = err instanceof Stop || err instanceof CryosparcError;
      if (!known) log.error(`[cryoem] export ${row.id}: ${err.stack || err.message}`);
      let detail = known ? datesInText(err.message) : 'The export failed on the server.';
      if (open) detail += ' Whether cryoSPARC did what was asked is not known. Look in cryoSPARC before going on.';
      log.log(`[cryoem] export ${row.id} ${open ? 'outcome unknown' : 'stopped'} at ${step}`);
      await store().save(row.id, {
        status: open ? 'unknown' : 'stopped', step, detail, progress, updatedAt: now()
      });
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

  function begin(row, config, discRequest) {
    const done = perform(row, config, discRequest)
      .catch(err => log.error(`[cryoem] export ${row.id}: ${err.stack || err.message}`))
      .finally(() => active.delete(row.id));
    active.set(row.id, done);
  }

  // an export that says it is being made, but is not: MFF was restarted. What its
  // last call did is not known
  const settle = row => (row.status === 'creating' && !active.has(row.id)
    ? { ...row, status: 'unknown', detail: 'MFF was restarted while making it. Look in cryoSPARC before going on.' }
    : row);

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
      found = await client.jobsNamed(progress.project.uid, known.map(j => j.uid));
    }
    for (const job of known) {
      const at = found.find(f => f.uid === job.uid);
      Object.assign(job, at ? {
        status: at.status, queueStatus: at.queueStatus, queueMessage: at.queueMessage, error: at.error, items: at.items
      } : { status: 'gone', queueStatus: '', queueMessage: '', error: '' });
    }
    return true;
  }

  async function followOne(client, row, share) {
    const progress = row.progress;
    if (!(await askJobs(client, progress))) return;
    const known = progress.jobs.filter(j => j.uid);
    const total = stateOf(known);
    const changes = { progress, state: total.state, stateJob: total.job, stateAt: now() };
    // told once for each of these
    const mark = `${total.state}:${total.job}`;
    if (TOLD[total.state] && row.notified !== mark) {
      changes.notified = mark;
      if (notify) {
        const where = `${progress.project.uid} ${progress.workspace ? progress.workspace.uid : ''}`.trim();
        const job = total.job ? ` at ${stepLabel(total.job)}` : '';
        await notify(row.createdBy, {
          title: `Export to cryoSPARC ${TOLD[total.state]}`,
          message: `Your export of ${row.datasetPath} to cryoSPARC (${where}) ${TOLD[total.state]}${job}.` +
            (total.state === 'failed' && share && share.state === 'pending'
              ? ' MFF has not shared the project. "Share now" is in the export\'s history.' : ''),
          link: '/cryoem'
        });
      }
    }
    await store().save(row.id, changes);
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
      const rows = (await store().all()).filter(r => waitsToShare(r, shares.get(r.id)) || (!sharesOnly &&
        r.status === 'created' && !['done', 'gone'].includes(r.state) &&
        (watched || ['queued', 'running', ''].includes(r.state))));
      if (!sharesOnly) followedAt = now();
      if (!rows.length) {
        if (!sharesOnly) followProblem = '';
        return;
      }
      if (!config.connection) {
        followProblem = config.connectionProblem;
        return;
      }
      const key = JSON.stringify(config.connection);
      if (!follower || follower.key !== key) follower = { key, client: clientFor(config.connection) };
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
          if (waitsToShare(row, share)) {
            await sharing.consider({ client: follower.client, config, row: settle(row), share });
          }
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
    async start({ user, config, datasetId, datasetPath, marker, request, discRequest }) {
      const at = now();
      const id = await store().create({
        marker, datasetId, datasetPath, userId: user.id, userName: user.name || user.username || '', at, request,
        progress: { jobs: [] }
      });
      // what is to be shared is written down before anything is made
      if (request.settings.mode === 'new' && request.settings.share.length) await store().createShare(id, at);
      log.log(`[cryoem] export ${id}: started by user ${user.id}, dataset ${datasetId}`);
      begin(await store().get(id), config, discRequest);
      return id;
    },

    // goes on with one that stopped, from what is there already
    async resume({ user, config, row, discRequest }) {
      await store().save(row.id, { status: 'creating', step: 'preflight', detail: '', updatedAt: now() });
      log.log(`[cryoem] export ${row.id}: gone on with by user ${user.id}`);
      begin(await store().get(row.id), config, discRequest);
    },

    // one left unfinished is not shared by MFF; "Share now" still can
    async close(row) {
      await store().save(row.id, { status: 'closed', updatedAt: now() });
      await sharing.hold(row.id, 'closed', 'The export was left unfinished, so MFF has not shared the project.');
    },

    sharing,
    // "Share now": a person has decided
    async shareNow({ user, config, row, share }) {
      return sharing.attempt({ client: clientFor(config.connection), config, row, share, by: user });
    },

    isActive: id => active.has(id),
    settle,
    waitLeft,
    unfinished: row => UNFINISHED.includes(row.status),

    follow,
    // while somebody looks: not more often than every half minute, and without
    // making them wait
    watch(config) {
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
        const all = waited >= TIMER_MS;
        if (all) waited = 0;
        follow(config(), { watched: false, sharesOnly: !all }).catch(err => {
          if (err.errno !== NO_SUCH_TABLE) log.error(`[cryoem] export follow: ${err.message}`);
        });
      }, shareEveryMs);
      if (timer.unref) timer.unref();
      return timer;
    },

    // for the tests: resolves when the export has stopped being made
    finished: id => active.get(id) || Promise.resolve()
  };
}

module.exports = { createExportRuns, stepLabel, UNKNOWN_WAIT_MS, UNFINISHED, SHARE_EVERY_MS, Stop };
