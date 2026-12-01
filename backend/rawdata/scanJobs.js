// The raw data scans. CREMP's task does them and Nucleo runs it; this module
// only asks core to submit, look up and cancel those jobs (coreApi.nucleo,
// core 0.1.242 and later). A job that cannot be sent or looked up never stops
// anything else: it is told to the person instead. Core does not decide who may
// start or cancel a job: the routes check that before calling here.
const APP = 'cremp';
const TASK = 'rawdata_scan'; // also in module.manifest.json "nucleoTasks"

// the most keys core takes in one question
const MOST_KEYS = 500;
// the tab's list must not hang on a Nucleo that does not answer
const LOOK_TIMEOUT_MS = 5000;
const ACT_TIMEOUT_MS = 30000;

// One job per folder at a time. The time the folder was added is part of the
// key: added again, it gets a new job, not the old one, which writes nothing on
// the new row.
const keyOfFolder = folder => `cryoem:folder:${folder.id}:${folder.addedAt}`;

const TOO_OLD = 'This MFF-core cannot send jobs to Nucleo; it needs version 0.1.242 or later.';
const WHY = {
  not_configured: 'Nucleo is not set up in MFF-core',
  unreachable: 'Nucleo could not be reached',
  refused: 'Nucleo refused the request'
};

function problemOf(result) {
  const lead = WHY[result.reason] || 'The Nucleo request failed';
  const detail = String(result.error || '').trim().replace(/\.$/, '');
  return detail ? `${lead}: ${detail}.` : `${lead}.`;
}

// what the page is told of a job
function jobView(job) {
  if (!job) return null;
  const progress = job.progress || {};
  return {
    state: job.state,
    finished: !!job.finished,
    paused: job.nucleoState === 'paused',
    createdAt: job.createdAt || null,
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
    error: job.error ? String(job.error) : '',
    fraction: Number.isFinite(progress.fraction) ? progress.fraction : null,
    message: progress.message ? String(progress.message) : '',
    // last known, because Nucleo cannot be asked now
    stale: !!job.stale
  };
}

//   task, keyPrefix   another scan task and the start of its keys (the EPU tab's)
function createScanJobs(coreApi, {
  lookTimeout = LOOK_TIMEOUT_MS, actTimeout = ACT_TIMEOUT_MS, log = console, task = TASK, keyPrefix = null
} = {}) {
  const keyOf = keyPrefix ? folder => `${keyPrefix}:${folder.id}:${folder.addedAt}` : keyOfFolder;
  const available = () => !!coreApi.nucleo && typeof coreApi.nucleo.submit === 'function';

  // core's answer, or a failure in the same shape if it throws or takes too long
  async function ask(call, timeout) {
    let timer = null;
    try {
      const late = new Promise(resolve => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'unreachable', error: 'no answer in time', late: true }), timeout);
      });
      return await Promise.race([Promise.resolve(call()), late]) || { ok: false, reason: 'error' };
    } catch (err) {
      log.error(`[cryoem] rawdata Nucleo call: ${err.stack || err.message}`);
      return { ok: false, reason: 'error', error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  // { asked: true, alreadyRunning, job } or { asked: false, mayHaveStarted, problem }
  async function submit(folder, user) {
    if (!available()) return { asked: false, mayHaveStarted: false, problem: TOO_OLD };
    const result = await ask(() => coreApi.nucleo.submit({
      app: APP, task, params: { folder_id: folder.id }, key: keyOf(folder), title: folder.path, requestedBy: user
    }), actTimeout);
    if (result.ok) return { asked: true, alreadyRunning: !!result.alreadyRunning, job: jobView(result.job) };
    // an answer that was lost: core has a number for it, or never answered
    return { asked: false, mayHaveStarted: !!(result.jobId || result.late), problem: problemOf(result) };
  }

  // the latest job of each folder: { ready, problem, jobs: Map(folder id -> job or null) }.
  // ready is false only while this core cannot send jobs at all
  async function latest(folders) {
    const jobs = new Map(folders.map(f => [f.id, null]));
    if (!available()) return { ready: false, problem: TOO_OLD, jobs };
    if (typeof coreApi.nucleo.configured === 'function' && !coreApi.nucleo.configured()) {
      return { ready: true, problem: `${WHY.not_configured}.`, jobs };
    }
    let problem = '';
    for (let from = 0; from < folders.length; from += MOST_KEYS) {
      const some = folders.slice(from, from + MOST_KEYS);
      const result = await ask(() => coreApi.nucleo.latest(some.map(keyOf)), lookTimeout);
      some.forEach(f => jobs.set(f.id, jobView(result.jobs && result.jobs[keyOf(f)])));
      if (!result.ok) {
        problem = problem || problemOf(result);
        // a failure may be of some users' jobs only: the rest are still asked
        // for, unless Nucleo does not answer or core gives no jobs at all
        if (!result.jobs || result.reason === 'unreachable') break;
      }
    }
    return { ready: true, problem, jobs };
  }

  // stops the folder's job, if one is unfinished:
  // { cancelled: boolean } or { cancelled: false, problem }
  async function cancel(folder, user) {
    if (!available()) return { cancelled: false };
    if (typeof coreApi.nucleo.configured === 'function' && !coreApi.nucleo.configured()) return { cancelled: false };
    const key = keyOf(folder);
    const found = await ask(() => coreApi.nucleo.latest(key), actTimeout);
    // without a list of jobs, whether there is one is not known. With one, which
    // core also gives while Nucleo cannot be asked, null means there is none
    if (!found.jobs) return { cancelled: false, problem: problemOf(found) };
    const job = found.jobs[key];
    if (!job || job.finished) return { cancelled: false };
    const result = await ask(() => coreApi.nucleo.cancel(job.jobId, { requestedBy: user }), actTimeout);
    return result.ok ? { cancelled: !result.alreadyFinished } : { cancelled: false, problem: problemOf(result) };
  }

  return { available, submit, latest, cancel };
}

module.exports = { createScanJobs, keyOf: keyOfFolder, jobView, problemOf, APP, TASK, TOO_OLD, MOST_KEYS };
