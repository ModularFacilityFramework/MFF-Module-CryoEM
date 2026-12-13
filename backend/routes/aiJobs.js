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
//   GET  /external/cryosparc/projects/:uid/jobs/:juid/classes        read only: 2D classes with their images
//   GET  /external/cryosparc/projects/:uid/jobs/:juid/exposure-failures[?movies=1]
//                                                                    read only: why exposures failed
//
// Runs: a chain the AI carries on by itself (../export/aiRunStore.js; it is told
// when a step ends, ../export/aiWake.js)
//   GET  /external/cryosparc/runs  and  /runs/:runId
//   POST /external/cryosparc/runs/:runId/jobs   one 2D Classification, Select 2D or particle subset, no click
//   POST /external/cryosparc/runs/:runId/steps/:n/iterate   clear a 2D of the run, change settings, queue it again
//   POST /external/cryosparc/runs/:runId/stop  and  /done
//
// What can be asked for is ../export/jobTypes.js and nothing else. A start needs
// the person's own go-ahead: the message in which they asked for it (or, as
// before, their "Yes, queue it" click), which this module asks the AI module
// about itself. A start with carryOn also opens a run: in it, and only in its
// workspace, 2D Classification, Select 2D and particle subsets are queued without
// asking until the person stops it, and a 2D Classification the run made may be
// cleared and queued again with other settings, within the limits
// (../export/aiIterations.js), as long as nothing uses it. Nothing is ever
// killed, deleted, moved, cloned or shared, no other job is cleared, and a call
// that writes is never sent twice.
const { randomBytes } = require('crypto');
const { readConfig } = require('../cryosparc/config');
const { CryosparcError } = require('../cryosparc/client');
const { ownerProblem, cryosparcUserOf } = require('../export/lookup');
const { readGpuLimit } = require('../export/gpuLimit');
const { differences, dayOf } = require('../export/plan');
const { scrub } = require('../export/scrub');
const { compareDates } = require('../utils/sortDates');
const {
  ACTIVE, MAX_AI_JOBS, offeredTypes, readRequest, readIteration, settingsOf, connectionsOf, paramsOf
} = require('../export/jobTypes');
const { detailOf, endRun, runOf } = require('../export/aiRunStore');
const { closeIteration, beyondLimit } = require('../export/aiIterations');
const { latestFile } = require('../export/classImages');
const { HOME } = require('../folders/folders');
const { runWorker, WorkerError } = require('../cryosparc/runWorker');

const PLAN_KEEP_MS = 15 * 60 * 1000;
const MAX_PLANS = 200;
const MAX_PLANS_EACH = 10;
const CLICK_WORDS = 'Yes, queue it';
// what a start comes with: a click's words, or the start of the person's message
const WORDS_MAX = 300;
const wordsOf = body => (typeof body.confirmation === 'string' ? body.confirmation.trim() : '');
// as they are kept and logged: on one line
const oneLine = words => words.replace(/[\s\p{Cc}]+/gu, ' ').trim();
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
// what a run may queue by itself, and how many jobs one run may hold
const RUN_TYPES = ['class2d', 'select2d', 'subset'];
const MAX_RUN_STEPS = 20;
const IMAGES_TIMEOUT_MS = 2 * 60 * 1000;
const FAILURES_TIMEOUT_MS = 2 * 60 * 1000;
const MOVIES_TIMEOUT_MS = 8 * 60 * 1000;
// the jobs whose failed exposures can be looked into
const CTF_JOBS = ['patch_ctf_estimation_multi', 'ctf_estimation', 'ctf_estimation_gctf'];
const MOTION_JOBS = [
  'patch_motion_correction_multi', 'rigid_motion_correction_multi', 'rigid_motion_correction',
  'motion_correction_motioncor2', 'motion_correction_motioncor3'
];
// how far back from a CTF job its motion correction is looked for
const MOTION_HOPS = 5;
// ISO times from cryoSPARC, newest first; a job without a time last
const newest = (a, b) => compareDates(a.createdAt, b.createdAt, 'desc') || Number(b.uid.slice(1)) - Number(a.uid.slice(1));

// an answer that stops the request
const no = (status, error, extra = {}) => ({ stop: { status, body: { error, problems: [error], ...extra } } });
const send = (res, { status, body }) => res.status(status).json(body);

