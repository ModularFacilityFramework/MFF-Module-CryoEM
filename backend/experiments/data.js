// The Data part of an experiment: one record per dataset, tying the incoming
// session folder, the Raw data dataset and the exports to cryoSPARC, with the
// dates they say and the data collection values. Added to the Experiments routes.
//
// Everyone who sees the experiment sees the dates. Folder names, who did it and
// the values need access to the sample's project, or a right on the EPU import or
// Raw data pages. A copy of what was read is kept, so that it is still shown when
// the folder or the record behind it has gone.
const { createDataRecords, iso } = require('./records');
const collection = require('./collection');
const model = require('./model');
const { createEpuJobs } = require('../epu/jobs');
const { createFolderStore } = require('../folders/store');
const { fieldsOf } = require('../rawdata/fields');
const { readConfig } = require('../cryosparc/config');
const { compareDates } = require('../utils/sortDates');

const EPU_PAGES = ['epu', 'epu_run'];
const RAW_PAGES = ['rawdata', 'rawdata_manage'];
const MAX_CHOICES = 500;

const parsed = text => {
  try {
    return text ? JSON.parse(text) : {};
  } catch (e) {
    return {};
  }
};

async function holds(coreApi, user, pages) {
  if (!coreApi.hasPage) return false;
  for (const page of pages) if (await coreApi.hasPage(user, page)) return true;
  return false;
}

// `raw`: { datasetEvidence, records } of the Raw data routes (null: not there)
function createData(coreApi, { raw = null, epuJobs = createEpuJobs(coreApi) } = {}) {
  let made = null;
  const theRecords = () => {
    if (!made) made = createDataRecords(coreApi.pool, epuJobs);
    return made;
  };

  // what is found now, and where something has gone, what was kept of it
  async function found(conn, row) {
    const live = await theRecords().find({ sessionPath: row.session_path, datasetId: row.dataset_id });
    const kept = parsed(row.kept);
    const merged = {};
    const gone = [];
    for (const part of ['session', 'copy', 'raw']) {
      merged[part] = live[part] || kept[part] || null;
      if (!live[part] && kept[part]) gone.push(part);
    }
    merged.exports = live.exports.length ? live.exports : kept.exports || [];
    if (!live.exports.length && (kept.exports || []).length) gone.push('exports');
    const keep = { session: merged.session, copy: merged.copy, raw: merged.raw, exports: merged.exports };
    const before = { session: kept.session || null, copy: kept.copy || null, raw: kept.raw || null, exports: kept.exports || [] };
    let keptAt = kept.at || '';
    if (JSON.stringify(keep) !== JSON.stringify(before)) {
      keptAt = new Date().toISOString();
      await conn.query('UPDATE cryoem_experiment_datasets SET kept = ? WHERE id = ?', [JSON.stringify({ ...keep, at: keptAt }), row.id]);
    }
    return { ...merged, gone, kept_at: keptAt };
  }

  // the datasets of one experiment as this person may see them. `lines`: as
  // linesOf() of the experiment routes gives them
  async function datasetsOf(conn, experimentId, lines, user, manages) {
    const rows = await conn.query('SELECT * FROM cryoem_experiment_datasets WHERE experiment_id = ? ORDER BY id', [experimentId]);
    const records = await holds(coreApi, user, [...EPU_PAGES, ...RAW_PAGES]);
    const list = [];
    for (const row of rows) {
      const line = lines.find(l => l.id === row.line_id) || null;
      const canSee = records || (line ? line.can_see : manages);
      const all = await found(conn, row);
      const first = all.exports[0] || null;
      const read = parsed(row.read_values);
      const shown = {
        id: row.id,
        line_id: line ? line.id : null,
        sample: line ? line.name : '',
        kind: row.kind,
        version: row.version,
        can_see: !!canSee,
        label: canSee ? row.label : '',
        downloaded_on: row.downloaded_on,
        copied_on: row.copied_on,
        exported_on: row.exported_on,
        dates: {
          downloaded: all.session ? all.session.first_seen : '',
          newest: all.session ? all.session.newest_at : '',
          copy_started: all.copy ? all.copy.started : '',
          copied: all.copy ? all.copy.ended : '',
          exported: first ? first.at : ''
        }
      };
      if (canSee) {
        Object.assign(shown, {
          session: all.session, copy: all.copy, raw: all.raw, exports: all.exports, gone: all.gone, kept_at: all.kept_at,
          linked: { session: !!row.session_path, dataset: !!row.dataset_id },
          values: collection.shownValues(row.kind, parsed(row.typed), read.values),
          read_at: read.at || '',
          read_problems: read.problems || []
        });
      }
      list.push(shown);
    }
    return list;
  }

  // reads the values from the files of the dataset's Raw data record, and keeps
  // them. -> '' or why nothing was read
  async function readValues(conn, id) {
    const [row] = await conn.query('SELECT * FROM cryoem_experiment_datasets WHERE id = ?', [id]);
    const all = await found(conn, row);
    if (!all.raw) return 'There is no Raw data dataset to read from yet.';
    if (!raw) return 'Raw data is not available here.';
    const answer = await raw.datasetEvidence(all.raw.id);
    if (answer.status !== 200) return (answer.json && answer.json.error) || 'The files could not be read.';
    const values = collection.valuesFromEvidence(answer.json.evidence, {
      movies: answer.movies, microscopes: readConfig(coreApi).microscopes,
      isEpu: !!(all.session && all.session.is_epu), kind: row.kind
    });
    // what an earlier reading found and this one does not is kept
    const before = parsed(row.read_values).values || {};
    await conn.query('UPDATE cryoem_experiment_datasets SET read_values = ? WHERE id = ?',
      [JSON.stringify({ at: new Date().toISOString(), values: { ...before, ...values }, problems: answer.json.problems }), id]);
    return '';
  }

  // the folders and datasets a person may link, those dated from the visit's
  // start on first
  async function choices(conn, experiment, user) {
    const start = experiment.start_at.slice(0, 10);
    const result = { may: { sessions: await holds(coreApi, user, EPU_PAGES), datasets: await holds(coreApi, user, RAW_PAGES) }, sessions: [], datasets: [] };
    const order = list => list.sort(choiceOrder).slice(0, MAX_CHOICES);
    if (result.may.sessions) {
      const folders = await createFolderStore(coreApi.pool).list('epu');
      const sessions = await theRecords().sessions(folders.map(f => f.id));
      result.sessions = order(sessions.filter(s => s.goneSince === null).map(s => ({
        id: s.id, name: s.name, movies: s.movies, date: iso(s.newestAt || s.scannedAt),
        suggested: !!start && iso(s.newestAt).slice(0, 10) >= start
      })));
    }
    if (result.may.datasets && raw) {
      const today = new Date().toISOString().slice(0, 10);
      result.datasets = order((await raw.records()).filter(d => d.goneSince === null && !d.loose).map(d => {
        const shown = fieldsOf(d, today);
        return { id: d.id, name: d.name, date: shown.date || '', suggested: !!start && String(shown.date || '') >= start };
      }));
    }
    return result;
  }

  return { datasetsOf, readValues, choices };
}

