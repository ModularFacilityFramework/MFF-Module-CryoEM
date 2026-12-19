// The Results part of an experiment: for each sample, the cryoSPARC project,
// workspace and final job (and a local refinement, where there is one) a person
// chose, with the figures read from cryoSPARC. Every update is a new record and
// the earlier ones stay as the history; a person validates a record or deletes
// it. Only members of the sample's project see them. Nothing in cryoSPARC is
// changed. (The older choices, one per dataset, are shown as earlier choices.)
//
// Choosing: from the projects the sample's datasets were exported to; with the
// cryoSPARC right, from any project (data sent to cryoSPARC outside MFF).
const { chainOf, figuresOf } = require('./chain');
const { createWriter } = require('../export/client');
const { TESTED_VERSIONS } = require('../export/checks');
const { CryosparcError } = require('../cryosparc/client');
const { readConfig } = require('../cryosparc/config');

const CRYOSPARC_PAGES = ['cryosparc', 'cryosparc_manage'];
const PROJECT = /^P\d{1,9}$/;
const JOB = /^J\d{1,9}$/;

const parsed = text => {
  try {
    return text ? JSON.parse(text) : {};
  } catch (e) {
    return {};
  }
};

class Unavailable extends Error {
  constructor(message, status = 503) {
    super(message);
    this.status = status;
  }
}

function createResults(coreApi, { clientFor = createWriter } = {}) {
  // a signed-in read-only client
  async function client() {
    const config = readConfig(coreApi);
    if (!config.connection) throw new Unavailable(config.connectionProblem || 'cryoSPARC is not set up in MFF.');
    const made = clientFor(config.connection);
    const version = await made.version();
    if (!TESTED_VERSIONS.includes(version)) {
      throw new Unavailable(`cryoSPARC reports version ${version}, which MFF was not tried on, so it did not sign in.`);
    }
    await made.signIn();
    return made;
  }

  // the job of each dataset, as the Methods part and the AI read it: the older
  // choice of the dataset, else the newest record of its sample (a validated one first)
  async function rowsOf(conn, experimentId) {
    const old = await conn.query('SELECT * FROM cryoem_experiment_processing WHERE experiment_id = ?', [experimentId]);
    const records = await conn.query('SELECT * FROM cryoem_experiment_results WHERE experiment_id = ? ORDER BY id DESC', [experimentId]);
    if (!records.length) return old;
    const datasets = await conn.query('SELECT id, line_id FROM cryoem_experiment_datasets WHERE experiment_id = ? AND line_id IS NOT NULL', [experimentId]);
    const made = [...old];
    for (const d of datasets) {
      if (old.some(o => Number(o.dataset_id) === Number(d.id))) continue;
      const mine = records.filter(r => Number(r.line_id) === Number(d.line_id));
      const row = mine.find(r => r.validated_at) || mine[0];
      if (row) made.push({ ...row, dataset_id: d.id });
    }
    return made;
  }

  const chosenOf = row => {
    if (!row) return null;
    const kept = parsed(row.figures);
    const { webUrl } = readConfig(coreApi);
    return {
      project: row.project_uid,
      workspace: row.workspace_uid,
      job: row.job_uid,
      type: row.job_type,
      title: row.job_title,
      figures: kept.figures || {},
      read_at: kept.at || '',
      chosen_by: row.chosen_by_name,
      // cryoSPARC has no page of one job: the workspace that holds it
      link: webUrl && row.workspace_uid ? `${webUrl}/browse/${row.project_uid}-${row.workspace_uid}-J*` : ''
    };
  };

  // reads the job and its chain, and keeps the figures
  async function read(project, job) {
    const chain = await chainOf(await client(), project, job);
    if (!chain || !chain.jobs.length) throw new Unavailable(`${project} has no job ${job}.`, 404);
    const final = chain.jobs[chain.jobs.length - 1];
    return {
      workspace: final.workspaces[0] || '',
      type: final.type,
      title: final.title.slice(0, 500),
      figures: JSON.stringify({ at: new Date().toISOString(), figures: figuresOf(chain) })
    };
  }

  // one stored record as the page shows it
  function recordOf(row, dates) {
    const first = chosenOf(row);
    const local = row.local_job_uid
      ? { job: row.local_job_uid, title: row.local_job_title, ...(() => { const k = parsed(row.local_figures); return { figures: k.figures || {}, read_at: k.at || '' }; })() }
      : null;
    return {
      id: row.id, legacy: false, project: first.project, workspace: first.workspace, job: first.job, type: first.type, title: first.title,
      figures: first.figures, read_at: first.read_at, link: first.link, local, note: row.note || '',
      chosen_by: row.chosen_by_name, chosen_at: dates(row.chosen_at),
      validated: row.validated_at ? { by: row.validated_by_name, at: dates(row.validated_at) } : null
    };
  }

  return { client, rowsOf, chosenOf, recordOf, read };
}