function addAiJobRoutes(router, { coreApi, guard, handle, express, lookUp, clientFor, jobStore, runStore, worker = runWorker }) {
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
    title: ready.title,
    ...(request.why ? { why: request.why } : {})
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

  // The record of the person's go-ahead, asked of the AI module, which tells it
  // once: kind "instruction" is the message in which they asked for the job, sent
  // before the plan was made; any other is their click on the plan, which carries
  // clickWords where the start has set ones. { at } or { why }
  async function clickProblem(userId, planId, planAt, words, token, clickWords = '') {
    if (typeof coreApi.callModuleAsUser !== 'function') return { why: 'This MFF-core cannot check that you asked for this.' };
    let answer;
    try {
      answer = await coreApi.callModuleAsUser(userId, 'ai', 'GET', `/external/clicks/${token}`, { timeoutMs: CLICK_TIMEOUT_MS });
    } catch (err) {
      console.error(`[cryoem] AI job click not checked: ${err.stack || err.message}`);
      return { why: 'The AI module could not be asked whether you asked for this.' };
    }
    const click = answer && answer.ok && answer.data && typeof answer.data === 'object' ? answer.data : null;
    if (!click) {
      console.warn(`[cryoem] AI job click not found: ${(answer && (answer.reason || answer.status || answer.error)) || 'no answer'}`);
      return { why: 'The AI module does not confirm that you asked for this.' };
    }
    const at = typeof click.clickedAt === 'number' ? click.clickedAt : Date.parse(click.clickedAt);
    const answers = click.kind === 'instruction' ||
      ((!clickWords || words === clickWords) && at >= planAt - CLICK_SLACK_MS);
    const matches = Number(click.userId) === Number(userId) && click.planId === planId &&
      String(click.confirmation || '').trim() === words && answers &&
      at <= Date.now() + CLICK_SLACK_MS && Date.now() - at <= PLAN_KEEP_MS;
    return matches ? { at } : { why: 'What the AI module holds is not your go-ahead for this plan.' };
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

  // what is kept of what was sent
  const requestOf = (request, ready) => ({
    inputs: ready.connections, params: ready.params, lane: ready.lane, title: ready.title,
    ...(request.why ? { why: request.why } : {})
  });

  // the first round of a 2D Classification of a run, in its log
  async function firstRound(runId, request, ready, jobUid) {
    if (request.key !== 'class2d') return null;
    const step = (await runStore().steps(runId)).find(s => s.job === jobUid);
    return runStore().addIteration(runId, {
      stepN: step.n, job: jobUid, stage: request.stage, params: settingsOf(ready.params), reason: request.reason, at: Date.now()
    });
  }

  // a run the person's go-ahead opened, with what it started with
  async function openRun(user, run, first) {
    const at = Date.now();
    const runId = await runStore().create({ userId: user.id, userName: user.username, at, ...run });
    await runStore().addStep(runId, { at, ...first });
    console.log(`[cryoem] AI run ${runId}: opened at user ${user.id}'s request`);
    return runId;
  }

  router.post('/external/cryosparc/job-plans/:planId/start', guard, express.json(), asked('ai job start', async (req, res) => {
    sweep();
    const planId = String(req.params.planId);
    const plan = plans.get(planId);
    // another person's plan is not said to exist
    if (!plan || plan.userId !== req.user.id) return send(res, no(404, 'That plan is not there any more. Make it again.').stop);
    if (plan.used) return send(res, no(409, 'That plan was started already.').stop);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const words = wordsOf(body);
    const token = typeof body.clickToken === 'string' ? body.clickToken : '';
    // other words than the click's only where the AI module says they asked for it
    if (body.confirmed !== true || !words || words.length > WORDS_MAX || (body.instructed !== true && words !== CLICK_WORDS) ||
      !CLICK_TOKEN.test(token)) {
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
      // asked first, so that a click is not used up where no run can be kept
      if (body.carryOn === true) await runStore().ofUser(req.user.id);
      const click = await clickProblem(req.user.id, planId, plan.at, words, token, CLICK_WORDS);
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
        confirmation: oneLine(words),
        planId,
        clickedAt: click.at,
        answerId: body.answerId,
        request: requestOf(plan.request, ready)
      });
      const done = await makeAndQueue(plan, ready, rowId);
      if (done.stop) return send(res, done.stop);
      if (body.carryOn !== true) return res.status(202).json(done);
      const runId = await openRun(req.user, {
        projectUid: plan.uid, workspaceUid: plan.wuid, confirmation: oneLine(words), clickedAt: click.at
      }, { kind: plan.request.key, job: done.job.uid, keep: plan.request.values.keep, why: plan.request.why });
      await firstRound(runId, plan.request, ready, done.job.uid);
      return res.status(202).json({ ...done, runId });
    } finally {
      if (!spent) plan.used = false;
      queueing.delete(req.user.id);
    }
  }));

  // ---- runs ----

  const detail = async run => detailOf(run, await runStore().steps(run.id), await runStore().iterations(run.id));
  const noRun = res => send(res, no(404, 'That run is not one of yours.').stop);

  router.get('/external/cryosparc/runs', guard, asked('ai runs', async (req, res) => {
    const runs = await runStore().ofUser(req.user.id);
    return res.json({ runs: await Promise.all(runs.map(detail)) });
  }));

  router.get('/external/cryosparc/runs/:runId', guard, asked('ai run', async (req, res) => {
    const run = await runOf(runStore(), req.user.id, req.params.runId);
    return run ? res.json(await detail(run)) : noRun(res);
  }));

  router.post('/external/cryosparc/runs/:runId/stop', guard, asked('ai run stop', async (req, res) => {
    const run = await runOf(runStore(), req.user.id, req.params.runId);
    return run ? res.json(await detail(await endRun(runStore(), run, 'stopped', Date.now()))) : noRun(res);
  }));

  router.post('/external/cryosparc/runs/:runId/done', guard, express.json(), asked('ai run done', async (req, res) => {
    const run = await runOf(runStore(), req.user.id, req.params.runId);
    const note = typeof (req.body || {}).note === 'string' ? req.body.note.trim() : '';
    return run ? res.json(await detail(await endRun(runStore(), run, 'done', Date.now(), note))) : noRun(res);
  }));

  // why nothing more can be queued in this run, or ''
  const closedWhy = run => {
    if (run.status === 'stopped') return 'This run was stopped.';
    return run.status === 'running' ? '' : 'This run is finished.';
  };

  router.post('/external/cryosparc/runs/:runId/jobs', guard, express.json(), asked('ai run job', async (req, res) => {
    const run = await runOf(runStore(), req.user.id, req.params.runId);
    if (!run) return noRun(res);
    const closed = closedWhy(run);
    if (closed) return send(res, no(409, closed, { code: 'run_closed' }).stop);
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (!RUN_TYPES.includes(body.type)) {
      return send(res, no(409, 'A run queues only 2D Classification, Select 2D and particle subsets by itself.',
        { code: 'run_type' }).stop);
    }
    const request = readRequest(body);
    if (request.problems) return send(res, no(400, request.problems[0], { problems: request.problems }).stop);
    if (request.key === 'select2d' && !request.why) return send(res, no(400, 'Say why these classes are kept (why).').stop);
    if (!run.projectUid || !run.workspaceUid) return send(res, no(409, 'The export has not made its workspace yet.').stop);
    if (queueing.has(req.user.id)) return send(res, no(409, 'Another job of yours is being queued at this moment.').stop);
    queueing.add(req.user.id);
    try {
      if ((await runStore().steps(run.id)).length >= MAX_RUN_STEPS) {
        return send(res, no(409, `This run has queued ${MAX_RUN_STEPS} jobs, the most one run may.`, { code: 'run_full' }).stop);
      }
      const ready = await check(req.user, run.projectUid, run.workspaceUid, request);
      if (ready.stop) return send(res, ready.stop);
      if (request.key === 'class2d') {
        const beyond = await beyondLimit({
          client: ready.client, iterations: await runStore().iterations(run.id), projectUid: run.projectUid, stage: request.stage
        });
        if (beyond) return send(res, no(409, beyond.error, { code: beyond.code }).stop);
      }
      // stopped while cryoSPARC was being asked
      const stopped = closedWhy(await runStore().get(run.id));
      if (stopped) return send(res, no(409, stopped, { code: 'run_closed' }).stop);
      const rowId = await jobStore().add({
        userId: req.user.id,
        userName: req.user.username,
        at: Date.now(),
        projectUid: run.projectUid,
        workspaceUid: run.workspaceUid,
        typeKey: request.key,
        jobType: request.spec.type,
        confirmation: `AI run ${run.id}`,
        planId: '',
        clickedAt: null,
        answerId: '',
        request: requestOf(request, ready)
      });
      const done = await makeAndQueue({ uid: run.projectUid, wuid: run.workspaceUid, request }, ready, rowId);
      if (done.stop) return send(res, done.stop);
      await runStore().addStep(run.id, {
        kind: request.key, at: Date.now(), job: done.job.uid, keep: request.values.keep, why: request.why
      });
      const iteration = await firstRound(run.id, request, ready, done.job.uid);
      return res.status(202).json({ ...done, ...(iteration ? { iteration } : {}), run: await detail(run) });
    } finally {
      queueing.delete(req.user.id);
    }
  }));

  // Clear the job, set what is changed, look at it, queue it. Nothing is sent
  // twice. { job } or a stop
  async function runAgain({ run, step, client, lane, gpus, change, rowId }) {
    const uid = run.projectUid;
    const job = step.job;
    let doing = `clear ${job}`;
    const failed = async detail => {
      console.warn(`[cryoem] AI run ${run.id}: ${detail}`);
      await jobStore().save(rowId, { status: 'failed', detail, updatedAt: Date.now() });
      // the AI learns it from this answer: nothing more to tell
      await runStore().saveStep(step.id, { status: 'failed', error: detail, endedAt: Date.now(), toldAt: Date.now() });
      return no(502, detail, { code: 'not_queued', job: { uid: job, project: uid, workspace: run.workspaceUid } });
    };
    const wanted = { ...change.set, compute_num_gpus: gpus };
    try {
      await client.clearJob(uid, job);
      for (const name of change.reset) {
        doing = `put ${name} of ${job} back to its default`;
        await client.resetParam(uid, job, name);
      }
      for (const [name, value] of Object.entries(wanted)) {
        doing = `set ${name} of ${job}`;
        await client.setParam(uid, job, name, value);
      }
      doing = `read ${job}`;
      const now = await client.job(uid, job);
      if (!now) return failed(`${job} is not in cryoSPARC any more.`);
      const wrong = differences({ type: 'class_2D_new', params: wanted, unset: [] }, now);
      if (now.status !== 'building') wrong.push(`it is ${now.status}`);
      if (wrong.length) return failed(`${job} is not as it was asked for: ${wrong.join('; ')}. It is left cleared, not queued.`);
      // stopped while the job was being changed: it is not queued
      if ((await runStore().get(run.id)).status !== 'running') {
        return failed(`The run was stopped: ${job} is left cleared, not queued.`);
      }
      doing = `queue ${job}`;
      await client.enqueue(uid, job, lane);
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      return failed(`cryoSPARC did not ${doing}: ${err.message} Look at ${job} in the workspace.`);
    }
    await jobStore().save(rowId, { status: 'queued', detail: '', updatedAt: Date.now() });
    // watched again: the same step, a new round
    await runStore().saveStep(step.id, { status: '', error: '', endedAt: null, toldAt: null, tries: 0, nextAt: 0 });
    console.log(`[cryoem] AI run ${run.id}: ${job} cleared and queued again in ${uid} ${run.workspaceUid}`);
    return { job: { uid: job, type: 'class_2D_new', status: 'queued', project: uid, workspace: run.workspaceUid } };
  }

  router.post('/external/cryosparc/runs/:runId/steps/:n/iterate', guard, express.json(), asked('ai run iterate', async (req, res) => {
    const run = await runOf(runStore(), req.user.id, req.params.runId);
    if (!run) return noRun(res);
    const closed = closedWhy(run);
    if (closed) return send(res, no(409, closed, { code: 'run_closed' }).stop);
    const change = readIteration(req.body);
    if (change.problems) return send(res, no(400, change.problems[0], { problems: change.problems }).stop);
    if (queueing.has(req.user.id)) return send(res, no(409, 'Another job of yours is being queued at this moment.').stop);
    queueing.add(req.user.id);
    try {
      // only a 2D Classification this run made
      const step = (await runStore().steps(run.id)).find(s => String(s.n) === String(req.params.n));
      const row = step && step.kind === 'class2d' && step.job
        ? await jobStore().byJob(req.user.id, run.projectUid, step.job) : null;
      if (!row) return send(res, no(404, 'That step is not a 2D Classification this run made.').stop);
      if (!step.status) {
        return send(res, no(409, `The end of ${step.job} is not recorded yet. Try again in a minute.`, { code: 'not_ended' }).stop);
      }
      const found = await signedIn();
      if (found.stop) return send(res, found.stop);
      const { config, lists, client } = found;
      const notTheirs = ownerProblem(req.user, lists, config.connection.email);
      if (notTheirs) return send(res, no(403, notTheirs, { code: 'cannot_write' }).stop);
      if (!lists.projects.some(p => p.uid === run.projectUid)) return send(res, no(404, 'That project is not one MFF offers for exports.').stop);
      const jobs = await client.jobsOfProject(run.projectUid);
      const job = jobs.find(j => j.uid === step.job && !j.deleted);
      if (!job || job.type !== 'class_2D_new') return send(res, no(409, `${step.job} is not there to run again.`, { code: 'job_state' }).stop);
      if (!['completed', 'failed', 'killed', 'building'].includes(job.status)) {
        return send(res, no(409, `${step.job} is ${job.status}, so it cannot be cleared.`, { code: 'job_state' }).stop);
      }
      // what took its particles or classes would be left without them
      const users = jobs.filter(j => !j.deleted && Object.values(j.connections).flat().some(c => c.job === step.job)).map(j => j.uid);
      if (users.length) {
        return send(res, no(409, `${users.join(', ')} uses ${step.job}, so it is not cleared.`, { code: 'has_children' }).stop);
      }
      const rounds = (await runStore().iterations(run.id));
      const last = rounds.filter(i => i.stepN === step.n).pop();
      // a job stays in the stage it was made in: the good particles get a 2D of their own
      const stage = last ? last.stage : change.stage || 'A';
      if (change.stage && change.stage !== stage) {
        return send(res, no(409, `${step.job} is a stage ${stage} job. Stage ${change.stage} takes a new 2D Classification.`,
          { code: 'stage_fixed' }).stop);
      }
      const beyond = await beyondLimit({ client, iterations: rounds, projectUid: run.projectUid, stage });
      if (beyond) return send(res, no(409, beyond.error, { code: beyond.code }).stop);
      const lane = lists.lanes[0];
      if (lane === undefined) return send(res, no(409, 'cryoSPARC has no cluster lane that runs a job as whoever made it.').stop);
      const limit = await readGpuLimit(coreApi, { userId: req.user.id });
      if (limit.problem) return send(res, no(409, limit.problem).stop);
      const active = await activeJobs(req.user.id, client);
      if (active >= MAX_AI_JOBS) return send(res, full(active).stop);
      // the numbers of the round before go when the job is cleared
      if (last && !last.status) {
        await closeIteration({
          store: runStore(), client, worker, iteration: last, projectUid: run.projectUid, job, status: job.status, at: Date.now()
        });
      }
      // stopped while cryoSPARC was being asked: nothing is cleared
      const stopped = closedWhy(await runStore().get(run.id));
      if (stopped) return send(res, no(409, stopped, { code: 'run_closed' }).stop);
      const done = await runAgain({ run, step, client, lane, gpus: limit.gpus, change, rowId: row.id });
      if (done.stop) return send(res, done.stop);
      // the settings that now differ from cryoSPARC's defaults: those before, with this change
      const back = Object.keys(settingsOf(Object.fromEntries(change.reset.map(name => [name, null]))));
      const settings = Object.fromEntries(Object.entries({ ...(last ? last.params : {}), ...settingsOf(change.set) })
        .filter(([name]) => !back.includes(name)));
      const iteration = await runStore().addIteration(run.id, {
        stepN: step.n, job: step.job, stage, params: settings, reason: change.reason, at: Date.now()
      });
      const after = await detail(run);
      return res.status(202).json({ job: done.job, iteration, limits: after.limits, run: after });
    } finally {
      queueing.delete(req.user.id);
    }
  }));

  // the classes of a finished 2D Classification, each with its picture
  router.get('/external/cryosparc/projects/:uid/jobs/:juid/classes', guard, asked('ai 2D classes', async (req, res) => {
    const { uid, juid } = req.params;
    if (!PROJECT_UID.test(uid) || !JOB_UID.test(juid)) return send(res, no(400, 'That is not a cryoSPARC project and job.').stop);
    const found = await signedIn();
    if (found.stop) return send(res, found.stop);
    const { lists, client } = found;
    const project = lists.projects.find(p => p.uid === uid);
    if (!project) return send(res, no(404, 'That project is not one MFF offers for exports.').stop);
    const job = await client.jobRecord(uid, juid);
    if (!job || job.deleted) return send(res, no(404, `${uid} has no job ${juid}.`).stop);
    if (job.type !== 'class_2D_new') return send(res, no(409, `${juid} is not a 2D Classification.`).stop);
    if (job.status !== 'completed') return send(res, no(409, `${juid} is not completed: it is ${job.status}.`).stop);
    const averages = latestFile((job.outputs.class_averages || {}).metafiles, '_class_averages.cs');
    if (!averages) return send(res, no(409, `${juid} has no class averages.`).stop);
    const particles = latestFile((job.outputs.particles || {}).metafiles, '_particles.cs');
    let images;
    try {
      images = await worker({ task: 'classImages', dir: project.dir, averages, particles }, { timeoutMs: IMAGES_TIMEOUT_MS });
    } catch (err) {
      if (!(err instanceof WorkerError)) throw err;
      console.warn(`[cryoem] AI 2D classes ${uid} ${juid}: ${err.message}`);
      return send(res, no(503, `The class images of ${juid} could not be read from the project folder.`).stop);
    }
    return res.json({
      project: uid,
      uid: juid,
      workspace: job.workspaces[0] || null,
      status: job.status,
      particles: images.particles,
      classes: images.classes,
      problems: images.problem ? [images.problem] : []
    });
  }));

  // why exposures of a CTF or motion correction job failed: raw numbers, read only
  router.get('/external/cryosparc/projects/:uid/jobs/:juid/exposure-failures', guard, asked('ai exposure failures', async (req, res) => {
    const { uid, juid } = req.params;
    if (!PROJECT_UID.test(uid) || !JOB_UID.test(juid)) return send(res, no(400, 'That is not a cryoSPARC project and job.').stop);
    const movies = req.query.movies === '1';
    const found = await signedIn();
    if (found.stop) return send(res, found.stop);
    const { config, lists, client } = found;
    const project = lists.projects.find(p => p.uid === uid);
    if (!project) return send(res, no(404, 'That project is not one MFF offers for exports.').stop);
    const job = await client.jobRecord(uid, juid);
    if (!job || job.deleted) return send(res, no(404, `${uid} has no job ${juid}.`).stop);
    const isCtf = CTF_JOBS.includes(job.type);
    if (!isCtf && !MOTION_JOBS.includes(job.type)) {
      return send(res, no(409, `${juid} is not a CTF estimation or motion correction job.`).stop);
    }

    // the motion correction the CTF job's exposures came from
    let motion = isCtf ? null : job;
    let at = job;
    for (let hop = 0; isCtf && !motion && hop < MOTION_HOPS; hop += 1) {
      const from = at.inputs.find(i => i.slot === 'exposures') || at.inputs.find(i => i.slot === 'micrographs');
      if (!from) break;
      at = await client.jobRecord(uid, from.job);
      if (!at || at.deleted) break;
      if (MOTION_JOBS.includes(at.type)) motion = at;
    }

    const part = one => (one ? { uid: one.uid, outputs: one.outputs } : null);
    let answer;
    try {
      answer = await worker({
        task: 'exposureFailures', dir: project.dir, ctf: isCtf ? part(job) : null, motion: part(motion), movies,
        home: config.home || HOME
      }, { timeoutMs: movies ? MOVIES_TIMEOUT_MS : FAILURES_TIMEOUT_MS });
    } catch (err) {
      if (!(err instanceof WorkerError)) throw err;
      console.warn(`[cryoem] AI exposure failures ${uid} ${juid}: ${err.message}`);
      return send(res, no(503, err.timedOut
        ? `Reading the files of ${juid} took too long.` : `The files of ${juid} could not be read from the project folder.`).stop);
    }
    const problems = [...answer.problems];
    if (isCtf && !motion) problems.push(`No motion correction job was found before ${juid}.`);
    return res.json({
      project: uid,
      uid: juid,
      type: job.type,
      status: job.status,
      workspace: job.workspaces[0] || null,
      ctf: answer.ctf,
      motion: answer.motion ? { uid: motion.uid, type: motion.type, status: motion.status, ...answer.motion } : null,
      positions: answer.positions,
      movies: answer.movies,
      problems
    });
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
      stoppedAt: job.run.stoppedAt,
      completedCount: job.run.completedCount,
      outputItems: job.run.outputItems,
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

  return { clickProblem };
}

module.exports = { addAiJobRoutes, CLICK_WORDS, CLICK_TOKEN, WORDS_MAX, wordsOf, oneLine, RUN_TYPES, MAX_RUN_STEPS, newest };
