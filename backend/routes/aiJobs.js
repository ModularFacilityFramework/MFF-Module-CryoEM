// The cryoSPARC jobs the AI chat may queue for a person, and a job's results.
// Added to the AI module's routes (aiExport.js), behind the same guard: a call of
// the AI module's, for a person who has the export page.
//
//   GET  /external/cryosparc/job-types                               the allow-list
//   POST /external/cryosparc/projects/:uid/workspaces/:wuid/job-plans   checks, makes nothing
//   POST /external/cryosparc/job-plans/:planId/start                 makes and queues one job
//   GET  /external/cryosparc/projects/:uid/jobs/:juid/results        read only
//   GET  /external/cryosparc/projects/:uid/jobs/:juid/details        read only
//   GET  /external/cryosparc/my-jobs                                 read only
//
// What can be asked for is ../export/jobTypes.js and nothing else. A start needs
// the person's own "Yes, queue it" click, which this module asks the AI module
// about itself. One job is made, connected, looked at and queued: nothing is ever
// killed, cleared, deleted, moved, cloned or shared, and a call that writes is
// never sent twice.
const { randomBytes } = require('crypto');
const { readConfig } = require('../cryosparc/config');
const { CryosparcError } = require('../cryosparc/client');
const { ownerProblem, cryosparcUserOf } = require('../export/lookup');
const { readGpuLimit } = require('../export/gpuLimit');
const { differences, dayOf } = require('../export/plan');
const { scrub } = require('../export/scrub');
const { compareDates } = require('../utils/sortDates');
const { ACTIVE, MAX_AI_JOBS, offeredTypes, readRequest, connectionsOf, paramsOf } = require('../export/jobTypes');

const PLAN_KEEP_MS = 15 * 60 * 1000;
const MAX_PLANS = 200;
const MAX_PLANS_EACH = 10;
const CLICK_WORDS = 'Yes, queue it';
const CLICK_TOKEN = /^[A-Za-z0-9_-]{1,128}$/;
// the AI module keeps a click's time to the second at least
const CLICK_SLACK_MS = 2000;
const CLICK_TIMEOUT_MS = 10000;
// a row still being made after this is not being made any more
const CREATING_MS = 10 * 60 * 1000;
const OVER = ['completed', 'failed', 'killed'];
const PROJECT_UID = /^P\d{1,9}$/;
const WORKSPACE_UID = /^W\d{1,9}$/;
const JOB_UID = /^J\d{1,9}$/;
const JOB_STATES = ['building', 'queued', 'launched', 'started', 'running', 'waiting', 'completed', 'failed', 'killed'];
const MY_JOBS_DEFAULT = ['queued', 'launched', 'started', 'running', 'waiting', 'failed'];
const MY_JOBS_MAX = 100;
// ISO times from cryoSPARC, newest first; a job without a time last
const newest = (a, b) => compareDates(a.createdAt, b.createdAt, 'desc') || Number(b.uid.slice(1)) - Number(a.uid.slice(1));

// an answer that stops the request
const no = (status, error, extra = {}) => ({ stop: { status, body: { error, problems: [error], ...extra } } });
const send = (res, { status, body }) => res.status(status).json(body);

