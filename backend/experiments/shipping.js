// The Shipping part of an experiment: its parcels and dewars, and which sample
// is in which puck and slot. Added to the Experiments routes.
const model = require('./model');

const shipmentsOf = async (conn, experimentId) => (await conn.query(
  'SELECT * FROM cryoem_experiment_shipments WHERE experiment_id = ? ORDER BY id', [experimentId]
)).map(row => ({ ...row, notes: row.notes || '' }));

function addShippingRoutes(router, { manage, handle, oneRow, insert, update, touch, stale, sendExperiment }) {
  const noExperiment = res => res.status(404).json({ error: 'That experiment is not there any more.' });
  const noShipment = res => res.status(404).json({ error: 'That parcel or dewar is not on this experiment any more.' });
  async function shipmentOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_experiment_shipments', req.params.shipmentId);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }

  router.post('/experiments/:id/shipments', manage, handle('add the parcel', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const made = model.shipmentFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    await insert(conn, 'cryoem_experiment_shipments', model.SHIPMENT_FIELDS, made.shipment, { experiment_id: experiment.id });
    await touch(conn, experiment.id);
    return sendExperiment(req, res, conn, experiment.id, 201);
  }));

  router.put('/experiments/:id/shipments/:shipmentId', manage, handle('save the parcel', async (req, res, conn) => {
    const existing = await shipmentOf(conn, req);
    if (!existing) return noShipment(res);
    const made = model.shipmentFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    if (!await update(conn, 'cryoem_experiment_shipments', model.SHIPMENT_FIELDS, made.shipment, existing.id, Number(req.body.version))) {
      return res.status(409).json(stale('parcel'));
    }
    await touch(conn, existing.experiment_id);
    return sendExperiment(req, res, conn, existing.experiment_id);
  }));

  // the samples in it are no longer anywhere
  router.delete('/experiments/:id/shipments/:shipmentId', manage, handle('remove the parcel', async (req, res, conn) => {
    const existing = await shipmentOf(conn, req);
    if (!existing) return noShipment(res);
    await conn.query("UPDATE cryoem_experiment_lines SET shipment_id = NULL, puck = '', slot = '' WHERE shipment_id = ?", [existing.id]);
    await conn.query('DELETE FROM cryoem_experiment_shipments WHERE id = ?', [existing.id]);
    await touch(conn, existing.experiment_id);
    return sendExperiment(req, res, conn, existing.experiment_id);
  }));

  // { places: [{ line_id, shipment_id, puck, slot }] }: all of them or none.
  // A line's version is left alone, so unsaved grid preparation stays savable
  router.put('/experiments/:id/places', manage, handle('save the places', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const given = Array.isArray((req.body || {}).places) ? req.body.places : [];
    if (!given.length || given.length > 1000) return res.status(400).json({ error: 'There is nothing to save.' });
    const lines = (await conn.query('SELECT id FROM cryoem_experiment_lines WHERE experiment_id = ?', [experiment.id])).map(r => r.id);
    const known = (await shipmentsOf(conn, experiment.id)).map(s => s.id);
    const wanted = [];
    for (const entry of given) {
      const made = model.placeFrom(entry);
      if (made.error) return res.status(400).json({ error: made.error });
      const lineId = Number(entry.line_id);
      if (!lines.includes(lineId)) return res.status(404).json({ error: 'One of these samples is not in this experiment any more.' });
      if (made.place.shipment_id !== null && !known.includes(made.place.shipment_id)) return noShipment(res);
      wanted.push([made.place.shipment_id, made.place.puck, made.place.slot, lineId]);
    }
    for (const values of wanted) {
      await conn.query('UPDATE cryoem_experiment_lines SET shipment_id = ?, puck = ?, slot = ? WHERE id = ?', values);
    }
    await touch(conn, experiment.id);
    return sendExperiment(req, res, conn, experiment.id);
  }));
}

module.exports = { addShippingRoutes, shipmentsOf };
