// The EPU tab's calls to Nucleo through core (coreApi.nucleo): CREMP's import_epu
// and copy_epu, which run as the signed-in user's own Unix account. Nothing here
// throws; a failure comes back as { ok: false, problem }.
const { problemOf, TOO_OLD } = require('../rawdata/scanJobs');

const APP = 'cremp';
const IMPORT_TASK = 'import_epu';
const COPY_TASK = 'copy_epu';
const ASK_MS = 8000;
const ACT_MS = 20000;
// core's job fields that are kept once a job has finished
const KEPT = ['state', 'progress', 'error', 'startedAt', 'finishedAt', 'nucleo'];

function createEpuJobs(coreApi, { askMs = ASK_MS, actMs = ACT_MS, log = console } = {}) {
  const available = () => !!coreApi.nucleo && typeof coreApi.nucleo.submit === 'function';
  const configured = () => available() && (typeof coreApi.nucleo.configured !== 'function' || coreApi.nucleo.configured());

  async function ask(call, timeout) {
    let timer = null;
    try {
      const late = new Promise(resolve => {
        timer = setTimeout(() => resolve({ ok: false, reason: 'unreachable', error: 'no answer in time', late: true }), timeout);
      });
      return await Promise.race([Promise.resolve(call()), late]) || { ok: false, reason: 'error' };
    } catch (err) {
      log.error(`[cryoem] epu Nucleo call: ${err.stack || err.message}`);
      return { ok: false, reason: 'error', error: err.message };
    } finally {
      clearTimeout(timer);
    }
  }

  const keep = job => Object.fromEntries(KEPT.map(k => [k, job[k] === undefined ? null : job[k]]));

  return {
    available,
    configured,
    notReady: () => (available() ? (configured() ? '' : 'Nucleo is not set up in MFF-core.') : TOO_OLD),

    // { ok: true, job, alreadyRunning } or { ok: false, problem, mayHaveStarted }
    async submit({ task, params, key, title }, user) {
      if (!available()) return { ok: false, problem: TOO_OLD, mayHaveStarted: false };
      const result = await ask(() => coreApi.nucleo.submit({ app: APP, task, params, key, title, requestedBy: user }), actMs);
      if (result.ok) return { ok: true, job: result.job, alreadyRunning: !!result.alreadyRunning };
      return { ok: false, problem: problemOf(result), mayHaveStarted: !!(result.jobId || result.late), jobId: result.jobId || null };
    },

    // Map(core job number -> core's job), for the jobs asked about; `problem` says
    // why some could not be asked (the last known state is then still given)
    async statuses(ids) {
      const jobs = new Map();
      if (!ids.length || !configured()) return { jobs, problem: ids.length ? this.notReady() : '' };
      let problem = '';
      for (let from = 0; from < ids.length; from += 200) {
        const result = await ask(() => coreApi.nucleo.status(ids.slice(from, from + 200)), askMs);
        (result.jobs || []).forEach(j => j && jobs.set(j.jobId, j));
        if (!result.ok) {
          problem = problem || problemOf(result);
          if (!result.jobs || result.reason === 'unreachable') break;
        }
      }
      return { jobs, problem };
    },

    keep,

    // what a finished job reported, cut down to what the tab shows: { ok: true,
    // results } (null when it reported none), or { ok: false, final } where
    // `final` says the answer will not change by asking again. A core without
    // the call gives { ok: true, results: null }
    async results(coreJobId) {
      if (!available() || typeof coreApi.nucleo.result !== 'function') return { ok: true, results: null };
      const answer = await ask(() => coreApi.nucleo.result(coreJobId), askMs);
      if (!answer.ok) return { ok: false, final: !['unreachable', 'error'].includes(answer.reason) || /8 MiB|too large/i.test(answer.error || '') };
      const r = answer.results;
      if (!r || typeof r !== 'object') return { ok: true, results: null };
      const stats = r.copyStats && typeof r.copyStats === 'object' ? r.copyStats : {};
      const n = v => (Number.isFinite(v) && v >= 0 ? v : null);
      return {
        ok: true,
        results: {
          copied: n(r.copied_files), failed: n(r.failed_files), skipped: n(r.skipped_files), movies: n(r.movie_files),
          bytes: n(stats.bytesCopied), seconds: n(stats.durationS),
          atlases: n(r.atlasCount), collections: n(r.collectionCount), samples: n(r.sampleCount)
        }
      };
    },

    async cancel(coreJobId, user) {
      if (!configured()) return { ok: false, problem: this.notReady() };
      const result = await ask(() => coreApi.nucleo.cancel(coreJobId, { requestedBy: user }), actMs);
      return result.ok ? { ok: true, alreadyFinished: !!result.alreadyFinished } : { ok: false, problem: problemOf(result) };
    },

    // the options of a picker of an import job: [{ label, value }]
    // `project` is the import job's own project in Nucleo, where its files are
    async options(request, importJob, project, user) {
      if (!configured() || typeof coreApi.nucleo.quick !== 'function') return { ok: false, problem: this.notReady() || 'This MFF-core cannot ask Nucleo quick questions.' };
      if (coreApi.nucleo.quickProject !== true) return { ok: false, problem: 'This MFF-core cannot name the import\'s project in a quick request; it needs version 0.1.270 or later.' };
      const result = await ask(() => coreApi.nucleo.quick({ app: APP, request, args: { job: importJob }, project, requestedBy: user }), actMs);
      if (!result.ok) return { ok: false, problem: problemOf(result) };
      const list = result.result && Array.isArray(result.result.options) ? result.result.options : [];
      return { ok: true, options: list.filter(o => o && typeof o.value === 'string').map(o => ({ label: String(o.label || o.value), value: o.value })) };
    }
  };
}

module.exports = { createEpuJobs, APP, IMPORT_TASK, COPY_TASK };