function addAiJobRoutes(router, { coreApi, guard, handle, express, lookUp, clientFor, jobStore }) {
  const plans = new Map();
  // people a job is being queued for at this moment
  const queueing = new Set();

  // cryoSPARC's own refusals and silences are said as they are
  const asked = (name, act) => handle(name, async (req, res) => {
    try {
      await act(req, res);
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      res.status(503).json({ error: err.message, problems: [err.message] });
    }
  });

  async function signedIn() {
    const config = readConfig(coreApi);
    const lists = await lookUp(config, { fresh: true });
    if (lists.problem) return no(503, lists.problem);
    const client = clientFor(config.connection);
    await client.signIn();
    return { config, lists, client };
  }

  // how many of the person's AI jobs are queued or running now, by cryoSPARC
  async function activeJobs(userId, client) {
    const rows = await jobStore().openOf(userId);
    const now = Date.now();
    const byProject = new Map();
    let active = 0;
    for (const row of rows) {
      if (row.jobUid) byProject.set(row.projectUid, [...(byProject.get(row.projectUid) || []), row]);
      // being made at this moment, its number not known yet
      else if (row.status === 'creating' && now - row.createdAt < CREATING_MS) active += 1;
    }
    for (const [project, mine] of byProject) {
      const jobs = await client.jobsNamed(project, mine.map(r => r.jobUid));
      for (const row of mine) {
        const job = jobs.find(j => j.uid === row.jobUid && !j.deleted);
        const making = row.status === 'creating' && now - row.createdAt < CREATING_MS;
        if (making || (job && ACTIVE.includes(job.status))) active += 1;
        else if (!job || OVER.includes(job.status)) await jobStore().save(row.id, { status: 'ended', updatedAt: now });
      }
    }
    return active;
  }

  const full = active => no(409, `You have ${active} jobs from the AI chat queued or running, and at most ${MAX_AI_JOBS} are ` +
    'allowed. Wait for one to finish.', { code: 'too_many_ai_jobs' });

  // Everything a job needs, from what cryoSPARC and MFF say now. Reads only.
  async function check(user, projectUid, workspaceUid, request) {
    const found = await signedIn();
    if (found.stop) return found;
    const { config, lists, client } = found;
    const notTheirs = ownerProblem(user, lists, config.connection.email);
    if (notTheirs) return no(403, notTheirs, { code: 'cannot_write' });
    const project = lists.projects.find(p => p.uid === projectUid);
    if (!project) return no(404, 'That project is not one MFF offers for exports.');
    const workspace = (await client.workspaces(projectUid)).find(w => w.uid === workspaceUid && !w.deleted);
    if (!workspace) return no(404, `${projectUid} has no workspace ${workspaceUid}.`);
    const wired = connectionsOf(request, await client.jobsIn(projectUid, workspaceUid));
    if (wired.problems) return no(409, wired.problems[0], { problems: wired.problems });
    const lane = request.spec.noLane ? null : lists.lanes[0];
    if (lane === undefined) return no(409, 'cryoSPARC has no cluster lane that runs a job as whoever made it.');
    let gpus = 0;
    if (request.spec.gpus) {
      const limit = await readGpuLimit(coreApi, { userId: user.id });
      if (limit.problem) return no(409, limit.problem);
      gpus = limit.gpus;
    }
    const active = await activeJobs(user.id, client);
    if (active >= MAX_AI_JOBS) return full(active);
    return {
      client,
      connections: wired.connections,
      lane,
      gpus,
      params: paramsOf(request, gpus),
      project: { uid: project.uid, title: project.title },
      workspace: { uid: workspace.uid, title: workspace.title },
      title: request.title || `${request.spec.label} (MFF AI)`
    };
  }

  // what the person is shown before they say yes
  const summaryOf = (request, ready) => ({
    type: request.key,
    cryosparcType: request.spec.type,
    label: request.spec.label,
    project: ready.project,
    workspace: ready.workspace,
    inputs: ready.connections.map(c => ({ key: c.key, slot: c.slot, job: c.job, output: c.output, items: c.items })),
    params: request.values,
    cryosparcParams: ready.params,
    lane: ready.lane,
    gpus: ready.gpus || null,
    title: ready.title
  });
  // what must not have changed between the plan and the yes
  const shape = summary => JSON.stringify([summary.project.uid, summary.workspace.uid, summary.cryosparcParams, summary.lane,
    summary.inputs.map(c => [c.slot, c.job, c.output, c.items])]);

  router.get('/external/cryosparc/job-types', guard, asked('ai job types', async (req, res) => {
    const out = { types: offeredTypes(), aiJobs: { limit: MAX_AI_JOBS, active: null }, confirmation: CLICK_WORDS };
    const found = await signedIn();
    if (found.stop) out.cannotQueueWhy = found.stop.body.error;
    else {
      const notTheirs = ownerProblem(req.user, found.lists, found.config.connection.email);
      if (notTheirs) out.cannotQueueWhy = notTheirs;
      out.aiJobs.active = await activeJobs(req.user.id, found.client);
    }
    return res.json(out);
  }));

  const sweep = () => {
    const now = Date.now();
    for (const [id, plan] of plans) if (now - plan.at > PLAN_KEEP_MS) plans.delete(id);
  };

  router.post('/external/cryosparc/projects/:uid/workspaces/:wuid/job-plans', guard, express.json(),
    asked('ai job plan', async (req, res) => {
      const { uid, wuid } = req.params;
      if (!PROJECT_UID.test(uid) || !WORKSPACE_UID.test(wuid)) {
        return send(res, no(400, 'That is not a cryoSPARC project and workspace.').stop);
      }
      const request = readRequest(req.body);
      if (request.problems) return send(res, no(400, request.problems[0], { problems: request.problems }).stop);
      sweep();
      const waiting = [...plans.values()].filter(p => !p.used);
      if (waiting.length >= MAX_PLANS || waiting.filter(p => p.userId === req.user.id).length >= MAX_PLANS_EACH) {
        return send(res, no(429, 'Too many plans are waiting. Start one, or wait a quarter of an hour.').stop);
      }
      const ready = await check(req.user, uid, wuid, request);
      if (ready.stop) return send(res, ready.stop);
      const planId = randomBytes(16).toString('hex');
      const summary = summaryOf(request, ready);
      plans.set(planId, { userId: req.user.id, at: Date.now(), used: false, uid, wuid, request, shape: shape(summary) });
      return res.json({ planId, expiresInSeconds: PLAN_KEEP_MS / 1000, summary, problems: [] });
    }));

  // The person's click, asked of the AI module, which tells it once. '' or why not
  async function clickProblem(userId, planId, plan, token) {
    if (typeof coreApi.callModuleAsUser !== 'function') return { why: 'This MFF-core cannot check your click.' };
    let answer;
    try {
      answer = await coreApi.callModuleAsUser(userId, 'ai', 'GET', `/external/clicks/${token}`, { timeoutMs: CLICK_TIMEOUT_MS });
    } catch (err) {
      console.error(`[cryoem] AI job click not checked: ${err.stack || err.message}`);
      return { why: 'Your click could not be checked with the AI module.' };
    }
    const click = answer && answer.ok && answer.data && typeof answer.data === 'object' ? answer.data : null;
    if (!click) {
      console.warn(`[cryoem] AI job click not found: ${(answer && (answer.reason || answer.status || answer.error)) || 'no answer'}`);
      return { why: `The AI module does not confirm that you answered "${CLICK_WORDS}".` };
    }
    const at = typeof click.clickedAt === 'number' ? click.clickedAt : Date.parse(click.clickedAt);
    const matches = Number(click.userId) === Number(userId) && click.planId === planId && click.confirmation === CLICK_WORDS &&
      at >= plan.at - CLICK_SLACK_MS && at <= Date.now() + CLICK_SLACK_MS && Date.now() - at <= PLAN_KEEP_MS;
    return matches ? { at } : { why: 'The click the AI module holds is not your answer to this plan.' };
  }

  // Make the one job, connect it, look at it, queue it. Nothing is sent twice and
  // nothing is taken back: a job that cannot be queued is left, not queued.
  async function makeAndQueue(plan, ready, rowId) {
    const { client, lane, params, connections } = ready;
    const { uid, wuid, request } = plan;
    const store = jobStore();
    let job = '';
    let doing = 'make the job';
    const failed = async (status, detail) => {
      await store.save(rowId, { status, detail, updatedAt: Date.now() });
      console.warn(`[cryoem] AI job ${rowId} (${uid} ${job || 'no job'}): ${detail}`);
      return no(502, detail, { code: status === 'unknown' ? 'unknown' : 'not_queued', ...(job ? { job: { uid: job, project: uid, workspace: wuid } } : {}) });
    };
    const left = () => (job ? ` ${job} is left in the workspace, not queued.` : '');
    try {
      const made = await client.createJob(uid, wuid, {
        type: request.spec.type,
        title: ready.title,
        description: `Queued from the MFF AI chat on ${dayOf(Date.now())}.\nmff-ai:${rowId}`,
        params
      });
      job = made.uid;
      await store.save(rowId, { jobUid: job, updatedAt: Date.now() });
      for (const c of connections) {
        doing = `connect ${c.job} to ${job}`;
        await client.connect(uid, job, c.slot, c.job, c.output);
      }
      doing = `read ${job}`;
      const now = await client.job(uid, job);
      if (!now) return failed('failed', `${job} is not in cryoSPARC any more.`);
      const wrong = differences({ type: request.spec.type, params, unset: [] }, now);
      for (const c of connections) {
        const there = (now.connections[c.slot] || []).map(x => `${x.job} ${x.output}`);
        if (there.length !== 1 || there[0] !== `${c.job} ${c.output}`) wrong.push(`its ${c.slot} is not connected to ${c.job}`);
      }
      if (now.status !== 'building') wrong.push(`it is ${now.status} already`);
      if (wrong.length) return failed('failed', `${job} is not as it was asked for: ${wrong.join('; ')}.${left()}`);
      doing = `queue ${job}`;
      await client.enqueue(uid, job, lane);
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      // reading changes nothing; a write that was not clearly refused may have been done
      if (doing.startsWith('read') || err.refused) return failed('failed', `cryoSPARC did not ${doing}: ${err.message}${left()}`);
      return failed('unknown', `It is not known whether cryoSPARC did this: ${doing} (${err.message}) Look in the workspace before ` +
        'asking again.');
    }
    await store.save(rowId, { status: 'queued', updatedAt: Date.now() });
    let status = 'queued';
    try {
      const after = await client.job(uid, job);
      if (after) status = after.status;
    } catch (err) {
      console.warn(`[cryoem] AI job ${rowId}: queued, but not read again: ${err.message}`);
    }
    console.log(`[cryoem] AI job ${rowId}: ${request.spec.type} ${job} queued in ${uid} ${wuid}`);
    return { job: { uid: job, type: request.spec.type, status, project: uid, workspace: wuid } };
  }

  router.post('/external/cryosparc/job-plans/:planId/start', guard, express.json(), asked('ai job start', async (req, res) => {
    sweep();
    const planId = String(req.params.planId);
    const plan = plans.get(planId);
    // another person's plan is not said to exist
    if (!plan || plan.userId !== req.user.id) return send(res, no(404, 'That plan is not there any more. Make it again.').stop);
    if (plan.used) return send(res, no(409, 'That plan was started already.').stop);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const words = typeof body.confirmation === 'string' ? body.confirmation.trim() : '';
    const token = typeof body.clickToken === 'string' ? body.clickToken : '';
    if (body.confirmed !== true || words !== CLICK_WORDS || !CLICK_TOKEN.test(token)) {
      return send(res, no(409, 'The person has not confirmed this plan.', { code: 'not_confirmed' }).stop);
    }
    if (queueing.has(req.user.id)) return send(res, no(409, 'Another job of yours is being queued at this moment.').stop);
    // one start only: set at once, and put back only where nothing was used up
    plan.used = true;
    queueing.add(req.user.id);
    let spent = false;
    try {
      const ready = await check(req.user, plan.uid, plan.wuid, plan.request);
      if (ready.stop) return send(res, ready.stop);
      if (shape(summaryOf(plan.request, ready)) !== plan.shape) {
        return send(res, no(409, 'Something changed since the plan was made. Make it again.', { code: 'plan_changed' }).stop);
      }
      const click = await clickProblem(req.user.id, planId, plan, token);
      if (click.why) return send(res, no(409, click.why, { code: 'not_confirmed' }).stop);
      spent = true;
      const rowId = await jobStore().add({
        userId: req.user.id,
        userName: req.user.username,
        at: Date.now(),
        projectUid: plan.uid,
        workspaceUid: plan.wuid,
        typeKey: plan.request.key,
        jobType: plan.request.spec.type,
        confirmation: words,
        planId,
        clickedAt: click.at,
        answerId: body.answerId,
        request: { inputs: ready.connections, params: ready.params, lane: ready.lane, title: ready.title }
      });
      const done = await makeAndQueue(plan, ready, rowId);
      if (done.stop) return send(res, done.stop);
      return res.status(202).json(done);
    } finally {
      if (!spent) plan.used = false;
      queueing.delete(req.user.id);
    }
  }));

  router.get('/external/cryosparc/projects/:uid/jobs/:juid/results', guard, asked('ai job results', async (req, res) => {
    const { uid, juid } = req.params;
    if (!PROJECT_UID.test(uid) || !JOB_UID.test(juid)) return send(res, no(400, 'That is not a cryoSPARC project and job.').stop);
    const found = await signedIn();
    if (found.stop) return send(res, found.stop);
    const { config, lists, client } = found;
    if (!lists.projects.some(p => p.uid === uid)) return send(res, no(404, 'That project is not one MFF offers for exports.').stop);
    const job = await client.jobResults(uid, juid);
    if (!job || job.deleted) return send(res, no(404, `${uid} has no job ${juid}.`).stop);
    const { results } = job;
    let localResolution = null;
    if (job.type === 'local_resolution' && job.status === 'completed') {
      try {
        localResolution = await client.localResolution(uid, juid);
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
        console.warn(`[cryoem] AI results ${uid} ${juid}: the job's log was not read: ${err.message}`);
      }
    }
    const answer = scrub({
      project: uid,
      workspace: results.workspace || null,
      uid: job.uid,
      type: job.type,
      title: job.title,
      status: job.status,
      createdAt: job.createdAt || null,
      endedAt: job.endedAt || null,
      error: job.error || null,
      inputs: Object.entries(job.connections).flatMap(([slot, list]) => list.map(c => ({ slot, job: c.job, output: c.output }))),
      counts: results.counts,
      resolutionA: results.resolutionA,
      fsc: results.fsc,
      bFactor: results.bFactor,
      classCount: results.classCount,
      classes2d: results.classes2d,
      // exposure statistics, refinement diagnostics or 2D classification, by the kind of job; null for another kind
      stats: job.stats || null,
      localResolution
    });
    // cryoSPARC has no page of one job: the workspace that holds it
    return res.json({
      ...answer,
      link: config.webUrl && results.workspace ? `${config.webUrl}/browse/${uid}-${results.workspace}-J*` : null
    });
  }));

  // a job's parameters (changed ones marked), error, last log lines and queue times; read only
  router.get('/external/cryosparc/projects/:uid/jobs/:juid/details', guard, asked('ai job details', async (req, res) => {
    const { uid, juid } = req.params;
    if (!PROJECT_UID.test(uid) || !JOB_UID.test(juid)) return send(res, no(400, 'That is not a cryoSPARC project and job.').stop);
    const found = await signedIn();
    if (found.stop) return send(res, found.stop);
    const { lists, client } = found;
    if (!lists.projects.some(p => p.uid === uid)) return send(res, no(404, 'That project is not one MFF offers for exports.').stop);
    const job = await client.jobDetails(uid, juid);
    if (!job || job.deleted) return send(res, no(404, `${uid} has no job ${juid}.`).stop);
    return res.json(scrub({
      project: uid,
      uid: job.uid,
      // the workspace the job is in (the first one), and all of them if cryoSPARC lists more
      workspace: job.workspaces[0] || null,
      ...(job.workspaces.length > 1 ? { workspaces: job.workspaces } : {}),
      type: job.type,
      title: job.title,
      description: job.description || null,
      status: job.status,
      error: job.error,
      params: job.params,
      inputs: Object.entries(job.connections).flatMap(([slot, list]) => list.map(c => ({ slot, job: c.job, output: c.output }))),
      events: job.events,
      createdAt: job.createdAt || null,
      queuedAt: job.queuedAt || null,
      startedAt: job.startedAt || null,
      endedAt: job.endedAt || null,
      lane: job.lane || null,
      gpus: job.gpus,
      problems: job.problems
    }));
  }));

  // The asking person's jobs, newest first, in the projects MFF offers: those the AI
  // chat made for them, and those cryoSPARC says they made themself. Read only.
  // The account MFF signs in with made jobs for everybody, so for a person who is
  // that account only the AI chat's jobs are theirs.
  router.get('/external/cryosparc/my-jobs', guard, asked('ai my jobs', async (req, res) => {
    const wanted = req.query.status === undefined ? MY_JOBS_DEFAULT
      : String(req.query.status).split(',').map(v => v.trim()).filter(Boolean);
    if (!wanted.length || wanted.length > JOB_STATES.length || wanted.some(v => !JOB_STATES.includes(v))) {
      return send(res, no(400, `status is a list of: ${JOB_STATES.join(', ')}.`).stop);
    }
    const howMany = req.query.limit === undefined ? 20 : Number(req.query.limit);
    if (!Number.isInteger(howMany) || howMany < 1 || howMany > MY_JOBS_MAX) {
      return send(res, no(400, `limit is a whole number from 1 to ${MY_JOBS_MAX}.`).stop);
    }
    const found = await signedIn();
    if (found.stop) return send(res, found.stop);
    const { config, lists, client } = found;
    const me = cryosparcUserOf(req.user, lists, (config.connection || {}).email);
    const problems = [];
    if (me.signedIn) problems.push('You are the account MFF signs in to cryoSPARC with, which made jobs for everybody, so only the jobs the AI chat made for you are listed.');
    else if (!me.id) problems.push('MFF found no cryoSPARC user for you, so only the jobs the AI chat made for you are listed.');
    const byChat = new Set((await jobStore().madeBy(req.user.id)).map(r => `${r.projectUid} ${r.jobUid}`));
    const mine = [];
    let noCreator = 0;
    for (const project of lists.projects) {
      let jobs;
      try {
        jobs = await client.jobsOfProject(project.uid);
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
        problems.push(`The jobs of ${project.uid} could not be read: ${err.message}`);
        continue;
      }
      for (const job of jobs) {
        if (job.deleted || !wanted.includes(job.status)) continue;
        const chat = byChat.has(`${project.uid} ${job.uid}`);
        const own = !me.signedIn && me.id && job.createdById === me.id;
        if (!job.createdById) noCreator += 1;
        if (chat || own) mine.push({ project, job, madeBy: chat ? 'ai_chat' : 'cryosparc_user' });
      }
    }
    if (!me.signedIn && me.id && noCreator) {
      problems.push(`${noCreator} jobs do not say who made them, so any of yours among them are not listed unless the AI chat made them.`);
    }
    mine.sort((a, b) => newest(a.job, b.job));
    return res.json(scrub({
      jobs: mine.slice(0, howMany).map(({ project, job, madeBy }) => ({
        project: project.uid,
        workspace: job.workspaces[0] || null,
        uid: job.uid,
        type: job.type,
        title: job.title,
        status: job.status,
        queueMessage: job.queueMessage || null,
        madeBy,
        createdAt: job.createdAt || null,
        queuedAt: job.queuedAt || null,
        startedAt: job.startedAt || null,
        endedAt: job.endedAt || null,
        error: (job.error || '').split('\n')[0] || null,
        lane: job.lane || null
      })),
      total: mine.length,
      problems
    }));
  }));
}

module.exports = { addAiJobRoutes, CLICK_WORDS, newest };
