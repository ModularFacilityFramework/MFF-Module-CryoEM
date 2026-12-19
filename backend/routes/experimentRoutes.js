// The Experiments page: one experiment per visit to a facility, with the samples
// of any project. Core's page access decides who may open it ("experiments" to
// see, "experiments_manage" to change things). An experiment spans projects, so
// everyone who may see it sees each line's sample name, owner and progress; the
// sample's own contents only go to people who may see its project.
const express = require('express');
const model = require('../experiments/model');
const { recordRights } = require('../utils/projects');
const { namesOf } = require('../forms/access');
const { addFormRoutes, formsOf } = require('../experiments/forms');
const { addShippingRoutes, shipmentsOf } = require('../experiments/shipping');
const { createData, addDataRoutes } = require('../experiments/data');
const { createResults, addResultRoutes } = require('../experiments/results');
const { addMethodRoutes } = require('../experiments/methods');
const { addBoxRoutes, boxesOfLines, addBoxes } = require('../experiments/gridboxes');
const { addScreeningRoutes } = require('../experiments/screening');

const SEE = 'experiments';
const MANAGE = 'experiments_manage';
const ID = /^\d{1,15}$/;
const MAX_ADD = 100;
const DUPLICATE = 'ER_DUP_ENTRY';

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'The Experiments page can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const stale = what => ({
  error: `Someone else saved this ${what} after you opened it. Your text is still here: copy what you need, then load the saved one.`,
  code: 'changed'
});

