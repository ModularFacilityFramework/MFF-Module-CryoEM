// The AI's runs, their steps and their rounds of 2D (cryoem_cs_ai_runs,
// cryoem_cs_ai_run_steps, cryoem_cs_ai_run_iterations): what survives a restart.
// Times are milliseconds since 1970.
const { LIMITS } = require('./aiIterations');

const num = v => (v === null || v === undefined ? null : Number(v));

const toRun = r => ({
  id: Number(r.id),
  userId: Number(r.user_id),
  userName: r.user_name,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  status: r.status,
  projectUid: r.project_uid || '',
  workspaceUid: r.workspace_uid || '',
  datasetId: num(r.dataset_id),
  exportId: num(r.export_id),
  endedAt: num(r.ended_at),
  note: r.note || ''
});

const jsonObject = text => {
  try {
    const value = JSON.parse(text || 'null');
    return value && typeof value === 'object' ? value : null;
  } catch (err) {
    return null;
  }
};

const toIteration = r => ({
  id: Number(r.id),
  runId: Number(r.run_id),
  stepN: Number(r.step_n),
  job: r.job_uid,
  stage: r.stage,
  n: Number(r.n),
  params: jsonObject(r.params) || {},
  reason: r.reason || '',
  createdAt: Number(r.created_at),
  endedAt: num(r.ended_at),
  status: r.status || '',
  numbers: jsonObject(r.numbers),
  gpuSeconds: Number(r.gpu_seconds) || 0
});

const jsonList = text => {
  try {
    const list = JSON.parse(text || '[]');
    return Array.isArray(list) ? list : [];
  } catch (err) {
    return [];
  }
};

const toStep = r => ({
  id: Number(r.id),
  runId: Number(r.run_id),
  n: Number(r.n),
  kind: r.kind,
  exportId: num(r.export_id),
  job: r.job_uid || '',
  createdAt: Number(r.created_at),
  status: r.status || '',
  error: r.error || '',
  endedAt: num(r.ended_at),
  keep: r.keep_classes ? String(r.keep_classes).split(',').map(Number) : [],
  why: r.why || '',
  jobs: jsonList(r.jobs),
  toldAt: num(r.told_at),
  tries: Number(r.tries) || 0,
  nextAt: Number(r.next_at) || 0
});

const RUN_FIELDS = {
  status: 'status', projectUid: 'project_uid', workspaceUid: 'workspace_uid', updatedAt: 'updated_at', endedAt: 'ended_at', note: 'note'
};
const STEP_FIELDS = {
  status: 'status', error: 'error', endedAt: 'ended_at', jobs: 'jobs', toldAt: 'told_at', tries: 'tries', nextAt: 'next_at'
};
const ITERATION_FIELDS = { status: 'status', endedAt: 'ended_at', gpuSeconds: 'gpu_seconds', numbers: 'numbers' };

