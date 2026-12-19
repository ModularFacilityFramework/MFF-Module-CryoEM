// The Methods part of an experiment: the data collection table (built from the
// datasets, no AI), the Materials and methods text, and the draft of that text
// written by the AI module. The AI module writes only on request, as the person
// who asked, and reads what it writes from through the two read-only routes at
// the end, so that person's own rights decide what it is told.
//
// A text is of the whole experiment (line 0) or of one sample. It is read by
// people who may see every project it is about. A draft from the AI never
// replaces text that is there: it waits beside it until a person chooses.
const collection = require('./collection');
const { chainOf, chainView } = require('./chain');
const { CryosparcError } = require('../cryosparc/client');
const { writes } = require('../utils/access');
const { newestVisitFirst } = require('./model');

const AI = 'ai';
const CALL_MS = 20000;
const MAX_TEXT = 60000;
const PROJECT = /^P\d{1,9}$/;
const JOB = /^J\d{1,9}$/;
const SEE = ['experiments', 'experiments_manage'];

const GRID_FACTS = [
  ['grid_type', 'grid_type', 'Grid type', ''],
  ['glow_discharge', 'glow_discharge', 'Glow discharge', ''],
  ['device', 'device', 'Vitrification device', ''],
  ['blot_time_s', 'blot_time', 'Blot time', 's'],
  ['blot_force', 'blot_force', 'Blot force', ''],
  ['humidity_pct', 'humidity', 'Humidity', '%'],
  ['temperature_c', 'temperature', 'Temperature', '°C']
];

const gridFacts = line => GRID_FACTS.map(([key, from, label, unit]) => ({
  key, label, unit,
  value: line[from] || '',
  source: line[from] ? 'the experiment\'s grid preparation' : '',
  status: line[from] ? 'entered' : 'missing'
}));

const collectionFacts = (kind, values) => collection.fieldsFor(kind).map(f => {
  const v = values[f.key] || { value: '', source: '', status: 'missing' };
  return { key: f.key, label: f.label, unit: f.unit, value: v.value, source: v.source === 'typed' ? 'typed on the experiment' : v.source, status: v.status };
});

// only the AI module, calling for a person
function onlyAi(req, res, next) {
  const by = req.user && req.user.backgroundBy;
  if (req.delegatedFrom !== AI || !req.user || (by && by !== AI)) {
    return res.status(403).json({ error: 'This is for the AI chat only.', code: 'ai_only' });
  }
  if (req.user.viewAs) return res.status(403).json({ error: 'Not while viewing as someone else.' });
  return next();
}

