// A run's rounds of 2D Classification (cryoem_cs_ai_run_iterations): the limits,
// the GPU time they take and the numbers each one gave. The numbers are read
// from the job's result files before the job can be cleared.
const { latestFile } = require('./classImages');

const LIMITS = Object.freeze({ perStage: 8, gpuHours: 24 });
const NUMBERS_TIMEOUT_MS = 2 * 60 * 1000;
const OVER = ['completed', 'failed', 'killed'];

// seconds × GPUs of one job's last run; 0 where it never started
function gpuSecondsOf(job, now = Date.now()) {
  const from = Date.parse((job && job.startedAt) || '');
  if (!Number.isFinite(from)) return 0;
  const ended = Date.parse(job.endedAt || job.stoppedAt || '');
  const until = Number.isFinite(ended) ? ended : (OVER.includes(job.status) ? from : now);
  return Math.max(0, Math.round((until - from) / 1000)) * (job.gpus || 1);
}

// what a completed 2D Classification gave, or { problem }
async function numbersOf({ client, worker, projectUid, jobUid }) {
  try {
    const project = await client.project(projectUid);
    const job = await client.jobRecord(projectUid, jobUid);
    if (!project || !job) return { problem: 'The job could not be found.' };
    const averages = latestFile((job.outputs.class_averages || {}).metafiles, '_class_averages.cs');
    if (!averages) return { problem: 'The job has no class averages.' };
    const particles = latestFile((job.outputs.particles || {}).metafiles, '_particles.cs');
    const read = await worker({ task: 'classImages', dir: project.dir, averages, particles, images: false },
      { timeoutMs: NUMBERS_TIMEOUT_MS });
    const sizes = read.classes.map(c => c.resolutionA).filter(r => r !== null && r > 0).sort((a, b) => a - b);
    return {
      classes: read.classes.length,
      particles: read.particles,
      bestResolutionA: sizes.length ? sizes[0] : null,
      medianResolutionA: sizes.length ? sizes[Math.floor((sizes.length - 1) / 2)] : null,
      perClass: read.classes,
      ...(read.problem ? { problem: read.problem } : {})
    };
  } catch (err) {
    console.warn(`[cryoem] AI 2D numbers ${projectUid} ${jobUid}: ${err.message}`);
    return { problem: 'The numbers could not be read from the job.' };
  }
}

// close a round that has ended: its state, GPU time and numbers
async function closeIteration({ store, client, worker, iteration, projectUid, job, status, at }) {
  const numbers = status === 'completed'
    ? await numbersOf({ client, worker, projectUid, jobUid: iteration.job }) : null;
  await store.saveIteration(iteration.id, { status, endedAt: at, gpuSeconds: gpuSecondsOf(job, at), ...(numbers ? { numbers } : {}) });
}

// GPU seconds a run's rounds have used, counting those going on up to now
async function gpuSecondsUsed({ client, iterations, projectUid, now = Date.now() }) {
  const open = iterations.filter(i => !i.status);
  const jobs = open.length ? await client.jobsNamed(projectUid, open.map(i => i.job)) : [];
  return iterations.reduce((sum, i) => sum + (i.status ? i.gpuSeconds : gpuSecondsOf(jobs.find(j => j.uid === i.job), now)), 0);
}

// why no further round may be queued in this stage, or null: { code, error }
async function beyondLimit({ client, iterations, projectUid, stage }) {
  if (iterations.filter(i => i.stage === stage).length >= LIMITS.perStage) {
    return { code: 'limit_iterations', error: `Stage ${stage} has had its ${LIMITS.perStage} iterations, the most a run may make.` };
  }
  const used = await gpuSecondsUsed({ client, iterations, projectUid });
  if (used >= LIMITS.gpuHours * 3600) {
    return { code: 'limit_gpu_time', error: `This run has used its ${LIMITS.gpuHours} hours of GPU time.` };
  }
  return null;
}

module.exports = { LIMITS, gpuSecondsOf, numbersOf, closeIteration, gpuSecondsUsed, beyondLimit };