function addDataRoutes(router, { coreApi, data, view, manage, handle, oneRow, touch, stale, linesOf }) {
  const noExperiment = res => res.status(404).json({ error: 'That experiment is not there any more.' });
  const noDataset = res => res.status(404).json({ error: 'That dataset is not on this experiment any more.' });

  async function datasetOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_experiment_datasets', req.params.datasetId);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }
  const manages = async user => holds(coreApi, user, ['experiments_manage']);

  async function send(req, res, conn, experimentId, status = 200, extra = {}) {
    const lines = await linesOf(conn, experimentId, req.user);
    return res.status(status).json({
      datasets: await data.datasetsOf(conn, experimentId, lines, req.user, await manages(req.user)),
      fields: collection.FIELDS,
      may: { sessions: await holds(coreApi, req.user, EPU_PAGES), datasets: await holds(coreApi, req.user, RAW_PAGES) },
      ...extra
    });
  }

  router.get('/experiments/:id/data', view, handle('show the data', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return noExperiment(res);
    return send(req, res, conn, Number(req.params.id));
  }));

  router.get('/experiments/:id/data-choices', manage, handle('list the datasets', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    return res.json(await data.choices(conn, experiment, req.user));
  }));

  // what the body links: { session_path, dataset_id } to store, each only where
  // given (null unlinks), or { status, error }
  async function linksOf(conn, req) {
    const body = req.body || {};
    const links = {};
    if (body.session_id !== undefined) {
      links.session_path = null;
      if (body.session_id) {
        if (!await holds(coreApi, req.user, EPU_PAGES)) return { status: 403, error: 'Linking a session folder needs the EPU import right.' };
        const session = await oneRow(conn, 'cryoem_epu_sessions', body.session_id);
        if (!session) return { status: 404, error: 'That session folder is not listed any more.' };
        links.session_path = session.path;
      }
    }
    if (body.dataset_id !== undefined) {
      links.dataset_id = null;
      if (body.dataset_id) {
        if (!await holds(coreApi, req.user, RAW_PAGES)) return { status: 403, error: 'Linking a Raw data dataset needs the Raw data right.' };
        const dataset = await oneRow(conn, 'cryoem_rd_datasets', body.dataset_id);
        if (!dataset) return { status: 404, error: 'That dataset is not listed any more.' };
        links.dataset_id = dataset.id;
      }
    }
    return { links };
  }

  const nameOfLinks = async (conn, links) => {
    if (links.session_path) return links.session_path.replace(/\/+$/, '').split('/').pop();
    const row = links.dataset_id ? await oneRow(conn, 'cryoem_rd_datasets', links.dataset_id) : null;
    return row ? row.name : '';
  };

  async function checked(conn, req, experimentId) {
    const read = collection.datasetFrom(req.body, model.isDay);
    if (read.error) return { status: 400, error: read.error };
    if (read.dataset.line_id) {
      const line = await oneRow(conn, 'cryoem_experiment_lines', read.dataset.line_id);
      if (!line || line.experiment_id !== experimentId) return { status: 404, error: 'That sample is not in this experiment any more.' };
    }
    const linked = await linksOf(conn, req);
    if (linked.error) return linked;
    return { ...read, links: linked.links };
  }

  // reading the files is only done for someone who may see them on Raw data
  async function readIfAllowed(conn, req, id) {
    if (!await holds(coreApi, req.user, RAW_PAGES)) return '';
    return data.readValues(conn, id);
  }

  router.post('/experiments/:id/datasets', manage, handle('add the dataset', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const made = await checked(conn, req, experiment.id);
    if (made.error) return res.status(made.status).json({ error: made.error });
    const values = { ...made.dataset, ...made.links };
    if (!values.label) values.label = (await nameOfLinks(conn, made.links)).slice(0, 200);
    if (!values.label && !made.links.session_path && !made.links.dataset_id) {
      return res.status(400).json({ error: 'Choose a folder or a dataset, or give it a name.' });
    }
    const columns = [...Object.keys(values), 'typed', 'experiment_id'];
    const result = await conn.query(
      `INSERT INTO cryoem_experiment_datasets (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      [...Object.values(values), JSON.stringify(made.typed), experiment.id]
    );
    await touch(conn, experiment.id);
    // linked: what the files say is read at once; why not is shown with the values
    if (made.links.session_path || made.links.dataset_id) await readIfAllowed(conn, req, Number(result.insertId));
    return send(req, res, conn, experiment.id, 201);
  }));

  router.put('/experiments/:id/datasets/:datasetId', manage, handle('save the dataset', async (req, res, conn) => {
    const existing = await datasetOf(conn, req);
    if (!existing) return noDataset(res);
    const made = await checked(conn, req, existing.experiment_id);
    if (made.error) return res.status(made.status).json({ error: made.error });
    const values = { ...made.dataset, ...made.links, typed: JSON.stringify(made.typed) };
    const relinked = Object.entries(made.links).some(([key, value]) => (existing[key] || null) !== value);
    // another folder or dataset: what was read of the old one is not this one's
    if (relinked) Object.assign(values, { kept: null, read_values: null });
    if (!values.label) values.label = (await nameOfLinks(conn, made.links)).slice(0, 200) || existing.label;
    const columns = Object.keys(values);
    const result = await conn.query(
      `UPDATE cryoem_experiment_datasets SET ${columns.map(k => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ? AND version = ?`,
      [...columns.map(k => values[k]), existing.id, Number.isInteger(Number(req.body.version)) ? Number(req.body.version) : -1]
    );
    if (!result.affectedRows) return res.status(409).json(stale('dataset'));
    await touch(conn, existing.experiment_id);
    if (relinked) await readIfAllowed(conn, req, existing.id);
    return send(req, res, conn, existing.experiment_id);
  }));

  router.post('/experiments/:id/datasets/:datasetId/read', manage, handle('read the files', async (req, res, conn) => {
    const existing = await datasetOf(conn, req);
    if (!existing) return noDataset(res);
    if (!await holds(coreApi, req.user, RAW_PAGES)) return res.status(403).json({ error: 'Reading the files needs the Raw data right.' });
    const problem = await data.readValues(conn, existing.id);
    if (problem) return res.status(409).json({ error: problem });
    return send(req, res, conn, existing.experiment_id);
  }));

  router.delete('/experiments/:id/datasets/:datasetId', manage, handle('remove the dataset', async (req, res, conn) => {
    const existing = await datasetOf(conn, req);
    if (!existing) return noDataset(res);
    await conn.query('DELETE FROM cryoem_experiment_processing WHERE dataset_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_datasets WHERE id = ?', [existing.id]);
    await touch(conn, existing.experiment_id);
    return send(req, res, conn, existing.experiment_id);
  }));
}

// those dated from the visit's start first, then the newest
const choiceOrder = (a, b) => Number(b.suggested) - Number(a.suggested) || compareDates(a.date, b.date, 'desc');

module.exports = { createData, addDataRoutes, choiceOrder };