function addMethodRoutes(router, { coreApi, data, results, view, manage, handle, oneRow, linesOf }) {
  const holds = async (user, pages) => {
    for (const page of pages) if (await coreApi.hasPage(user, page)) return true;
    return false;
  };
  const manages = user => holds(user, ['experiments_manage']);
  const noExperiment = res => res.status(404).json({ error: 'That experiment is not there any more.' });

  // the samples a text is about: the one asked for; else those taken forward or
  // with a dataset, or while there is neither, all that are not ruled out
  async function about(conn, experimentId, lines, lineId) {
    if (lineId) return lines.filter(l => l.id === lineId);
    const rows = await conn.query('SELECT line_id FROM cryoem_experiment_datasets WHERE experiment_id = ?', [experimentId]);
    const collected = new Set(rows.map(r => r.line_id));
    const made = lines.filter(l => l.decision === 'taken' || collected.has(l.id));
    return made.length ? made : lines.filter(l => l.decision !== 'not_taken');
  }

  // -> { experiment, lines, lineId, mayRead, mayWrite } or null (answered)
  async function subject(conn, req, res, given) {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) { noExperiment(res); return null; }
    const lines = await linesOf(conn, experiment.id, req.user);
    const lineId = Number(given) || 0;
    if (lineId && !lines.some(l => l.id === lineId)) {
      res.status(404).json({ error: 'That sample is not in this experiment any more.' });
      return null;
    }
    const manager = await manages(req.user);
    const concerned = await about(conn, experiment.id, lines, lineId);
    const mayRead = concerned.length ? concerned.every(l => l.can_see || !l.sample_there) : manager;
    const mayWrite = mayRead && manager && await writes(coreApi, req.user, 'experiments_manage');
    return { experiment, lines, lineId, concerned, mayRead, mayWrite, manager };
  }

  const textRow = async (conn, s) => (await conn.query(
    'SELECT * FROM cryoem_experiment_methods WHERE experiment_id = ? AND line_id = ?', [s.experiment.id, s.lineId]
  ))[0] || null;
  const ensureRow = async (conn, s) => {
    await conn.query('INSERT IGNORE INTO cryoem_experiment_methods (experiment_id, line_id) VALUES (?, ?)', [s.experiment.id, s.lineId]);
    return textRow(conn, s);
  };

  const ai = (req, method, path, opts) => coreApi.callModule(req.headers.authorization, AI, method, path, { timeoutMs: CALL_MS, ...opts });

  // asks the AI module for the draft this person asked for. -> what to tell them
  async function collect(conn, req, row) {
    if (!row || !row.ai_job || Number(row.ai_job_by) !== Number(req.user.id)) return '';
    const answer = await ai(req, 'GET', `/external/drafts/${encodeURIComponent(row.ai_job)}`);
    const done = () => conn.query('UPDATE cryoem_experiment_methods SET ai_job = NULL WHERE id = ? AND ai_job = ?', [row.id, row.ai_job]);
    if (!answer.ok) {
      if (answer.status !== 404) return 'The AI is not answering. The draft is collected when it does.';
      await done();
      return 'The AI no longer has that draft. Ask again.';
    }
    const draft = (answer.data && answer.data.draft) || {};
    if (draft.state === 'queued' || draft.state === 'running') return '';
    if (draft.state !== 'done' || !draft.text) {
      await done();
      return `The AI did not write the draft${draft.error ? `: ${draft.error}` : '.'}`;
    }
    const text = String(draft.text).slice(0, MAX_TEXT);
    // into the page where there is no text yet, else beside what is there
    await conn.query(
      `UPDATE cryoem_experiment_methods SET ai_job = NULL,
         ai_draft = IF(COALESCE(text, '') = '', NULL, ?),
         version = IF(COALESCE(text, '') = '', version + 1, version),
         edited_by_name = IF(COALESCE(text, '') = '', 'AI draft', edited_by_name),
         edited_at = IF(COALESCE(text, '') = '', ?, edited_at),
         text = IF(COALESCE(text, '') = '', ?, text)
       WHERE id = ? AND ai_job = ?`,
      [text, Date.now(), text, row.id, row.ai_job]
    );
    // it is saved here now
    await ai(req, 'DELETE', `/external/drafts/${encodeURIComponent(row.ai_job)}`);
    return '';
  }

  async function send(req, res, conn, s, extra = {}) {
    let row = await textRow(conn, s);
    const problem = await collect(conn, req, row);
    row = await textRow(conn, s);
    const datasets = await data.datasetsOf(conn, s.experiment.id, s.lines, req.user, s.manager);
    const names = new Map(s.lines.map(l => [l.id, l.name]));
    const shown = datasets.filter(d => d.values && (!s.lineId || d.line_id === s.lineId))
      .map(d => ({ id: d.id, label: d.label, sample: names.get(d.line_id) || '', kind: d.kind, values: d.values }));
    return res.json({
      line_id: s.lineId,
      may_read: s.mayRead,
      may_write: s.mayWrite,
      text: (s.mayRead && row && row.text) || '',
      version: row ? row.version : 0,
      edited_by: (s.mayRead && row && row.edited_by_name) || '',
      edited_at: s.mayRead && row && row.edited_at ? new Date(Number(row.edited_at)).toISOString() : '',
      ai_draft: (s.mayRead && row && row.ai_draft) || '',
      writing: !!(row && row.ai_job),
      writing_is_mine: !!(row && row.ai_job && Number(row.ai_job_by) === Number(req.user.id)),
      ai_available: true,
      problem,
      table: { fields: collection.FIELDS, datasets: shown },
      ...extra
    });
  }

  router.get('/experiments/:id/methods', view, handle('show the methods', async (req, res, conn) => {
    const s = await subject(conn, req, res, req.query.line);
    return s && send(req, res, conn, s);
  }));

  const refused = res => res.status(403).json({ error: 'This text is about a project you cannot see.' });
  const writer = (name, act) => handle(name, async (req, res, conn) => {
    const s = await subject(conn, req, res, (req.body || {}).line_id);
    if (!s) return null;
    if (!s.mayWrite) return refused(res);
    return act(req, res, conn, s);
  });
  const changed = res => res.status(409).json({
    error: 'Someone else saved this text after you opened it. Yours is still here: compare, then choose.', code: 'changed'
  });

  // saves `text` if `version` is still the stored one
  async function save(conn, req, s, text, also = '') {
    const row = await ensureRow(conn, s);
    const names = await coreApi.listUsers();
    const me = names.find(u => u.id === req.user.id);
    const by = me ? [me.first_name, me.last_name].filter(Boolean).join(' ') : req.user.username || '';
    const result = await conn.query(
      `UPDATE cryoem_experiment_methods SET text = ?, version = version + 1, edited_by = ?, edited_by_name = ?, edited_at = ?${also}
        WHERE id = ? AND version = ?`,
      [text, req.user.id, by, Date.now(), row.id, Number((req.body || {}).version)]
    );
    return !!result.affectedRows;
  }

  router.put('/experiments/:id/methods', manage, writer('save the text', async (req, res, conn, s) => {
    const text = String((req.body || {}).text || '').replace(/\r\n?/g, '\n');
    if (text.length > MAX_TEXT) return res.status(400).json({ error: 'The text is too long.' });
    if (!await save(conn, req, s, text)) return changed(res);
    return send(req, res, conn, s);
  }));

  // the waiting AI draft takes the place of the text, or is thrown away
  router.post('/experiments/:id/methods/take', manage, writer('use the draft', async (req, res, conn, s) => {
    const row = await textRow(conn, s);
    if (!row || !row.ai_draft) return res.status(404).json({ error: 'There is no draft waiting.' });
    if (!await save(conn, req, s, row.ai_draft, ', ai_draft = NULL')) return changed(res);
    return send(req, res, conn, s);
  }));

  router.post('/experiments/:id/methods/discard', manage, writer('discard the draft', async (req, res, conn, s) => {
    await conn.query('UPDATE cryoem_experiment_methods SET ai_draft = NULL WHERE experiment_id = ? AND line_id = ?', [s.experiment.id, s.lineId]);
    return send(req, res, conn, s);
  }));

  router.post('/experiments/:id/methods/draft', manage, writer('ask the AI', async (req, res, conn, s) => {
    const answer = await ai(req, 'POST', '/external/drafts', {
      body: { kind: 'methods', experimentId: s.experiment.id, ...(s.lineId ? { lineId: s.lineId } : {}) }
    });
    const id = answer.ok && answer.data && answer.data.draft && answer.data.draft.id;
    if (!id) {
      const away = answer.status === 0 || answer.status === 404;
      // a 401 passed on would sign the person out of MFF
      const status = answer.status >= 400 && answer.status !== 401 ? answer.status : 502;
      return res.status(away ? 503 : status).json({ error: away ? 'The AI module is not available.' : answer.error || 'The AI could not be asked.' });
    }
    const row = await ensureRow(conn, s);
    await conn.query('UPDATE cryoem_experiment_methods SET ai_job = ?, ai_job_by = ? WHERE id = ?', [String(id), req.user.id, row.id]);
    return send(req, res, conn, s);
  }));

  // ---- read only, for the AI module calling as a person ----

  const external = [coreApi.authenticateToken, onlyAi, async (req, res, next) => {
    try {
      if (!await holds(req.user, SEE)) return res.status(403).json({ error: 'You do not have the right to use that.', code: 'no_page_right' });
      return next();
    } catch (err) {
      console.error(`[cryoem] experiments, AI rights not checked: ${err.message}`);
      return res.status(403).json({ error: 'Your rights could not be checked.', code: 'no_page_right' });
    }
  }];

  router.get('/external/experiments', external, handle('list for the AI', async (req, res, conn) => {
    const rows = await conn.query(
      `SELECT e.id, e.title, e.visit, e.start_at, e.status, f.name AS facility FROM cryoem_experiments e
         LEFT JOIN cryoem_facilities f ON f.id = e.facility_id`
    );
    res.json({
      experiments: newestVisitFirst(rows).slice(0, 200).map(r => ({
        id: r.id, title: r.title, visit: r.visit, facility: r.facility || '', startDate: r.start_at.slice(0, 10), status: r.status
      }))
    });
  }));

  router.get('/external/experiments/:id/methods-facts', external, handle('facts for the AI', async (req, res, conn) => {
    const s = await subject(conn, req, res, req.query.line);
    if (!s) return null;
    const [facility] = await conn.query('SELECT name, acknowledgement FROM cryoem_facilities WHERE id = ?', [s.experiment.facility_id]);
    const { concerned } = s;
    const ids = new Set(concerned.map(l => l.id));
    const datasets = (await data.datasetsOf(conn, s.experiment.id, s.lines, req.user, s.manager))
      .filter(d => (s.lineId ? d.line_id === s.lineId : !d.line_id || ids.has(d.line_id)));
    const chosen = await results.rowsOf(conn, s.experiment.id);
    const open = d => {
      const line = s.lines.find(l => l.id === d.line_id);
      return line ? line.can_see : s.manager;
    };
    return res.json({
      experiment: {
        id: s.experiment.id,
        title: s.experiment.title,
        facility: { name: (facility && facility.name) || '', acknowledgement: (facility && facility.acknowledgement) || '' },
        visit: s.experiment.visit,
        startDate: s.experiment.start_at.slice(0, 10),
        endDate: s.experiment.end_at.slice(0, 10),
        microscope: s.experiment.microscope
      },
      samples: concerned.map(l => ({ lineId: l.id, name: l.name, restricted: !l.can_see, facts: gridFacts(l) })),
      datasets: datasets.map(d => {
        const row = open(d) ? chosen.find(c => c.dataset_id === d.id) : null;
        return {
          id: d.id,
          lineId: d.line_id,
          label: d.values ? d.label : '',
          kind: collection.KIND_WORDS[d.kind] || d.kind,
          facts: d.values ? collectionFacts(d.kind, d.values) : [],
          processing: row ? { project: row.project_uid, workspace: row.workspace_uid, finalJob: row.job_uid } : null
        };
      })
    });
  }));

  // the chain of jobs behind a map: only for a job chosen as a dataset's final
  // one, in an experiment this person may see the results of
  router.get('/external/cryosparc/projects/:project/jobs/:job/chain', external, handle('chain for the AI', async (req, res, conn) => {
    const { project, job } = req.params;
    if (!PROJECT.test(project) || !JOB.test(job)) return res.status(400).json({ error: 'That is not a cryoSPARC project and job.' });
    const rows = await conn.query(
      'SELECT experiment_id, dataset_id FROM cryoem_experiment_processing WHERE project_uid = ? AND job_uid = ?', [project, job]
    );
    const manager = await manages(req.user);
    let allowed = false;
    for (const row of rows) {
      const [dataset] = await conn.query('SELECT line_id FROM cryoem_experiment_datasets WHERE id = ?', [row.dataset_id]);
      if (!dataset) continue;
      const lines = await linesOf(conn, row.experiment_id, req.user);
      const line = lines.find(l => l.id === dataset.line_id);
      if (line ? line.can_see : manager) { allowed = true; break; }
    }
    if (!allowed) {
      const records = await conn.query(
        'SELECT experiment_id, line_id FROM cryoem_experiment_results WHERE project_uid = ? AND (job_uid = ? OR local_job_uid = ?)', [project, job, job]
      );
      for (const row of records) {
        const line = (await linesOf(conn, row.experiment_id, req.user)).find(l => l.id === Number(row.line_id));
        if (line && line.can_see) { allowed = true; break; }
      }
    }
    if (!allowed) {
      return res.status(403).json({ error: 'Only the final job of a dataset you may see can be read.', code: 'not_final' });
    }
    try {
      const chain = await chainOf(await results.client(), project, job);
      if (!chain) return res.status(404).json({ error: `${project} has no job ${job}.` });
      return res.json(chainView(chain));
    } catch (err) {
      if (!(err instanceof CryosparcError) && !err.status) throw err;
      return res.status(503).json({ error: err.message });
    }
  }));
}

module.exports = { addMethodRoutes };
