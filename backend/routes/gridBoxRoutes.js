// Grid boxes: the online version of the paper grid box form. Core's page access
// decides who may open the page ("gridboxes": read to see, write to change).
// Everyone who may see the page sees every box; a box is changed by whoever made
// it, the user it is for, the people of its group, and administrators and
// developers. Which puck and position a box is stored in is Lab's record, asked
// of Lab each time. Lab asks for the boxes through /external/grid-boxes.
const express = require('express');
const model = require('../gridboxes/model');
const { namesOf } = require('../forms/access');
const sampleSource = require('../utils/sampleSource');

const PAGE = 'gridboxes';
const SETUP = 'setup';
const SEEDED = 'gridbox_colours_seeded';
const DUPLICATE = 'ER_DUP_ENTRY';
const ID = /^\d{1,15}$/;
const LAB = 'lab';
const LAB_POSITIONS = '/external/cryoem-puck-positions';
const MAX_LIST = 5000;

const stale = {
  error: 'Someone else saved this grid box after you opened it. Your text is still here: copy what you need, then load the saved one.',
  code: 'changed'
};

module.exports = function buildGridBoxRouter(coreApi) {
  const router = express.Router();
  const view = [coreApi.authenticateToken, coreApi.requirePage([PAGE])];
  const write = [...view, express.json()];
  const setup = [coreApi.authenticateToken, coreApi.requirePage([SETUP])];
  const setupWrite = [...setup, express.json()];
  // Lab's calls: only Lab, for the person it acts for
  const forLab = [coreApi.authenticateToken, (req, res, next) => {
    if (req.delegatedFrom !== LAB || !req.user) {
      return res.status(403).json({ error: 'This is for the Lab module only.', code: 'lab_module_only' });
    }
    return next();
  }];

  const handle = (name, act) => async (req, res) => {
    let conn;
    try {
      conn = await coreApi.pool.getConnection();
      await act(req, res, conn);
    } catch (err) {
      console.error(`[cryoem] grid boxes, ${name}: ${err.message}`);
      if (!res.headersSent) res.status(500).json({ error: `Failed to ${name}`, message: err.message });
    } finally {
      if (conn) conn.release();
    }
  };

  const groupNames = async () => {
    try {
      return new Map((await coreApi.listGroups()).map(g => [Number(g.id), g.group_name || g.name || '']));
    } catch (err) {
      console.warn(`[cryoem] group names not read: ${err.message}`);
      return new Map();
    }
  };

  // may this person change this box
  const mayChange = (user, row) => {
    if (coreApi.isAdministrator(user)) return true;
    const me = Number(user.id);
    if (Number(row.owner_id) === me || (row.user_id !== null && Number(row.user_id) === me)) return true;
    return row.group_id !== null && user.group_id !== null && user.group_id !== undefined && Number(row.group_id) === Number(user.group_id);
  };

  // where each box is stored, asked of Lab (nothing when Lab cannot say)
  async function storageOf(req, ids) {
    const found = new Map();
    if (!ids.length || !req.headers.authorization) return found;
    try {
      const answer = await coreApi.callModule(req.headers.authorization, LAB, 'GET', LAB_POSITIONS, {
        params: { boxIds: ids.join(',') }, timeoutMs: 8000
      });
      const list = answer.ok && Array.isArray(answer.data) ? answer.data : [];
      for (const p of list) found.set(Number(p.boxId), { puck: p.puckName || '', puck_id: p.puckId || null, position: p.position || null });
    } catch (err) {
      console.warn(`[cryoem] puck positions not read: ${err.message}`);
    }
    return found;
  }

  const gridsOf = async (conn, ids) => {
    if (!ids.length) return new Map();
    const rows = await conn.query(`SELECT * FROM cryoem_grid_box_grids WHERE box_id IN (${ids.map(() => '?').join(', ')})`, ids);
    const by = new Map();
    for (const row of rows) {
      if (!by.has(Number(row.box_id))) by.set(Number(row.box_id), []);
      by.get(Number(row.box_id)).push(row);
    }
    return by;
  };

  // the colour list; the first time it starts with the first colours (never again, so a list
  // emptied on purpose stays empty). The mark is kept in the small saved values table.
  async function coloursOf(conn) {
    const marked = await conn.query('SELECT 1 AS one FROM cryoem_cs_state WHERE name = ?', [SEEDED]);
    if (!marked.length) {
      for (const first of model.FIRST_COLOURS) {
        await conn.query('INSERT INTO cryoem_grid_box_colours (name, colour) VALUES (?, ?)', [first.name, first.colour])
          .catch(err => { if (err.code !== DUPLICATE) throw err; });
      }
      await conn.query('INSERT IGNORE INTO cryoem_cs_state (name, value) VALUES (?, ?)', [SEEDED, '1']);
      for (const later of model.LATER_COLOURS) await conn.query('INSERT IGNORE INTO cryoem_cs_state (name, value) VALUES (?, ?)', [later.mark, '1']);
    }
    // a colour added to the first list after this list was started: put in once, never again (so it can be removed)
    for (const later of model.LATER_COLOURS) {
      const done = await conn.query('SELECT 1 AS one FROM cryoem_cs_state WHERE name = ?', [later.mark]);
      if (done.length) continue;
      await conn.query('INSERT INTO cryoem_grid_box_colours (name, colour) VALUES (?, ?)', [later.name, later.colour])
        .catch(err => { if (err.code !== DUPLICATE) throw err; });
      await conn.query('INSERT IGNORE INTO cryoem_cs_state (name, value) VALUES (?, ?)', [later.mark, '1']);
    }
    const rows = await conn.query(
      `SELECT c.*, (SELECT COUNT(*) FROM cryoem_grid_boxes b WHERE b.colour_id = c.id) AS boxes FROM cryoem_grid_box_colours c ORDER BY c.name`
    );
    return rows.map(r => ({ id: Number(r.id), name: r.name, colour: r.colour, version: Number(r.version), boxes: Number(r.boxes) }));
  }

  // the boxes of the page, with the names, where each is stored and what each may be
  async function send(req, res, conn, rows, status = 200) {
    const grids = await gridsOf(conn, rows.map(r => Number(r.id)));
    const names = await namesOf(coreApi);
    const groups = await groupNames();
    const storage = await storageOf(req, rows.map(r => Number(r.id)));
    const used = await conn.query(
      `SELECT lb.box_id, COUNT(DISTINCT l.experiment_id) AS experiments
         FROM cryoem_experiment_line_boxes lb JOIN cryoem_experiment_lines l ON l.id = lb.line_id GROUP BY lb.box_id`
    );
    const usedBy = new Map(used.map(r => [Number(r.box_id), Number(r.experiments)]));
    const colours = await coloursOf(conn);
    const boxes = rows.map(row => {
      const box = model.boxRecord(row, grids.get(Number(row.id)) || []);
      const own = colours.find(c => c.id === box.colour_id);
      return {
        ...box,
        colour: own ? own.colour : null,
        colour_name: own ? own.name : '',
        user_name: box.user_id ? names(box.user_id) : '',
        group_name: box.group_id ? groups.get(box.group_id) || '' : '',
        owner_name: names(box.owner_id),
        type_label: model.BOX_TYPE_LABELS[box.box_type] || '',
        grid_type: model.gridTypeText(box),
        device_label: model.DEVICE_LABELS[box.device] || '',
        storage: storage.get(box.id) || null,
        experiments: usedBy.get(box.id) || 0,
        can_change: mayChange(req.user, row)
      };
    });
    return res.status(status).json({
      boxes,
      colours,
      defaults: { glow: model.GLOW_DEFAULTS, device: model.DEVICE_DEFAULTS, grid: model.GRID_DEFAULTS },
      lab_answers: storage.size > 0
    });
  }

  const allRows = conn => conn.query('SELECT * FROM cryoem_grid_boxes ORDER BY id DESC LIMIT ?', [MAX_LIST]);

  router.get('/gridboxes', view, handle('list the grid boxes', async (req, res, conn) => send(req, res, conn, await allRows(conn))));

  // the samples this person may put on a box
  router.get('/gridboxes/sample-choices', view, handle('list the samples', async (req, res) => {
    const answer = await sampleSource.choices(coreApi, req.user);
    if (!answer.ok) return res.status(502).json({ error: answer.error });
    return res.json(answer.choices);
  }));

  async function nameOfSample(req, sampleId) {
    if (sampleId === null) return { name: '' };
    const answer = await sampleSource.choices(coreApi, req.user);
    if (!answer.ok) return { error: answer.error };
    const found = answer.choices.find(c => c.id === sampleId);
    return found ? { name: found.name } : { error: 'That sample is not there, or it is in a project you cannot see.' };
  }

  // people and groups are core's: a number from the pickers must be a real one
  async function peopleProblem(box) {
    if (box.user_id !== null) {
      const users = await coreApi.listUsers();
      if (!users.some(u => Number(u.id) === box.user_id)) return 'That user is not there.';
    }
    if (box.group_id !== null && !(await groupNames()).has(box.group_id)) return 'That group is not there.';
    return '';
  }

  async function save(req, res, conn, existing) {
    const made = model.boxFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const { box, grids } = made;
    const problem = await peopleProblem(box);
    if (problem) return res.status(400).json({ error: problem });
    if (box.colour_id !== null && !(await conn.query('SELECT id FROM cryoem_grid_box_colours WHERE id = ?', [box.colour_id])).length) {
      return res.status(400).json({ error: 'That colour is not in the list any more. Choose another.' });
    }
    // a sample saved before keeps its name where the sample cannot be read now
    const same = existing && existing.science_sample_id !== null && Number(existing.science_sample_id) === box.science_sample_id;
    if (same) box.sample_name = existing.sample_name;
    else {
      const sample = await nameOfSample(req, box.science_sample_id);
      if (sample.error) return res.status(400).json({ error: sample.error });
      box.sample_name = sample.name;
    }
    let id;
    if (!existing) {
      const result = await conn.query(
        `INSERT INTO cryoem_grid_boxes (${[...model.BOX_FIELDS, 'owner_id'].join(', ')}) VALUES (${[...model.BOX_FIELDS, 'owner_id'].map(() => '?').join(', ')})`,
        [...model.BOX_FIELDS.map(k => box[k]), req.user.id]
      );
      id = Number(result.insertId);
    } else {
      const sets = [...model.BOX_FIELDS, 'archived'].map(k => `${k} = ?`).join(', ');
      const done = await conn.query(
        `UPDATE cryoem_grid_boxes SET ${sets}, version = version + 1 WHERE id = ? AND version = ?`,
        [...model.BOX_FIELDS.map(k => box[k]), req.body.archived ? 1 : 0, existing.id, Number.isInteger(Number(req.body.version)) ? Number(req.body.version) : -1]
      );
      if (!done.affectedRows) return res.status(409).json(stale);
      id = Number(existing.id);
    }
    await conn.query('DELETE FROM cryoem_grid_box_grids WHERE box_id = ?', [id]);
    for (const g of grids) {
      await conn.query(
        `INSERT INTO cryoem_grid_box_grids (box_id, position, wait_s, blot_s, blot_force, conditions, clipped, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, g.position, g.wait_s, g.blot_s, g.blot_force, g.conditions || null, g.clipped, g.note]
      );
    }
    // the page replaces its whole list with the answer: send every box, not only this one
    return send(req, res, conn, await allRows(conn), existing ? 200 : 201);
  }

  router.post('/gridboxes', write, handle('save the grid box', (req, res, conn) => save(req, res, conn, null)));

  const oneRow = async (conn, id) => (ID.test(String(id))
    ? (await conn.query('SELECT * FROM cryoem_grid_boxes WHERE id = ?', [id]))[0] || null : null);

  router.put('/gridboxes/:id', write, handle('save the grid box', async (req, res, conn) => {
    const existing = await oneRow(conn, req.params.id);
    if (!existing) return res.status(404).json({ error: 'That grid box is not there any more.' });
    if (!mayChange(req.user, existing)) return res.status(403).json({ error: 'Only its owner, its user, its group or an administrator can change this grid box.' });
    return save(req, res, conn, existing);
  }));

  // permanent: the box leaves every experiment that had it (the confirmation is the page's)
  router.delete('/gridboxes/:id', write, handle('delete the grid box', async (req, res, conn) => {
    const existing = await oneRow(conn, req.params.id);
    if (!existing) return res.status(404).json({ error: 'That grid box is not there any more.' });
    if (!mayChange(req.user, existing)) return res.status(403).json({ error: 'Only its owner, its user, its group or an administrator can delete this grid box.' });
    await conn.query('UPDATE cryoem_screenings SET box_id = NULL, box_label = ? WHERE box_id = ?', [existing.number, existing.id]);
    await conn.query('DELETE FROM cryoem_grid_boxes WHERE id = ?', [existing.id]);
    return res.json({ deleted: true });
  }));

  // ---- clearing a box: its grids and sample are disposed of and the box is ready again ----
  // What was in it is kept, read only, in cryoem_grid_box_clearings with the date and who did it.
  // Nothing in Science is deleted, and the box stays where it is in Lab.

  router.post('/gridboxes/:id/clear', write, handle('clear the grid box', async (req, res, conn) => {
    const existing = await oneRow(conn, req.params.id);
    if (!existing) return res.status(404).json({ error: 'That grid box is not there any more.' });
    if (!mayChange(req.user, existing)) return res.status(403).json({ error: 'Only its owner, its user, its group or an administrator can clear this grid box.' });
    const grids = await gridsOf(conn, [Number(existing.id)]);
    const was = model.boxRecord(existing, grids.get(Number(existing.id)) || []);
    const by = (await namesOf(coreApi))(req.user.id) || req.user.username || `user ${req.user.id}`;
    await conn.beginTransaction();
    try {
      const made = await conn.query(
        'INSERT INTO cryoem_grid_box_clearings (box_id, box_number, snapshot, cleared_by, cleared_by_name) VALUES (?, ?, ?, ?, ?)',
        [existing.id, existing.number, JSON.stringify({ ...was, grid_type: model.gridTypeText(was), device_label: model.DEVICE_LABELS[was.device] || '' }), req.user.id, by]
      );
      // the experiments that have used this box so far keep reading it as it was now (this record)
      await conn.query(
        'UPDATE cryoem_experiment_line_boxes SET frozen_clearing_id = ? WHERE box_id = ? AND frozen_clearing_id IS NULL',
        [Number(made.insertId), existing.id]
      );
      // the box is as a new one is, except for its number or name, kind, colour, people and notes
      await conn.query(
        `UPDATE cryoem_grid_boxes SET science_sample_id = NULL, sample_name = '', hole_size = '', spacing = '', mesh = '', grid_make = '',
           grid_make_other = '', grid_metal = '', side = '', glow_polarity = ?, glow_current_ma = ?, glow_time_s = ?, glow_hold_s = ?,
           glow_pressure_mbar = ?, device = 'vitrobot', device_settings = ?, version = version + 1 WHERE id = ?`,
        [model.GLOW_DEFAULTS.glow_polarity, model.GLOW_DEFAULTS.glow_current_ma, model.GLOW_DEFAULTS.glow_time_s, model.GLOW_DEFAULTS.glow_hold_s,
          model.GLOW_DEFAULTS.glow_pressure_mbar, JSON.stringify(model.DEVICE_DEFAULTS.vitrobot), existing.id]
      );
      await conn.query('DELETE FROM cryoem_grid_box_grids WHERE box_id = ?', [existing.id]);
      for (const position of model.POSITIONS) {
        await conn.query(
          'INSERT INTO cryoem_grid_box_grids (box_id, position, wait_s, blot_s, blot_force, conditions, clipped, note) VALUES (?, ?, ?, ?, ?, NULL, ?, ?)',
          [existing.id, position, model.GRID_DEFAULTS.wait_s, model.GRID_DEFAULTS.blot_s, model.GRID_DEFAULTS.blot_force, existing.box_type === 'clipped4' ? 1 : null, '']
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback().catch(() => null);
      throw err;
    }
    return send(req, res, conn, await allRows(conn));
  }));

  // the clearings of one box, newest first: who and when (what was in it is read one at a time)
  router.get('/gridboxes/:id/clearings', view, handle('list the clearings', async (req, res, conn) => {
    if (!ID.test(String(req.params.id))) return res.status(400).json({ error: 'That grid box is not there.' });
    const rows = await conn.query('SELECT id, cleared_by, cleared_by_name, cleared_at FROM cryoem_grid_box_clearings WHERE box_id = ? ORDER BY id DESC LIMIT 500', [req.params.id]);
    res.json(rows.map(r => ({ id: Number(r.id), cleared_by_name: r.cleared_by_name, cleared_at: r.cleared_at })));
  }));

  router.get('/gridboxes/:id/clearings/:clearingId', view, handle('read the clearing', async (req, res, conn) => {
    if (!ID.test(String(req.params.id)) || !ID.test(String(req.params.clearingId))) return res.status(400).json({ error: 'That clearing is not there.' });
    const [row] = await conn.query('SELECT * FROM cryoem_grid_box_clearings WHERE id = ? AND box_id = ?', [req.params.clearingId, req.params.id]);
    if (!row) return res.status(404).json({ error: 'That clearing is not there.' });
    let snapshot = {};
    try { snapshot = JSON.parse(row.snapshot); } catch (e) { snapshot = {}; }
    res.json({ id: Number(row.id), cleared_by_name: row.cleared_by_name, cleared_at: row.cleared_at, box_number: row.box_number, snapshot });
  }));

  // ---- the colour list (Setup tab) ----

  router.get('/gridbox-colours', setup, handle('list the colours', async (req, res, conn) => res.json(await coloursOf(conn))));

  async function saveColour(req, res, conn, existing) {
    const made = model.colourFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    try {
      if (!existing) await conn.query('INSERT INTO cryoem_grid_box_colours (name, colour) VALUES (?, ?)', [made.colour.name, made.colour.colour]);
      else {
        const done = await conn.query(
          'UPDATE cryoem_grid_box_colours SET name = ?, colour = ?, version = version + 1 WHERE id = ? AND version = ?',
          [made.colour.name, made.colour.colour, existing.id, Number.isInteger(Number(req.body.version)) ? Number(req.body.version) : -1]
        );
        if (!done.affectedRows) return res.status(409).json({ error: 'Someone else saved this colour after you opened it. Your text is still here: load the saved one.', code: 'changed' });
      }
    } catch (err) {
      if (err.code === DUPLICATE) return res.status(409).json({ error: 'There is already a colour with that name.' });
      throw err;
    }
    return res.status(existing ? 200 : 201).json(await coloursOf(conn));
  }

  const oneColour = async (conn, id) => (ID.test(String(id))
    ? (await conn.query('SELECT * FROM cryoem_grid_box_colours WHERE id = ?', [id]))[0] || null : null);

  router.post('/gridbox-colours', setupWrite, handle('add the colour', (req, res, conn) => saveColour(req, res, conn, null)));
  router.put('/gridbox-colours/:id', setupWrite, handle('save the colour', async (req, res, conn) => {
    const existing = await oneColour(conn, req.params.id);
    if (!existing) return res.status(404).json({ error: 'That colour is not there any more.' });
    return saveColour(req, res, conn, existing);
  }));
  // its boxes keep everything else and show grey from then on
  router.delete('/gridbox-colours/:id', setupWrite, handle('remove the colour', async (req, res, conn) => {
    const existing = await oneColour(conn, req.params.id);
    if (!existing) return res.status(404).json({ error: 'That colour is not there any more.' });
    await conn.query('UPDATE cryoem_grid_boxes SET colour_id = NULL WHERE colour_id = ?', [existing.id]);
    await conn.query('DELETE FROM cryoem_grid_box_colours WHERE id = ?', [existing.id]);
    return res.json(await coloursOf(conn));
  }));

  // ---- for Lab: the box as people read it ----

  // `number` is the box's number, or its name for a 4 clipped box (`type` 'clipped4'; 'standard' otherwise).
  // `colour` is "#RRGGBB", null when the box has none (Lab draws it grey); `clipped` and
  // `unclipped` are the positions (1 to 4 from the notch) holding a clipped or an unclipped grid,
  // each { position, label }, empty when none, as core's GridBoxDiagram takes them
  async function forLabRows(conn, rows, names, groups) {
    const colours = await conn.query('SELECT id, name, colour FROM cryoem_grid_box_colours');
    const grids = await gridsOf(conn, rows.map(r => Number(r.id)));
    // the positions that hold a grid, as core's drawing takes them: [{ position, label }]
    const placed = (row, clipped) => (grids.get(Number(row.id)) || [])
      .filter(g => g.clipped !== null && !!g.clipped === clipped)
      .sort((a, b) => a.position - b.position)
      .map(g => ({ position: Number(g.position), label: [row.sample_name, g.note].filter(Boolean).join(': ') }));
    const colourOf = id => colours.find(c => Number(c.id) === Number(id)) || null;
    return rows.map(row => {
      const own = row.colour_id === null || row.colour_id === undefined ? null : colourOf(row.colour_id);
      return {
        id: Number(row.id), number: row.number || null, type: row.box_type || 'standard', protein: row.sample_name || null,
        userName: row.user_id ? names(row.user_id) || null : null,
        lab: row.group_id ? groups.get(Number(row.group_id)) || null : null,
        colour: own ? own.colour : null, colour_name: own ? own.name : null,
        clipped: placed(row, true), unclipped: placed(row, false)
      };
    });
  }

  router.get('/external/grid-boxes', forLab, handle('list the grid boxes', async (req, res, conn) => {
    const ids = String(req.query.ids || '').split(',').map(s => s.trim()).filter(Boolean);
    if (ids.some(id => !ID.test(id))) return res.status(400).json({ error: 'ids is a list of grid box numbers' });
    const search = String(req.query.search || '').trim().toLowerCase();
    const rows = ids.length
      ? await conn.query(`SELECT * FROM cryoem_grid_boxes WHERE id IN (${ids.map(() => '?').join(', ')})`, ids)
      : await conn.query('SELECT * FROM cryoem_grid_boxes WHERE archived = 0 ORDER BY id DESC LIMIT ?', [MAX_LIST]);
    const names = await namesOf(coreApi);
    const groups = await groupNames();
    let out = await forLabRows(conn, rows, names, groups);
    if (search) out = out.filter(b => [b.number, b.protein, b.userName, b.lab].some(v => v && String(v).toLowerCase().includes(search)));
    return res.json(out);
  }));

  router.get('/external/grid-boxes/:id', forLab, handle('read the grid box', async (req, res, conn) => {
    const row = await oneRow(conn, req.params.id);
    if (!row) return res.status(404).json({ error: 'That grid box is not there.' });
    const [one] = await forLabRows(conn, [row], await namesOf(coreApi), await groupNames());
    return res.json(one);
  }));

  return router;
};
