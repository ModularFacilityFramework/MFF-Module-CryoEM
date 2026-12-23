// The grid boxes of an experiment's samples. A box is made on the Grid boxes
// page; here a sample's line says which boxes it used, and the line shows the
// boxes' values in the words of the grid preparation (the Methods text and the
// forms read them from there). The line's old free-text grid values stay as they
// were, shown as earlier values until boxes are chosen.
const gridModel = require('../gridboxes/model');

const ID = /^\d{1,15}$/;
const MAX_BOXES = 12;
const GRID_KEYS = ['grid_type', 'glow_discharge', 'device', 'blot_time', 'blot_force', 'humidity', 'temperature'];

// -> line id => [box record], for the lines of one experiment
async function boxesOfLines(conn, experimentId) {
  const links = await conn.query(
    `SELECT lb.line_id, lb.frozen_clearing_id, b.* FROM cryoem_experiment_line_boxes lb
       JOIN cryoem_experiment_lines l ON l.id = lb.line_id
       JOIN cryoem_grid_boxes b ON b.id = lb.box_id
      WHERE l.experiment_id = ? ORDER BY b.number, b.id`,
    [experimentId]
  );
  const ids = [...new Set(links.map(r => Number(r.id)))];
  const grids = ids.length
    ? await conn.query(`SELECT * FROM cryoem_grid_box_grids WHERE box_id IN (${ids.map(() => '?').join(', ')})`, ids)
    : [];
  const colours = await conn.query('SELECT id, colour FROM cryoem_grid_box_colours');
  // a box cleared after the line used it is read as it was at that clearing (its record), not as the emptied box
  const frozenIds = [...new Set(links.map(r => r.frozen_clearing_id).filter(v => v !== null && v !== undefined).map(Number))];
  const frozen = new Map();
  if (frozenIds.length) {
    const rows = await conn.query(`SELECT id, snapshot FROM cryoem_grid_box_clearings WHERE id IN (${frozenIds.map(() => '?').join(', ')})`, frozenIds);
    for (const r of rows) {
      try { frozen.set(Number(r.id), JSON.parse(r.snapshot)); } catch (err) { console.warn(`[cryoem] clearing ${r.id} not read: ${err.message}`); }
    }
  }
  const by = new Map();
  for (const row of links) {
    const kept = row.frozen_clearing_id === null || row.frozen_clearing_id === undefined ? null : frozen.get(Number(row.frozen_clearing_id));
    const live = gridModel.boxRecord(row, grids.filter(g => Number(g.box_id) === Number(row.id)));
    const box = kept ? { ...kept, id: live.id, archived: live.archived, colour_id: live.colour_id, box_type: live.box_type } : live;
    const own = colours.find(c => Number(c.id) === box.colour_id);
    box.colour = own ? own.colour : null;
    if (!by.has(Number(row.line_id))) by.set(Number(row.line_id), []);
    by.get(Number(row.line_id)).push(box);
  }
  return by;
}

// puts the boxes and their values on each made line: `made[key]` is what the
// boxes say, else what was typed before boxes; `earlier` the typed values
function addBoxes(lines, rows, by) {
  lines.forEach((made, i) => {
    const boxes = by.get(Number(made.id)) || [];
    const facts = boxes.length ? gridModel.factsOfBoxes(boxes) : {};
    made.boxes = boxes.map(b => ({
      id: b.id, number: b.number, box_type: b.box_type, grid_type: gridModel.gridTypeText(b), device: gridModel.DEVICE_LABELS[b.device] || '',
      sample_name: b.sample_name, colour: b.colour, archived: b.archived, grids: b.grids.map(g => ({ position: g.position, clipped: g.clipped, note: g.note }))
    }));
    made.earlier = {};
    for (const key of GRID_KEYS) {
      const typed = rows[i][key] || '';
      if (typed) made.earlier[key] = typed;
      made[key] = facts[key] || typed;
    }
  });
}

function addBoxRoutes(router, { manage, view, handle, oneRow, touch, sendExperiment, coreApi }) {
  async function lineOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_experiment_lines', req.params.lineId);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }

  // the boxes that can be put on a line: not archived (those the line has already stay)
  router.get('/experiments/:id/box-choices', view, handle('list the grid boxes', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return res.status(404).json({ error: 'That experiment is not there any more.' });
    const rows = await conn.query('SELECT id, number, user_id, science_sample_id AS sample_id, sample_name, hole_size, spacing, mesh, grid_make, grid_make_other, grid_metal, archived, box_type FROM cryoem_grid_boxes ORDER BY id DESC LIMIT 5000');
    let names = () => '';
    try {
      const users = await coreApi.listUsers();
      const byId = new Map(users.map(u => [Number(u.id), [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username || '']));
      names = id => byId.get(Number(id)) || '';
    } catch (err) {
      console.warn(`[cryoem] user names not read: ${err.message}`);
    }
    res.json(rows.map(r => ({
      id: Number(r.id), number: r.number, sample_id: r.sample_id === null ? null : Number(r.sample_id), sample_name: r.sample_name,
      user_name: r.user_id ? names(r.user_id) : '', box_type: r.box_type || 'standard', archived: !!r.archived, grid_type: gridModel.gridTypeText(r)
    })));
  }));

  // the boxes a sample used, exactly these
  router.put('/experiments/:id/lines/:lineId/boxes', manage, handle('save the grid boxes', async (req, res, conn) => {
    const line = await lineOf(conn, req);
    if (!line) return res.status(404).json({ error: 'That sample is not in this experiment any more.' });
    const given = Array.isArray((req.body || {}).box_ids) ? req.body.box_ids : [];
    const ids = [...new Set(given.map(Number))];
    if (ids.length > MAX_BOXES || ids.some(id => !Number.isInteger(id) || id <= 0)) return res.status(400).json({ error: 'Choose the grid boxes from the list.' });
    if (ids.length) {
      const found = await conn.query(`SELECT id FROM cryoem_grid_boxes WHERE id IN (${ids.map(() => '?').join(', ')})`, ids);
      if (found.length !== ids.length) return res.status(400).json({ error: 'One of these grid boxes is not there any more.' });
    }
    // a box the line already had keeps what it read at a clearing; a box put on now is read as it is now
    const before = new Map((await conn.query('SELECT box_id, frozen_clearing_id FROM cryoem_experiment_line_boxes WHERE line_id = ?', [line.id]))
      .map(r => [Number(r.box_id), r.frozen_clearing_id]));
    await conn.query('DELETE FROM cryoem_experiment_line_boxes WHERE line_id = ?', [line.id]);
    for (const id of ids) {
      await conn.query('INSERT INTO cryoem_experiment_line_boxes (line_id, box_id, frozen_clearing_id) VALUES (?, ?, ?)',
        [line.id, id, before.has(id) && before.get(id) !== undefined ? before.get(id) : null]);
    }
    await conn.query('UPDATE cryoem_experiment_lines SET version = version + 1 WHERE id = ?', [line.id]);
    await touch(conn, line.experiment_id);
    return sendExperiment(req, res, conn, line.experiment_id);
  }));
}

module.exports = { addBoxRoutes, boxesOfLines, addBoxes, GRID_KEYS, ID };
