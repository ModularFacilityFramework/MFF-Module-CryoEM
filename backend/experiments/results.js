// The Results part of an experiment: for each dataset, the cryoSPARC project,
// workspace and final job a person chose, with the figures read from cryoSPARC.
// Only members of the sample's project see them. Nothing in cryoSPARC is changed.
//
// Choosing: from the projects the dataset was exported to; with the cryoSPARC
// right, from any project (data sent to cryoSPARC outside MFF).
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

  const rowsOf = async (conn, experimentId) => conn.query(
    'SELECT * FROM cryoem_experiment_processing WHERE experiment_id = ?', [experimentId]
  );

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

  return { client, rowsOf, chosenOf, read };
}

function addResultRoutes(router, { coreApi, results, data, view, manage, handle, oneRow, touch, linesOf }) {
  const holds = async (user, pages) => {
    if (!coreApi.hasPage) return false;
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

  // the datasets of the experiment with whether this person may see their results
  async function datasetsFor(conn, experimentId, user) {
    const lines = await linesOf(conn, experimentId, user);
    const manages = await holds(user, ['experiments_manage']);
    const shown = await data.datasetsOf(conn, experimentId, lines, user, manages);
    // a dataset of no sample has no project: managers and cryoSPARC users
    const outside = manages || await holds(user, CRYOSPARC_PAGES);
    return shown.map(d => {
      const line = lines.find(l => l.id === d.line_id);
      return { ...d, results_open: line ? line.can_see : outside };
    });
  }

  async function send(req, res, conn, experimentId) {
    const rows = await results.rowsOf(conn, experimentId);
    const datasets = await datasetsFor(conn, experimentId, req.user);
    return res.json({
      any_project: await holds(req.user, CRYOSPARC_PAGES),
      datasets: datasets.map(d => {
        const row = rows.find(r => r.dataset_id === d.id);
        const base = { id: d.id, sample: d.sample, kind: d.kind, can_see: d.results_open, chosen_there: !!row };
        return d.results_open
          ? { ...base, label: d.label, exports: (d.exports || []).filter(e => e.project), chosen: results.chosenOf(row) }
          : base;
      })
    });
  }

  // the dataset of the request, if this person may see its results
  async function openDataset(conn, req, res) {
    const row = await oneRow(conn, 'cryoem_experiment_datasets', req.params.datasetId);
    if (!row || String(row.experiment_id) !== String(req.params.id)) {
      res.status(404).json({ error: 'That dataset is not on this experiment any more.' });
      return null;
    }
    const found = (await datasetsFor(conn, row.experiment_id, req.user)).find(d => d.id === row.id);
    if (!found || !found.results_open) {
      res.status(403).json({ error: 'The results are for members of the sample\'s project.' });
      return null;
    }
    return { row, shown: found };
  }

  // may this person choose in that cryoSPARC project
  const mayBrowse = async (req, dataset, project) => (dataset.shown.exports || []).some(e => e.project === project) ||
    holds(req.user, CRYOSPARC_PAGES);

  router.get('/experiments/:id/results', view, handle('show the results', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return res.status(404).json({ error: 'That experiment is not there any more.' });
    return send(req, res, conn, Number(req.params.id));
  }));

  // the projects to choose from
  router.get('/experiments/:id/datasets/:datasetId/cryosparc', manage, asking('list the projects', async (req, res, conn) => {
    const dataset = await openDataset(conn, req, res);
    if (!dataset) return null;
    const exported = [...new Set((dataset.shown.exports || []).map(e => e.project).filter(Boolean))];
    const any = await holds(req.user, CRYOSPARC_PAGES);
    let all = [];
    if (any) {
      all = (await (await results.client()).allProjects()).filter(p => !p.removed)
        .map(p => ({ uid: p.uid, title: p.title }));
    }
    const titles = new Map(all.map(p => [p.uid, p.title]));
    return res.json({
      projects: [
        ...exported.map(uid => ({ uid, title: titles.get(uid) || '', exported: true })),
        ...all.filter(p => !exported.includes(p.uid)).map(p => ({ ...p, exported: false }))
      ]
    });
  }));

  // the finished jobs of one project
  router.get('/experiments/:id/datasets/:datasetId/cryosparc/:project', manage, asking('list the jobs', async (req, res, conn) => {
    const dataset = await openDataset(conn, req, res);
    if (!dataset) return null;
    const { project } = req.params;
    if (!PROJECT.test(project)) return res.status(400).json({ error: 'That is not a cryoSPARC project.' });
    if (!await mayBrowse(req, dataset, project)) return res.status(403).json({ error: 'Other projects need the cryoSPARC right.' });
    const jobs = await (await results.client()).jobsOfProject(project);
    return res.json({
      jobs: jobs.filter(j => !j.deleted && j.status === 'completed')
        .map(j => ({ uid: j.uid, type: j.type, title: j.title, workspace: j.workspaces[0] || '', ended_at: j.endedAt || '' }))
    });
  }));

  router.put('/experiments/:id/datasets/:datasetId/final', manage, asking('read the job', async (req, res, conn) => {
    const dataset = await openDataset(conn, req, res);
    if (!dataset) return null;
    const { project, job } = req.body || {};
    if (!PROJECT.test(String(project)) || !JOB.test(String(job))) return res.status(400).json({ error: 'Choose the project and the job.' });
    if (!await mayBrowse(req, dataset, project)) return res.status(403).json({ error: 'Other projects need the cryoSPARC right.' });
    const made = await results.read(project, job);
    const name = (coreApi.listUsers ? await coreApi.listUsers() : []).find(u => u.id === req.user.id);
    const by = name ? [name.first_name, name.last_name].filter(Boolean).join(' ') : req.user.username || '';
    const values = [dataset.row.experiment_id, dataset.row.id, project, made.workspace, job, made.type, made.title, made.figures, req.user.id, by];
    await conn.query(
      `INSERT INTO cryoem_experiment_processing (experiment_id, dataset_id, project_uid, workspace_uid, job_uid, job_type, job_title, figures, chosen_by, chosen_by_name)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE project_uid = VALUES(project_uid), workspace_uid = VALUES(workspace_uid), job_uid = VALUES(job_uid),
         job_type = VALUES(job_type), job_title = VALUES(job_title), figures = VALUES(figures),
         chosen_by = VALUES(chosen_by), chosen_by_name = VALUES(chosen_by_name)`,
      values
    );
    await touch(conn, dataset.row.experiment_id);
    return send(req, res, conn, dataset.row.experiment_id);
  }));

  router.post('/experiments/:id/datasets/:datasetId/final/read', manage, asking('read the job', async (req, res, conn) => {
    const dataset = await openDataset(conn, req, res);
    if (!dataset) return null;
    const [row] = await conn.query('SELECT * FROM cryoem_experiment_processing WHERE dataset_id = ?', [dataset.row.id]);
    if (!row) return res.status(404).json({ error: 'No final job is chosen yet.' });
    // what was kept stays if the job cannot be read
    const made = await results.read(row.project_uid, row.job_uid);
    await conn.query(
      'UPDATE cryoem_experiment_processing SET workspace_uid = ?, job_type = ?, job_title = ?, figures = ? WHERE id = ?',
      [made.workspace, made.type, made.title, made.figures, row.id]
    );
    return send(req, res, conn, row.experiment_id);
  }));

  router.delete('/experiments/:id/datasets/:datasetId/final', manage, handle('remove the choice', async (req, res, conn) => {
    const dataset = await openDataset(conn, req, res);
    if (!dataset) return null;
    await conn.query('DELETE FROM cryoem_experiment_processing WHERE dataset_id = ?', [dataset.row.id]);
    await touch(conn, dataset.row.experiment_id);
    return send(req, res, conn, dataset.row.experiment_id);
  }));
}

module.exports = { createResults, addResultRoutes, Unavailable };