module.exports = function buildRouter(coreApi, { raw = null, epuJobs, clientFor } = {}) {
  const router = express.Router();
  const data = createData(coreApi, { raw, epuJobs });
  const results = createResults(coreApi, { clientFor });
  const need = pages => coreApi.requirePage(pages);
  const view = [coreApi.authenticateToken, need([SEE, MANAGE]), directUserOnly];
  const manage = [coreApi.authenticateToken, need(MANAGE), directUserOnly, express.json()];

  // a sample from before projects may be seen by any signed-in user (as on the Sample page)
  const sampleRights = user => recordRights(coreApi, user, () => ({ canRead: true, canWrite: true, reason: null }));

  const handle = (name, act) => async (req, res) => {
    let conn;
    try {
      conn = await coreApi.pool.getConnection();
      await act(req, res, conn);
    } catch (err) {
      console.error(`[cryoem] experiments, ${name}: ${err.message}`);
      if (!res.headersSent) res.status(500).json({ error: `Failed to ${name}`, message: err.message });
    } finally {
      if (conn) conn.release();
    }
  };

  const insert = (conn, table, fields, values, extra = {}) => conn.query(
    `INSERT INTO ${table} (${[...fields, ...Object.keys(extra)].join(', ')})
     VALUES (${[...fields, ...Object.keys(extra)].map(() => '?').join(', ')})`,
    [...fields.map(k => values[k]), ...Object.values(extra)]
  );
  // -> whether it was saved: false when `version` is no longer the stored one
  async function update(conn, table, fields, values, id, version) {
    const result = await conn.query(
      `UPDATE ${table} SET ${fields.map(k => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ? AND version = ?`,
      [...fields.map(k => values[k]), id, Number.isInteger(version) ? version : -1]
    );
    return !!result.affectedRows;
  }

  const oneRow = async (conn, table, id) => (ID.test(String(id))
    ? (await conn.query(`SELECT * FROM ${table} WHERE id = ?`, [id]))[0] || null
    : null);
  const touch = (conn, id) => conn.query('UPDATE cryoem_experiments SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);

  // ---- facilities ----

  async function facilities(conn) {
    let rows = await conn.query('SELECT * FROM cryoem_facilities ORDER BY name');
    if (!rows.length) {
      for (const first of model.FIRST_FACILITIES) {
        const { facility } = model.facilityFrom(first);
        await insert(conn, 'cryoem_facilities', model.FACILITY_FIELDS, facility).catch(err => {
          // added by another request meanwhile
          if (err.code !== DUPLICATE) throw err;
        });
      }
      rows = await conn.query('SELECT * FROM cryoem_facilities ORDER BY name');
    }
    return rows.map(row => ({
      ...row, microscopes: model.microscopesOf(row.microscopes), acknowledgement: row.acknowledgement || ''
    }));
  }

  async function saveFacility(req, res, conn, existing) {
    const made = model.facilityFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    try {
      if (!existing) await insert(conn, 'cryoem_facilities', model.FACILITY_FIELDS, made.facility);
      else if (!await update(conn, 'cryoem_facilities', model.FACILITY_FIELDS, made.facility, existing.id, Number(req.body.version))) {
        return res.status(409).json(stale('facility'));
      }
    } catch (err) {
      if (err.code === DUPLICATE) return res.status(409).json({ error: 'There is already a facility with that name.' });
      throw err;
    }
    return res.status(existing ? 200 : 201).json(await facilities(conn));
  }

  router.post('/facilities', manage, handle('add the facility', (req, res, conn) => saveFacility(req, res, conn, null)));
  router.put('/facilities/:id', manage, handle('save the facility', async (req, res, conn) => {
    const existing = await oneRow(conn, 'cryoem_facilities', req.params.id);
    if (!existing) return res.status(404).json({ error: 'That facility is not there.' });
    return saveFacility(req, res, conn, existing);
  }));

  // ---- experiments ----

  router.get('/experiments', view, handle('list the experiments', async (req, res, conn) => {
    const known = await facilities(conn);
    const rows = await conn.query(
      `SELECT e.*, (SELECT COUNT(*) FROM cryoem_experiment_lines l WHERE l.experiment_id = e.id) AS samples,
              (SELECT COUNT(*) FROM cryoem_experiment_datasets d WHERE d.experiment_id = e.id) AS datasets
         FROM cryoem_experiments e`
    );
    res.json({
      facilities: known,
      experiments: model.newestVisitFirst(rows).map(row => ({
        ...row,
        notes: row.notes || '',
        samples: Number(row.samples),
        datasets: Number(row.datasets),
        facility_name: (known.find(f => f.id === row.facility_id) || {}).name || ''
      }))
    });
  }));

  // the lines of one experiment as this person may see them
  async function linesOf(conn, experimentId, user) {
    const rows = await conn.query(
      `SELECT l.*, s.id AS found, s.acronym, s.owner_id AS sample_owner, s.project_id, s.in_template,
              s.symmetry, s.concentration_amount, s.concentration_unit, s.buffer_description
         FROM cryoem_experiment_lines l LEFT JOIN cryoem_samples s ON s.id = l.sample_id
        WHERE l.experiment_id = ? ORDER BY l.id`,
      [experimentId]
    );
    const rights = sampleRights(user);
    const names = await namesOf(coreApi);
    const lines = [];
    for (const row of rows) {
      const r = row.found ? await rights(row) : { canRead: false };
      const made = {
        id: row.id,
        sample_id: row.sample_id,
        sample_there: !!row.found,
        name: row.acronym || row.label,
        owner_id: row.found ? row.sample_owner : null,
        owner_name: row.found ? names(row.sample_owner) : '',
        proposal_id: row.proposal_id,
        shipment_id: row.shipment_id,
        puck: row.puck,
        slot: row.slot,
        version: row.version,
        can_see: !!r.canRead,
        project_label: r.canRead ? r.label || '' : '',
        // a new proposal can go where the sample is
        own_project: !!(r.canRead && r.canWrite && row.project_id && !row.in_template),
        details: r.canRead ? {
          symmetry: row.symmetry || '',
          concentration: row.concentration_amount === null || row.concentration_amount === undefined
            ? '' : `${Number(row.concentration_amount)} ${row.concentration_unit}`,
          buffer: row.buffer_description || ''
        } : null
      };
      for (const key of model.LINE_FIELDS) made[key] = row[key];
      lines.push(made);
    }
    addBoxes(lines, rows, await boxesOfLines(conn, experimentId));
    return lines;
  }

  async function sendExperiment(req, res, conn, id, status = 200, extra = {}) {
    const row = await oneRow(conn, 'cryoem_experiments', id);
    if (!row) return res.status(404).json({ error: 'That experiment is not there any more.' });
    const experiment = { ...row, notes: row.notes || '' };
    const facility = (await facilities(conn)).find(f => f.id === row.facility_id) || null;
    const lines = await linesOf(conn, row.id, req.user);
    const forms = await formsOf(coreApi, conn, req.user, experiment, lines);
    const shipments = await shipmentsOf(conn, row.id);
    const names = await namesOf(coreApi);
    const [count] = await conn.query('SELECT COUNT(*) AS n FROM cryoem_experiment_datasets WHERE experiment_id = ?', [row.id]);
    // samples with a processed Tundra screening, in any experiment
    const screened = new Set((await conn.query(
      `SELECT DISTINCT l.sample_id FROM cryoem_screenings s
         JOIN cryoem_experiment_lines l ON l.id = s.line_id
         JOIN cryoem_experiment_processing p ON p.dataset_id = s.dataset_id`
    )).map(r => Number(r.sample_id)));
    return res.status(status).json({
      experiment: { ...experiment, owner_name: names(row.owner_id) },
      facility,
      lines,
      forms,
      shipments,
      missing: model.missingOf(experiment, lines, facility, forms.report, shipments, Number(count.n), screened),
      ...extra
    });
  }

  router.get('/experiments/:id', view, handle('open the experiment', (req, res, conn) => sendExperiment(req, res, conn, req.params.id)));

  // a retired facility stays on the experiments that have it, and is not taken anew
  async function facilityProblem(conn, facilityId, current) {
    const facility = (await facilities(conn)).find(f => f.id === facilityId);
    if (!facility) return 'Choose the facility.';
    if (facility.retired && (!current || current.facility_id !== facilityId)) return `${facility.name} is retired. Choose another facility.`;
    return '';
  }

  router.post('/experiments', manage, handle('create the experiment', async (req, res, conn) => {
    const made = model.experimentFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const problem = await facilityProblem(conn, made.experiment.facility_id, null);
    if (problem) return res.status(400).json({ error: problem });
    const result = await insert(conn, 'cryoem_experiments', model.EXPERIMENT_FIELDS, made.experiment, { owner_id: req.user.id });
    return sendExperiment(req, res, conn, Number(result.insertId), 201);
  }));

  router.put('/experiments/:id', manage, handle('save the experiment', async (req, res, conn) => {
    const existing = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!existing) return res.status(404).json({ error: 'That experiment is not there any more.' });
    const made = model.experimentFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const problem = await facilityProblem(conn, made.experiment.facility_id, existing);
    if (problem) return res.status(400).json({ error: problem });
    if (!await update(conn, 'cryoem_experiments', model.EXPERIMENT_FIELDS, made.experiment, existing.id, Number(req.body.version))) {
      return res.status(409).json(stale('experiment'));
    }
    return sendExperiment(req, res, conn, existing.id);
  }));

  // only the experiment's own rows: samples, forms and data are untouched
  router.delete('/experiments/:id', manage, handle('delete the experiment', async (req, res, conn) => {
    const existing = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!existing) return res.status(404).json({ error: 'That experiment is not there any more.' });
    await conn.query('DELETE FROM cryoem_experiment_lines WHERE experiment_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_shipments WHERE experiment_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_methods WHERE experiment_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_processing WHERE experiment_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_datasets WHERE experiment_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiments WHERE id = ?', [existing.id]);
    return res.json({ deleted: true });
  }));

  // ---- the samples of an experiment ----

  // the samples this person may see that are not in the experiment yet
  router.get('/experiments/:id/sample-choices', manage, handle('list the samples', async (req, res, conn) => {
    const existing = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!existing) return res.status(404).json({ error: 'That experiment is not there any more.' });
    const rows = await conn.query(
      `SELECT id, acronym, owner_id, project_id, in_template, updated_at FROM cryoem_samples
        WHERE id NOT IN (SELECT sample_id FROM cryoem_experiment_lines WHERE experiment_id = ?)
        ORDER BY updated_at DESC, id DESC`,
      [existing.id]
    );
    const rights = sampleRights(req.user);
    const names = await namesOf(coreApi);
    const choices = [];
    for (const row of rows) {
      const r = await rights(row);
      if (r.canRead) {
        choices.push({ id: row.id, name: row.acronym, owner_name: names(row.owner_id), project_label: r.label || '', updated_at: row.updated_at });
      }
    }
    return res.json(choices);
  }));

  router.post('/experiments/:id/lines', manage, handle('add the samples', async (req, res, conn) => {
    const existing = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!existing) return res.status(404).json({ error: 'That experiment is not there any more.' });
    const given = Array.isArray((req.body || {}).sample_ids) ? req.body.sample_ids : [];
    const ids = [...new Set(given.map(Number))];
    if (!ids.length || ids.length > MAX_ADD || ids.some(id => !Number.isInteger(id) || id <= 0)) {
      return res.status(400).json({ error: 'Choose at least one sample.' });
    }
    const rows = await conn.query(
      `SELECT id, acronym, project_id, in_template FROM cryoem_samples WHERE id IN (${ids.map(() => '?').join(', ')})`, ids
    );
    const rights = sampleRights(req.user);
    if (rows.length !== ids.length) return res.status(400).json({ error: 'One of these samples is not there any more.' });
    for (const row of rows) {
      if (!(await rights(row)).canRead) return res.status(403).json({ error: 'One of these samples is in a project you cannot see.' });
    }
    for (const id of ids) {
      const row = rows.find(r => r.id === id);
      await insert(conn, 'cryoem_experiment_lines', [], {}, { experiment_id: existing.id, sample_id: id, label: row.acronym })
        .catch(err => { if (err.code !== DUPLICATE) throw err; });
    }
    await touch(conn, existing.id);
    return sendExperiment(req, res, conn, existing.id, 201);
  }));

  async function lineOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_experiment_lines', req.params.lineId);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }
  const noLine = res => res.status(404).json({ error: 'That sample is not in this experiment any more.' });

  router.put('/experiments/:id/lines/:lineId', manage, handle('save the sample', async (req, res, conn) => {
    const existing = await lineOf(conn, req);
    if (!existing) return noLine(res);
    const made = model.lineFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    if (!await update(conn, 'cryoem_experiment_lines', model.LINE_FIELDS, made.line, existing.id, Number(req.body.version))) {
      return res.status(409).json(stale('sample'));
    }
    await touch(conn, existing.experiment_id);
    return sendExperiment(req, res, conn, existing.experiment_id);
  }));

  router.delete('/experiments/:id/lines/:lineId', manage, handle('remove the sample', async (req, res, conn) => {
    const existing = await lineOf(conn, req);
    if (!existing) return noLine(res);
    // its datasets stay, no longer of a sample
    await conn.query('UPDATE cryoem_experiment_datasets SET line_id = NULL WHERE line_id = ?', [existing.id]);
    await conn.query('UPDATE cryoem_screenings SET line_id = NULL WHERE line_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_methods WHERE experiment_id = ? AND line_id = ?', [existing.experiment_id, existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_lines WHERE id = ?', [existing.id]);
    await touch(conn, existing.experiment_id);
    return sendExperiment(req, res, conn, existing.experiment_id);
  }));

  // the sample goes onto another experiment's list too, undecided
  router.post('/experiments/:id/lines/:lineId/copy', manage, handle('copy the sample', async (req, res, conn) => {
    const existing = await lineOf(conn, req);
    if (!existing) return noLine(res);
    const target = await oneRow(conn, 'cryoem_experiments', (req.body || {}).to);
    if (!target || target.id === existing.experiment_id) return res.status(400).json({ error: 'Choose another experiment.' });
    try {
      await insert(conn, 'cryoem_experiment_lines', [], {}, { experiment_id: target.id, sample_id: existing.sample_id, label: existing.label });
    } catch (err) {
      if (err.code === DUPLICATE) return res.status(409).json({ error: 'That experiment has this sample already.' });
      throw err;
    }
    await touch(conn, target.id);
    return res.status(201).json({ copied: true });
  }));

  addFormRoutes(router, { coreApi, manage, need, handle, oneRow, sampleRights, linesOf, sendExperiment, data });
  addDataRoutes(router, { coreApi, data, view, manage, handle, oneRow, touch, stale, linesOf });
  addResultRoutes(router, { coreApi, results, data, view, manage, handle, oneRow, touch, linesOf });
  addMethodRoutes(router, { coreApi, data, results, view, manage, handle, oneRow, linesOf });
  addShippingRoutes(router, { manage, handle, oneRow, insert, update, touch, stale, sendExperiment });
  addBoxRoutes(router, { coreApi, manage, view, handle, oneRow, touch, sendExperiment });
  addScreeningRoutes(router, { manage, view, handle, oneRow, touch, stale, linesOf });

  return router;
};
