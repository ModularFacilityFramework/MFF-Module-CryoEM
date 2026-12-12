// Tells the AI module when something a run of its queued has ended, so that it
// can carry on with nobody pressing anything. What is still to be told is in the
// database, so it survives a restart. Reads cryoSPARC only.
const { readConfig } = require('../cryosparc/config');
const { CryosparcError } = require('../cryosparc/client');
const { scrub } = require('./scrub');

const MODULE = 'ai';
const ROUTE = '/external/cryoem/run-events';
const EVERY_MS = 30 * 1000;
const TIMEOUT_MS = 15000;
// growing waits between tries, then no more (the AI also looks for itself)
const WAITS_MS = [30, 60, 2 * 60, 5 * 60, 10 * 60, 30 * 60, 60 * 60, 2 * 60 * 60, 4 * 60 * 60, 8 * 60 * 60].map(s => s * 1000);
// a job in one of these has stopped; 'waiting' is cryoSPARC stopping for a person
const JOB_ENDS = ['completed', 'failed', 'killed', 'waiting'];
const NO_SUCH_TABLE = 1146;

// how an export's chain ended, from the state the export screen shows; null while it goes on
function exportEnd(row, stateKey) {
  const progress = row.progress || {};
  if (progress.lost || progress.projectGone || stateKey === 'gone') {
    return { status: 'killed', error: 'It is not in cryoSPARC any more.' };
  }
  if (stateKey === 'done') return { status: 'completed', error: '' };
  if (stateKey === 'waiting') return { status: 'waiting', error: 'A job is waiting for a person in cryoSPARC.' };
  if (stateKey === 'built') return { status: 'failed', error: 'The jobs were made but not queued.' };
  if (stateKey === 'partial') return { status: 'failed', error: 'Some of its jobs were deleted in cryoSPARC.' };
  if (['failed', 'stopped', 'unknown', 'closed', 'not_made'].includes(stateKey)) {
    return { status: 'failed', error: row.detail || 'The export failed.' };
  }
  return null;
}

function createAiWaker({ coreApi, runStore, exportStore, exportRuns, stateWords, clientFor, now = () => Date.now(), log = console }) {
  let busy = false;

  // what an export step says now: its run learns the project and workspace as they are made
  async function lookAtExport(step, run, config, store) {
    const first = await exportStore().get(step.exportId);
    if (!first) return { status: 'failed', error: 'That export is not listed any more.' };
    if (config.connection) await exportRuns.refresh(config, first.datasetId);
    const row = exportRuns.settle(await exportStore().get(step.exportId));
    const progress = row.progress || {};
    const projectUid = (progress.project || {}).uid || '';
    const workspaceUid = (progress.workspace || {}).uid || '';
    if (projectUid !== run.projectUid || workspaceUid !== run.workspaceUid) {
      await store.saveRun(run.id, { projectUid, workspaceUid, updatedAt: now() });
      Object.assign(run, { projectUid, workspaceUid });
    }
    const end = exportEnd(row, stateWords(row).key);
    if (!end) return null;
    return { ...end, jobs: (progress.jobs || []).map(j => ({ key: j.key, uid: j.uid || '', status: j.status || '' })) };
  }

  async function lookAtJob(step, run, client) {
    const found = (await client.jobsNamed(run.projectUid, [step.job])).find(j => j.uid === step.job);
    if (!found || found.deleted) return { status: 'killed', error: 'The job is not in cryoSPARC any more.' };
    if (!JOB_ENDS.includes(found.status)) return null;
    const waiting = found.status === 'waiting' ? 'The job is waiting for a person in cryoSPARC.' : '';
    return { status: found.status, error: found.error || waiting };
  }

  // one telling; the step keeps count
  async function tell(step, run) {
    const body = scrub({
      runId: run.id,
      project: run.projectUid || null,
      workspace: run.workspaceUid || null,
      datasetId: run.datasetId,
      exportId: run.exportId,
      step: {
        n: step.n, kind: step.kind, job: step.job || null, status: step.status, error: step.error || null,
        ...(step.kind === 'export' ? { jobs: step.jobs } : {})
      }
    });
    let answer;
    try {
      answer = await coreApi.callModuleAsUser(run.userId, MODULE, 'POST', ROUTE, { body, timeoutMs: TIMEOUT_MS });
    } catch (err) {
      answer = { ok: false, error: err.message };
    }
    if (answer && answer.ok) return { toldAt: now() };
    const tries = step.tries + 1;
    // 404: the AI module does not know the run. Then, or after the last wait, no more
    if ((answer && answer.status === 404) || tries > WAITS_MS.length) {
      log.warn(`[cryoem] AI run ${run.id} step ${step.n}: the AI module was not told, and is not asked again (${(answer && (answer.status || answer.reason || answer.error)) || 'no answer'})`);
      return { toldAt: now(), tries };
    }
    return { tries, nextAt: now() + WAITS_MS[tries - 1] };
  }

  async function tick() {
    if (busy || (typeof coreApi.isShuttingDown === 'function' && coreApi.isShuttingDown())) return;
    if (typeof coreApi.callModuleAsUser !== 'function') return;
    busy = true;
    try {
      const store = runStore();
      const pending = await store.pending();
      if (!pending.length) return;
      const config = readConfig(coreApi);
      let client = null;
      for (const step of pending) {
        try {
          const run = await store.get(step.runId);
          if (!run || run.status !== 'running') continue;
          if (!step.status) {
            let end = null;
            if (step.kind === 'export') end = await lookAtExport(step, run, config, store);
            else if (config.connection) {
              if (!client) {
                const fresh = clientFor(config.connection);
                await fresh.signIn();
                client = fresh;
              }
              end = await lookAtJob(step, run, client);
            }
            if (!end) continue;
            const ended = { status: end.status, error: String(end.error || '').slice(0, 1000), endedAt: now(), ...(end.jobs ? { jobs: end.jobs } : {}) };
            await store.saveStep(step.id, ended);
            Object.assign(step, ended);
          }
          if (step.nextAt > now()) continue;
          await store.saveStep(step.id, await tell(step, run));
        } catch (err) {
          // cryoSPARC not answering is tried again; so is anything else
          if (!(err instanceof CryosparcError)) log.error(`[cryoem] AI run step ${step.id}: ${err.stack || err.message}`);
        }
      }
    } catch (err) {
      if (err.errno !== NO_SUCH_TABLE) log.error(`[cryoem] AI wake: ${err.stack || err.message}`);
    } finally {
      busy = false;
    }
  }

  function start(every = EVERY_MS) {
    const timer = setInterval(() => { tick(); }, every);
    timer.unref();
    if (typeof coreApi.onShutdown === 'function') coreApi.onShutdown(async () => clearInterval(timer));
    return () => clearInterval(timer);
  }

  return { tick, start };
}

module.exports = { createAiWaker, exportEnd, ROUTE, WAITS_MS };