function addResultRoutes(router, { coreApi, results, data, view, manage, handle, oneRow, touch, linesOf }) {
  const holds = async (user, pages) => {
    for (const page of pages) if (await coreApi.hasPage(user, page)) return true;
    return false;
  };
  // cryoSPARC's own trouble is told as it is
  const asking = (name, act) => handle(name, async (req, res, conn) => {
    try {
      await act(req, res, conn);
    } catch (err) {
      if (!(err instanceof Unavailable) && !(err instanceof CryosparcError)) throw err;
      res.status(err instanceof Unavailable ? err.status : 503).json({ error: err.message });
    }
  });
  const stamp = value => (value instanceof Date ? value.toISOString() : value ? new Date(value).toISOString() : '');
  const personOf = async user => {
    const found = (await coreApi.listUsers()).find(u => u.id === user.id);
    return found ? [found.first_name, found.last_name].filter(Boolean).join(' ') : user.username || '';
  };

  // the samples of the experiment, each with whether this person may see its results
  // and the cryoSPARC projects its datasets were exported to
  async function samplesFor(conn, experimentId, user) {
    const lines = await linesOf(conn, experimentId, user);
    const manages = await holds(user, ['experiments_manage']);
    const shown = await data.datasetsOf(conn, experimentId, lines, user, manages);
    const outside = manages || await holds(user, CRYOSPARC_PAGES);
    const samples = lines.map(l => ({
      line_id: l.id, sample: l.name, can_see: !!l.can_see,
      exported: [...new Set(shown.filter(d => d.line_id === l.id).flatMap(d => (d.exports || []).map(e => e.project)).filter(Boolean))]
    }));
    return { samples, outside, shown };
  }

  async function send(req, res, conn, experimentId, status = 200) {
    const { samples, outside, shown } = await samplesFor(conn, experimentId, req.user);
    const records = await conn.query('SELECT * FROM cryoem_experiment_results WHERE experiment_id = ? ORDER BY id DESC', [experimentId]);
    const old = await conn.query('SELECT * FROM cryoem_experiment_processing WHERE experiment_id = ?', [experimentId]);
    const earlier = row => {
      const dataset = shown.find(d => d.id === Number(row.dataset_id));
      const c = results.chosenOf(row);
      return { id: `old${row.id}`, dataset_id: Number(row.dataset_id), legacy: true, label: dataset ? dataset.label : '', ...c, local: null, note: '', validated: null };
    };
    return res.status(status).json({
      any_project: await holds(req.user, CRYOSPARC_PAGES),
      samples: samples.map(s => {
        if (!s.can_see) return { line_id: s.line_id, sample: s.sample, can_see: false, records: [] };
        const mine = records.filter(r => Number(r.line_id) === s.line_id).map(r => results.recordOf(r, stamp));
        const older = old.filter(o => { const d = shown.find(x => x.id === Number(o.dataset_id)); return d && d.line_id === s.line_id; }).map(earlier);
        return { line_id: s.line_id, sample: s.sample, can_see: true, records: [...mine, ...older], exported: s.exported };
      }),
      // older choices of datasets that belong to no sample
      loose: outside ? old.filter(o => { const d = shown.find(x => x.id === Number(o.dataset_id)); return d && !d.line_id; }).map(earlier) : []
    });
  }

  // the sample of the request, if this person may see its results
  async function openSample(conn, req, res) {
    const { samples } = await samplesFor(conn, Number(req.params.id), req.user);
    const sample = samples.find(s => String(s.line_id) === String(req.params.lineId));
    if (!sample) {
      res.status(404).json({ error: 'That sample is not in this experiment any more.' });
      return null;
    }
    if (!sample.can_see) {
      res.status(403).json({ error: 'The results are for members of the sample\'s project.' });
      return null;
    }
    return sample;
  }
  async function openRecord(conn, req, res) {
    const row = await oneRow(conn, 'cryoem_experiment_results', req.params.rid);
    if (!row || String(row.experiment_id) !== String(req.params.id)) {
      res.status(404).json({ error: 'That record is not there any more.' });
      return null;
    }
    const { samples } = await samplesFor(conn, Number(req.params.id), req.user);
    const sample = samples.find(s => s.line_id === Number(row.line_id));
    if (!sample || !sample.can_see) {
      res.status(403).json({ error: 'The results are for members of the sample\'s project.' });
      return null;
    }
    return row;
  }
  const mayBrowse = async (req, sample, project) => sample.exported.includes(project) || holds(req.user, CRYOSPARC_PAGES);

  router.get('/experiments/:id/results', view, handle('show the results', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return res.status(404).json({ error: 'That experiment is not there any more.' });
    return send(req, res, conn, Number(req.params.id));
  }));

  // the projects to choose from
  router.get('/experiments/:id/samples/:lineId/cryosparc', manage, asking('list the projects', async (req, res, conn) => {
    const sample = await openSample(conn, req, res);
    if (!sample) return null;
    const any = await holds(req.user, CRYOSPARC_PAGES);
    let all = [];
    if (any) {
      all = (await (await results.client()).allProjects()).filter(p => !p.removed)
        .map(p => ({ uid: p.uid, title: p.title }));
    }
    const titles = new Map(all.map(p => [p.uid, p.title]));
    return res.json({
      projects: [
        ...sample.exported.map(uid => ({ uid, title: titles.get(uid) || '', exported: true })),
        ...all.filter(p => !sample.exported.includes(p.uid)).map(p => ({ ...p, exported: false }))
      ]
    });
  }));

  // the finished jobs of one project, with their workspaces
  router.get('/experiments/:id/samples/:lineId/cryosparc/:project', manage, asking('list the jobs', async (req, res, conn) => {
    const sample = await openSample(conn, req, res);
    if (!sample) return null;
    const { project } = req.params;
    if (!PROJECT.test(project)) return res.status(400).json({ error: 'That is not a cryoSPARC project.' });
    if (!await mayBrowse(req, sample, project)) return res.status(403).json({ error: 'Other projects need the cryoSPARC right.' });
    const jobs = await (await results.client()).jobsOfProject(project);
    return res.json({
      jobs: jobs.filter(j => !j.deleted && j.status === 'completed')
        .map(j => ({ uid: j.uid, type: j.type, title: j.title, workspace: j.workspaces[0] || '', ended_at: j.endedAt || '' }))
    });
  }));

  // a new record: { project, job, local_job?, note? }. The earlier ones stay
  router.post('/experiments/:id/samples/:lineId/results', manage, asking('read the job', async (req, res, conn) => {
    const sample = await openSample(conn, req, res);
    if (!sample) return null;
    const { project, job, local_job: localJob } = req.body || {};
    if (!PROJECT.test(String(project)) || !JOB.test(String(job))) return res.status(400).json({ error: 'Choose the project and the final job.' });
    if (localJob && !JOB.test(String(localJob))) return res.status(400).json({ error: 'Choose the local refinement job from the list.' });
    if (!await mayBrowse(req, sample, project)) return res.status(403).json({ error: 'Other projects need the cryoSPARC right.' });
    const made = await results.read(project, job);
    const local = localJob ? await results.read(project, localJob) : null;
    const note = String((req.body || {}).note || '').replace(/\s+/g, ' ').trim().slice(0, 500);
    await conn.query(
      `INSERT INTO cryoem_experiment_results
         (experiment_id, line_id, project_uid, workspace_uid, job_uid, job_type, job_title, figures, local_job_uid, local_job_title, local_figures, note, chosen_by, chosen_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [Number(req.params.id), sample.line_id, project, made.workspace, job, made.type, made.title, made.figures,
        local ? localJob : '', local ? local.title : '', local ? local.figures : null, note, req.user.id, await personOf(req.user)]
    );
    await touch(conn, Number(req.params.id));
    return send(req, res, conn, Number(req.params.id), 201);
  }));

  // reads the same jobs again into the same record
  router.post('/experiments/:id/results/:rid/read', manage, asking('read the job', async (req, res, conn) => {
    const row = await openRecord(conn, req, res);
    if (!row) return null;
    const made = await results.read(row.project_uid, row.job_uid);
    const local = row.local_job_uid ? await results.read(row.project_uid, row.local_job_uid) : null;
    await conn.query(
      `UPDATE cryoem_experiment_results SET workspace_uid = ?, job_type = ?, job_title = ?, figures = ?, local_job_title = ?, local_figures = ?,
         validated_by = NULL, validated_by_name = '', validated_at = NULL WHERE id = ?`,
      [made.workspace, made.type, made.title, made.figures, local ? local.title : row.local_job_title, local ? local.figures : row.local_figures, row.id]
    );
    await touch(conn, row.experiment_id);
    return send(req, res, conn, row.experiment_id);
  }));

  // a person says the record is right (validated: false takes it back)
  router.put('/experiments/:id/results/:rid/validated', manage, handle('validate the record', async (req, res, conn) => {
    const row = await openRecord(conn, req, res);
    if (!row) return null;
    if (req.body && req.body.validated === false) {
      await conn.query("UPDATE cryoem_experiment_results SET validated_by = NULL, validated_by_name = '', validated_at = NULL WHERE id = ?", [row.id]);
    } else {
      await conn.query('UPDATE cryoem_experiment_results SET validated_by = ?, validated_by_name = ?, validated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [req.user.id, await personOf(req.user), row.id]);
    }
    await touch(conn, row.experiment_id);
    return send(req, res, conn, row.experiment_id);
  }));

  router.delete('/experiments/:id/results/:rid', manage, handle('delete the record', async (req, res, conn) => {
    const row = await openRecord(conn, req, res);
    if (!row) return null;
    await conn.query('DELETE FROM cryoem_experiment_results WHERE id = ?', [row.id]);
    await touch(conn, row.experiment_id);
    return send(req, res, conn, row.experiment_id);
  }));

  // an older choice (one per dataset, made before the records)
  router.delete('/experiments/:id/datasets/:datasetId/final', manage, handle('remove the choice', async (req, res, conn) => {
    const dataset = await oneRow(conn, 'cryoem_experiment_datasets', req.params.datasetId);
    if (!dataset || String(dataset.experiment_id) !== String(req.params.id)) return res.status(404).json({ error: 'That dataset is not on this experiment any more.' });
    const { samples, outside } = await samplesFor(conn, dataset.experiment_id, req.user);
    const sample = samples.find(s => s.line_id === Number(dataset.line_id));
    if (sample ? !sample.can_see : !outside) return res.status(403).json({ error: 'The results are for members of the sample\'s project.' });
    await conn.query('DELETE FROM cryoem_experiment_processing WHERE dataset_id = ?', [dataset.id]);
    await touch(conn, dataset.experiment_id);
    return send(req, res, conn, dataset.experiment_id);
  }));
}

module.exports = { createResults, addResultRoutes };
