// The Storage tab: where the cryo-EM pucks are kept. Lab owns the pucks, the
// shelf and which puck sits in which slot, and the wells of each puck; this
// module keeps NO puck or storage table of its own. It asks Lab for them (as the
// person who asks) and adds what is only known here: each grid box's colour and
// its clipped and unclipped grids, for core's PuckDiagram.
// Core's page access ("storage": read to see, write to change) decides who may.
const express = require('express');
const model = require('../gridboxes/model');
const { namesOf } = require('../forms/access');

const PAGE = 'storage';
const LAB = 'lab';
const TIMEOUT = 10000;
const ID = /^\d{1,15}$/;
const MAX_NAME = 255;
const MAX_SLOTS = 200;

module.exports = function buildStorageRouter(coreApi) {
  const router = express.Router();
  const view = [coreApi.authenticateToken, coreApi.requirePage([PAGE])];
  const write = [...view, express.json()];

  const lab = (req, method, path, opts = {}) =>
    coreApi.callModule(req.headers.authorization, LAB, method, path, { timeoutMs: TIMEOUT, ...opts });

  // Lab's refusal or silence, in words (its own message when it gave one)
  const refused = (res, answer, doing) => {
    if (!answer.status) return res.status(502).json({ error: `Lab did not answer, so ${doing} could not be done. Try again in a moment.` });
    const status = answer.status === 409 ? 409 : (answer.status >= 400 && answer.status < 500 ? answer.status : 502);
    return res.status(status).json({ error: answer.error || `Lab refused to ${doing}.`, code: answer.data && answer.data.code });
  };

  const handle = (name, act) => async (req, res) => {
    let conn;
    try {
      conn = await coreApi.pool.getConnection();
      await act(req, res, conn);
    } catch (err) {
      console.error(`[cryoem] storage, ${name}: ${err.message}`);
      if (!res.headersSent) res.status(500).json({ error: `Failed to ${name}`, message: err.message });
    } finally {
      if (conn) conn.release();
    }
  };

  const text = (value, max) => String(value === null || value === undefined ? '' : value)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

  // the grid boxes in the wells, with what only this module knows
  async function boxesOf(conn, ids) {
    const found = new Map();
    if (!ids.length) return found;
    const marks = ids.map(() => '?').join(', ');
    const rows = await conn.query(`SELECT * FROM cryoem_grid_boxes WHERE id IN (${marks})`, ids);
    const grids = await conn.query(`SELECT * FROM cryoem_grid_box_grids WHERE box_id IN (${marks})`, ids);
    const colours = await conn.query('SELECT id, colour FROM cryoem_grid_box_colours');
    for (const row of rows) {
      const box = model.boxRecord(row, grids.filter(g => Number(g.box_id) === Number(row.id)));
      const own = colours.find(c => Number(c.id) === box.colour_id);
      const held = value => box.grids.filter(g => g.clipped === value).map(g => g.position);
      found.set(box.id, {
        id: box.id, number: box.number, box_type: box.box_type, sample_name: box.sample_name, colour: own ? own.colour : null,
        clipped: held(true), unclipped: held(false)
      });
    }
    return found;
  }

  // Lab's shelves as the page uses them: every well with its box (ours when we know it).
  // `pucks` are all the cryo-EM pucks, the ones in no slot (`loose`) and those in a slot.
  async function shelvesOf(conn, data) {
    const shelves = Array.isArray(data && data.shelves) ? data.shelves : [];
    const loose = Array.isArray(data && data.loose) ? data.loose : [];
    const wellsOf = puck => (Array.isArray(puck && puck.positions) ? puck.positions : []);
    const ids = new Set();
    const all = [...loose];
    for (const shelf of shelves) for (const slot of shelf.slots || []) if (slot.puck) all.push(slot.puck);
    for (const puck of all) for (const w of wellsOf(puck)) if (w && ID.test(String(w.boxId))) ids.add(Number(w.boxId));
    const boxes = await boxesOf(conn, [...ids]);
    // a puck is known by its number only, as it was entered in Lab
    const numberOf = puck => String(puck.number || '');
    const puckOf = puck => ({
      id: puck.id, number: numberOf(puck), kind: puck.kind || 'mitegen-gen2-cryoem',
      // Lab's status of the puck: "in_use" is a puck that is checked out, which cannot be put in a slot
      status: String(puck.status || ''), checked_out: puck.status === 'in_use',
      barcode: puck.barcode === null || puck.barcode === undefined ? '' : String(puck.barcode),
      notes: puck.notes === null || puck.notes === undefined ? '' : String(puck.notes),
      version: puck.version === undefined ? null : puck.version,
      positions: wellsOf(puck).map(w => {
        const own = boxes.get(Number(w.boxId));
        return {
          position: Number(w.position), box_id: w.boxId === null || w.boxId === undefined ? null : Number(w.boxId),
          own: !!own,
          number: own ? own.number : (w.boxNumber || ''), box_type: own ? own.box_type : 'standard', sample_name: own ? own.sample_name : '',
          colour: own ? own.colour : null, clipped: own ? own.clipped : [], unclipped: own ? own.unclipped : []
        };
      })
    });
    return {
      pucks: all.map(p => ({ id: p.id, number: numberOf(p), loose: loose.includes(p), checked_out: p.status === 'in_use' }))
        .sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' })),
      shelves: shelves.map(shelf => ({
        id: shelf.id, name: shelf.name || '',
        slots: (shelf.slots || []).map(slot => ({ slot: Number(slot.slot), puck: slot.puck ? puckOf(slot.puck) : null }))
          .sort((a, b) => a.slot - b.slot)
      })),
      loose: loose.map(puckOf).sort((a, b) => a.number.localeCompare(b.number, undefined, { numeric: true, sensitivity: 'base' }))
    };
  }

  router.get('/storage', view, handle('read the storage', async (req, res, conn) => {
    const answer = await lab(req, 'GET', '/external/cryoem-storage');
    if (!answer.ok) return refused(res, answer, 'the storage could be read');
    return res.json(await shelvesOf(conn, answer.data));
  }));

  // a shelf's name and number of slots, for a new shelf and for changing one (Lab keeps the shelves)
  function shelfBody(req, res) {
    const body = req.body || {};
    const name = text(body.name, MAX_NAME);
    const slots = Number(body.slots);
    if (!name) { res.status(400).json({ error: 'Give the shelf a name.' }); return null; }
    if (!Number.isInteger(slots) || slots < 1 || slots > MAX_SLOTS) {
      res.status(400).json({ error: `The number of slots is 1 to ${MAX_SLOTS}.` });
      return null;
    }
    return { name, capacity: slots };
  }

  router.post('/storage/shelves', write, handle('add the shelf', async (req, res) => {
    const made = shelfBody(req, res);
    if (!made) return null;
    const answer = await lab(req, 'POST', '/external/cryoem-storage/shelves', { body: made });
    if (!answer.ok) return refused(res, answer, 'the shelf could be added');
    // Lab answers with the new shelf only; the page reads the whole list again
    return res.status(201).json({ saved: true, shelf_id: answer.data ? answer.data.id : null });
  }));

  // fewer slots than the pucks in it need: Lab refuses and says so
  router.put('/storage/shelves/:id', write, handle('save the shelf', async (req, res) => {
    if (!ID.test(String(req.params.id))) return res.status(400).json({ error: 'That shelf is not there.' });
    const made = shelfBody(req, res);
    if (!made) return null;
    const answer = await lab(req, 'PUT', `/external/cryoem-storage/shelves/${Number(req.params.id)}`, { body: made });
    if (!answer.ok) return refused(res, answer, 'the shelf could be saved');
    return res.json({ saved: true });
  }));

  // a puck into a slot of a shelf, or the slot emptied (puck_id null)
  router.put('/storage/slots', write, handle('save the slot', async (req, res, conn) => {
    const body = req.body || {};
    const puckId = body.puck_id === null || body.puck_id === undefined || body.puck_id === '' ? null : body.puck_id;
    if (!ID.test(String(body.shelf_id)) || !ID.test(String(body.slot)) || (puckId !== null && !ID.test(String(puckId)))) {
      return res.status(400).json({ error: 'Choose the slot and the puck from the lists.' });
    }
    const answer = await lab(req, 'PUT', '/external/cryoem-storage/slots', {
      body: { shelfId: Number(body.shelf_id), slot: Number(body.slot), puckId: puckId === null ? null : Number(puckId) }
    });
    if (!answer.ok) return refused(res, answer, 'the puck could be put in the slot');
    return res.json(await shelvesOf(conn, answer.data));
  }));

  // the grid boxes that can be put in a well: not archived, each with what the picture of a box needs;
  // the page keeps those already in a well out of the pool
  router.get('/storage/box-choices', view, handle('list the grid boxes', async (req, res, conn) => {
    const rows = await conn.query('SELECT id FROM cryoem_grid_boxes WHERE archived = 0 ORDER BY id DESC LIMIT 2000');
    const found = await boxesOf(conn, rows.map(r => Number(r.id)));
    res.json(rows.map(r => found.get(Number(r.id))).filter(Boolean).map(b => ({
      id: b.id, number: b.number, box_type: b.box_type, sample_name: b.sample_name, colour: b.colour, clipped: b.clipped, unclipped: b.unclipped
    })));
  }));

  // a grid box into a well of a puck, or the well emptied (box_id null); Lab says when it cannot
  router.put('/storage/pucks/:id/wells/:position', write, handle('save the well', async (req, res, conn) => {
    const body = req.body || {};
    const boxId = body.box_id === null || body.box_id === undefined || body.box_id === '' ? null : body.box_id;
    if (!ID.test(String(req.params.id)) || !ID.test(String(req.params.position)) || (boxId !== null && !ID.test(String(boxId)))) {
      return res.status(400).json({ error: 'Choose the well and the grid box from the lists.' });
    }
    if (boxId !== null && !(await conn.query('SELECT id FROM cryoem_grid_boxes WHERE id = ?', [boxId])).length) {
      return res.status(400).json({ error: 'That grid box is not there any more.' });
    }
    // the puck's version as the page read it: Lab refuses (409, "changed") when the puck was changed since
    const version = body.version === null || body.version === undefined || body.version === '' ? undefined : body.version;
    const answer = await lab(req, 'PUT', `/external/cryoem-pucks/${Number(req.params.id)}/positions/${Number(req.params.position)}`, {
      body: { boxId: boxId === null ? null : Number(boxId), ...(version === undefined ? {} : { version }) }
    });
    if (!answer.ok) return refused(res, answer, 'the grid box could be put in the well');
    // Lab answers with the puck; its new version is for the next write, the page reads the list again
    return res.json({ saved: true, version: answer.data && answer.data.version !== undefined ? answer.data.version : null });
  }));

  // the puck's own fields (number, barcode, kind, status, notes), saved by Lab, which keeps the pucks and says when it refuses
  // (a stale version: 409 "changed"; a barcode in use; a kind with fewer wells than the boxes in it)
  router.put('/storage/pucks/:id', write, handle('save the puck', async (req, res) => {
    if (!ID.test(String(req.params.id))) return res.status(400).json({ error: 'That puck is not there.' });
    const body = req.body || {};
    const number = String(body.number === null || body.number === undefined ? '' : body.number).trim();
    if (!number) return res.status(400).json({ error: 'Give the puck its number.' });
    const version = body.version === null || body.version === undefined || body.version === '' ? undefined : body.version;
    const answer = await lab(req, 'PUT', `/external/cryoem-pucks/${Number(req.params.id)}`, {
      body: {
        number,
        barcode: body.barcode === null || body.barcode === undefined ? '' : String(body.barcode).trim(),
        kind: body.kind,
        status: body.status,
        notes: body.notes === null || body.notes === undefined ? '' : String(body.notes),
        ...(version === undefined ? {} : { version })
      }
    });
    if (!answer.ok) return refused(res, answer, 'the puck could be saved');
    return res.json({ saved: true, version: answer.data && answer.data.version !== undefined ? answer.data.version : null });
  }));

  // Clear a puck: every grid box in its wells goes back to the pool (the wells are emptied through Lab, one by one,
  // each with the puck's newest version); the boxes keep their grids and samples. What came out of which place is
  // logged with the date and the person, also when a well was refused part way (what did come out is logged).
  router.post('/storage/pucks/:id/clear', write, handle('clear the puck', async (req, res, conn) => {
    if (!ID.test(String(req.params.id))) return res.status(400).json({ error: 'That puck is not there.' });
    const id = Number(req.params.id);
    // the puck is read from the same Lab listing the page itself shows (the one read of Lab that is known to answer)
    const read = await lab(req, 'GET', '/external/cryoem-storage');
    if (!read.ok) return refused(res, read, 'the puck could be read');
    const listing = read.data || {};
    const every = [...(Array.isArray(listing.loose) ? listing.loose : [])];
    for (const shelf of Array.isArray(listing.shelves) ? listing.shelves : []) for (const slot of shelf.slots || []) if (slot.puck) every.push(slot.puck);
    const puck = every.find(p => p && Number(p.id) === id);
    if (!puck) return res.status(404).json({ error: 'That puck is not there any more.' });
    const filled = (Array.isArray(puck.positions) ? puck.positions : []).filter(w => w && ID.test(String(w.boxId)));
    let version = puck.version === undefined ? null : puck.version;
    const removed = [];
    let failure = null;
    for (const w of filled) {
      const answer = await lab(req, 'PUT', `/external/cryoem-pucks/${id}/positions/${Number(w.position)}`, {
        body: { boxId: null, ...(version === null ? {} : { version }) }
      });
      if (!answer.ok) { failure = answer; break; }
      if (answer.data && answer.data.version !== undefined) version = answer.data.version;
      removed.push({ position: Number(w.position), box_id: Number(w.boxId), box_number: String(w.boxNumber || '') });
    }
    if (removed.length) {
      const by = (await namesOf(coreApi))(req.user.id) || req.user.username || `user ${req.user.id}`;
      await conn.query(
        'INSERT INTO cryoem_puck_clearings (puck_id, puck_number, removed, cleared_by, cleared_by_name) VALUES (?, ?, ?, ?, ?)',
        [id, String(puck.number || ''), JSON.stringify(removed), req.user.id, by]
      );
    }
    if (failure) return refused(res, failure, 'every grid box could be taken out');
    return res.json({ saved: true, removed: removed.length });
  }));

  // the clearings of one puck, newest first
  router.get('/storage/pucks/:id/clearings', view, handle('list the puck clearings', async (req, res, conn) => {
    if (!ID.test(String(req.params.id))) return res.status(400).json({ error: 'That puck is not there.' });
    const rows = await conn.query('SELECT * FROM cryoem_puck_clearings WHERE puck_id = ? ORDER BY id DESC LIMIT 200', [Number(req.params.id)]);
    res.json(rows.map(r => {
      let removed = [];
      try { removed = JSON.parse(r.removed); } catch (e) { removed = []; }
      return { id: Number(r.id), cleared_by_name: r.cleared_by_name, cleared_at: r.cleared_at, removed };
    }));
  }));

  return router;
};