function createAiRunStore(pool) {
  async function save(table, names, id, fields) {
    const keys = Object.keys(fields).filter(name => names[name]);
    if (!keys.length) return;
    await pool.query(`UPDATE ${table} SET ${keys.map(k => `${names[k]} = ?`).join(', ')} WHERE id = ?`, [...keys.map(k => {
      if (k === 'jobs' || k === 'numbers') return JSON.stringify(fields[k]);
      if (k === 'error') return String(fields[k]).slice(0, 1000);
      if (k === 'note') return String(fields[k]).slice(0, 2000);
      return fields[k];
    }), id]);
  }

  async function steps(runId) {
    return (await pool.query('SELECT * FROM cryoem_cs_ai_run_steps WHERE run_id = ? ORDER BY n', [runId])).map(toStep);
  }

  async function iterations(runId) {
    return (await pool.query('SELECT * FROM cryoem_cs_ai_run_iterations WHERE run_id = ? ORDER BY id', [runId])).map(toIteration);
  }

  return {
    steps,
    iterations,

    // a new round: its number is the next of its stage
    async addIteration(runId, { stepN, job, stage, params, reason, at }) {
      const n = (await iterations(runId)).filter(i => i.stage === stage).length + 1;
      await pool.query(
        `INSERT INTO cryoem_cs_ai_run_iterations (run_id, step_n, job_uid, stage, n, params, reason, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [runId, stepN, job, stage, n, JSON.stringify(params || {}), String(reason || '').slice(0, 2000), at]
      );
      return { stage, n };
    },

    // rounds still open in runs that are over: nothing is told about them, but
    // the log still gets their end
    async openRounds() {
      return (await pool.query(
        `SELECT i.* FROM cryoem_cs_ai_run_iterations i JOIN cryoem_cs_ai_runs r ON r.id = i.run_id
         WHERE r.status <> 'running' AND i.status = '' ORDER BY i.id`, []
      )).map(toIteration);
    },

    saveIteration: (id, fields) => save('cryoem_cs_ai_run_iterations', ITERATION_FIELDS, id, fields),

    // the telling of one ending is noted only if the step has not been queued again since
    async saveTold(id, endedAt, { toldAt = null, tries = null, nextAt = null }) {
      await pool.query(
        `UPDATE cryoem_cs_ai_run_steps SET told_at = ?, tries = COALESCE(?, tries), next_at = COALESCE(?, next_at)
         WHERE id = ? AND ended_at = ?`,
        [toldAt, tries, nextAt, id, endedAt]
      );
    },

    async create({ userId, userName, at, datasetId = null, exportId = null, projectUid = '', workspaceUid = '', confirmation, clickedAt }) {
      const result = await pool.query(
        `INSERT INTO cryoem_cs_ai_runs (user_id, user_name, created_at, updated_at, status, project_uid, workspace_uid, dataset_id,
           export_id, confirmation, clicked_at) VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
        [userId, String(userName || '').slice(0, 200), at, at, projectUid, workspaceUid, datasetId, exportId,
          String(confirmation).slice(0, 300), clickedAt]
      );
      return Number(result.insertId);
    },

    async addStep(runId, { kind, at, exportId = null, job = '', keep = [], why = '' }) {
      const last = await steps(runId);
      const n = last.length ? last[last.length - 1].n + 1 : 1;
      await pool.query(
        `INSERT INTO cryoem_cs_ai_run_steps (run_id, n, kind, export_id, job_uid, created_at, keep_classes, why)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [runId, n, kind, exportId, job, at, keep.join(',').slice(0, 2000), String(why).slice(0, 2000)]
      );
      return n;
    },

    async get(id) {
      const rows = await pool.query('SELECT * FROM cryoem_cs_ai_runs WHERE id = ?', [id]);
      return rows.length ? toRun(rows[0]) : null;
    },

    // a person's runs, newest first
    async ofUser(userId) {
      return (await pool.query('SELECT * FROM cryoem_cs_ai_runs WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 200',
        [userId])).map(toRun);
    },

    // the steps of running runs that still go on, or that the AI is still to be told of
    async pending() {
      return (await pool.query(
        `SELECT s.* FROM cryoem_cs_ai_run_steps s JOIN cryoem_cs_ai_runs r ON r.id = s.run_id
         WHERE r.status = 'running' AND s.told_at IS NULL ORDER BY s.id`, []
      )).map(toStep);
    },

    saveRun: (id, fields) => save('cryoem_cs_ai_runs', RUN_FIELDS, id, fields),
    saveStep: (id, fields) => save('cryoem_cs_ai_run_steps', STEP_FIELDS, id, fields)
  };
}

const iso = at => (at ? new Date(at).toISOString() : null);

// a run as it is answered: to the AI module and to the person
const detailOf = (run, steps, iterations = []) => ({
  id: run.id,
  status: run.status,
  project: run.projectUid || null,
  workspace: run.workspaceUid || null,
  datasetId: run.datasetId,
  exportId: run.exportId,
  startedAt: iso(run.createdAt),
  endedAt: iso(run.endedAt),
  note: run.note,
  steps: steps.map(s => ({
    n: s.n, kind: s.kind, job: s.job || null, status: s.status || 'running', error: s.error || null,
    keep: s.keep, why: s.why, at: iso(s.createdAt), endedAt: iso(s.endedAt)
  })),
  limits: {
    maxIterationsPerStage: LIMITS.perStage,
    maxGpuHours: LIMITS.gpuHours,
    gpuHoursUsed: Math.round(iterations.reduce((sum, i) => sum + i.gpuSeconds, 0) / 36) / 100
  },
  iterations: iterations.map(i => ({
    stage: i.stage, n: i.n, step: i.stepN, job: i.job, params: i.params, reason: i.reason, status: i.status || 'running',
    numbers: i.numbers, gpuSeconds: i.gpuSeconds, at: iso(i.createdAt), endedAt: iso(i.endedAt)
  }))
});

// Stop (by the person) or done (by the AI): a run that ended stays as it ended
async function endRun(store, run, status, at, note = '') {
  if (run.status !== 'running') return run;
  await store.saveRun(run.id, { status, endedAt: at, updatedAt: at, ...(note ? { note } : {}) });
  return store.get(run.id);
}

const RUN_ID = /^[1-9]\d{0,15}$/;
// the person's own run of that number, or null
async function runOf(store, userId, given) {
  if (!RUN_ID.test(String(given))) return null;
  const run = await store.get(Number(given));
  return run && run.userId === Number(userId) ? run : null;
}

module.exports = { createAiRunStore, detailOf, endRun, runOf };
