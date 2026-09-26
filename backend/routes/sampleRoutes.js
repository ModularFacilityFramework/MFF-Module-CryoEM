// Sample intake: any authenticated user can list/create/edit - this is a
// scientist recording their own submission, not a staff-only action (unlike
// exampleRoutes.js's POST /things demo). Everything this module needs from
// core comes through coreApi - see docs/MFF-Core_module-core-api.md.
const express = require('express');
const { computeNomenclature } = require('../utils/nomenclature');

async function fetchComponentsBySampleId(conn, sampleIds) {
  if (sampleIds.length === 0) return new Map();
  const placeholders = sampleIds.map(() => '?').join(', ');
  const rows = await conn.query(
    `SELECT id, sample_id, component_type, name, function_description, kda, sequence, copies, sort_order
     FROM cryoem_sample_components WHERE sample_id IN (${placeholders}) ORDER BY sample_id, sort_order`,
    sampleIds
  );
  const bySample = new Map();
  for (const row of rows) {
    if (!bySample.has(row.sample_id)) bySample.set(row.sample_id, []);
    bySample.get(row.sample_id).push(row);
  }
  return bySample;
}

function serializeSample(sample, components) {
  const nomenclature = computeNomenclature(components);
  return {
    ...sample,
    components,
    composition_summary: nomenclature.compositionSummary,
    stoichiometry_code: nomenclature.stoichiometryCode,
    nomenclature_term: nomenclature.term,
    nomenclature: sample.nomenclature_override || nomenclature.term
  };
}

async function replaceComponents(conn, sampleId, components) {
  await conn.query('DELETE FROM cryoem_sample_components WHERE sample_id = ?', [sampleId]);
  for (let i = 0; i < components.length; i++) {
    const c = components[i];
    if (!['dna', 'rna', 'protein'].includes(c.component_type)) continue;
    if (!c.name) continue;
    await conn.query(
      `INSERT INTO cryoem_sample_components
       (sample_id, component_type, name, function_description, kda, sequence, copies, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        sampleId, c.component_type, c.name, c.function_description || null,
        c.kda || null, c.sequence || null, c.copies || 1, i
      ]
    );
  }
}

function sampleFieldsFromBody(body) {
  return {
    acronym: body.acronym,
    assembly_size_angstrom: body.assembly_size_angstrom || null,
    symmetry: body.symmetry || null,
    nomenclature_override: body.nomenclature_override || null,
    buffer_description: body.buffer_description || null,
    ph: body.ph || null,
    quantity_amount: body.quantity_amount || null,
    quantity_unit: body.quantity_unit || 'µL',
    concentration_amount: body.concentration_amount || null,
    concentration_unit: body.concentration_unit || 'mg/mL',
    leftover_disposition: body.leftover_disposition || null,
    leftover_notes: body.leftover_notes || null,
    scientific_question: body.scientific_question || null,
    tundra_expectation: body.tundra_expectation || null
  };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();

  // GET /api/cryoem/samples - any authenticated user, full list
  router.get('/samples', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const samples = await conn.query('SELECT * FROM cryoem_samples ORDER BY created_at DESC');
      const componentsBySample = await fetchComponentsBySampleId(conn, samples.map(s => s.id));
      res.json(samples.map(s => serializeSample(s, componentsBySample.get(s.id) || [])));
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch samples', message: err.message });
    } finally {
      conn.release();
    }
  });

  // POST /api/cryoem/samples - any authenticated user
  router.post('/samples', coreApi.authenticateToken, async (req, res) => {
    const fields = sampleFieldsFromBody(req.body);
    if (!fields.acronym) return res.status(400).json({ error: 'acronym is required' });
    const components = Array.isArray(req.body.components) ? req.body.components : [];

    const conn = await coreApi.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await conn.query(
        `INSERT INTO cryoem_samples
         (acronym, assembly_size_angstrom, symmetry, nomenclature_override, buffer_description, ph,
          quantity_amount, quantity_unit, concentration_amount, concentration_unit,
          leftover_disposition, leftover_notes, scientific_question, tundra_expectation, owner_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          fields.acronym, fields.assembly_size_angstrom, fields.symmetry, fields.nomenclature_override,
          fields.buffer_description, fields.ph, fields.quantity_amount, fields.quantity_unit,
          fields.concentration_amount, fields.concentration_unit, fields.leftover_disposition,
          fields.leftover_notes, fields.scientific_question, fields.tundra_expectation, req.user.id
        ]
      );
      const sampleId = result.insertId;
      await replaceComponents(conn, sampleId, components);
      await conn.commit();

      const [sample] = await conn.query('SELECT * FROM cryoem_samples WHERE id = ?', [sampleId]);
      const savedComponents = await conn.query(
        `SELECT id, sample_id, component_type, name, function_description, kda, sequence, copies, sort_order
         FROM cryoem_sample_components WHERE sample_id = ? ORDER BY sort_order`,
        [sampleId]
      );
      res.status(201).json(serializeSample(sample, savedComponents));
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ error: 'Failed to create sample', message: err.message });
    } finally {
      conn.release();
    }
  });

  // PUT /api/cryoem/samples/:id - any authenticated user
  router.put('/samples/:id', coreApi.authenticateToken, async (req, res) => {
    const fields = sampleFieldsFromBody(req.body);
    if (!fields.acronym) return res.status(400).json({ error: 'acronym is required' });
    const components = Array.isArray(req.body.components) ? req.body.components : [];
    const sampleId = req.params.id;

    const conn = await coreApi.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await conn.query(
        `UPDATE cryoem_samples SET
           acronym = ?, assembly_size_angstrom = ?, symmetry = ?, nomenclature_override = ?,
           buffer_description = ?, ph = ?, quantity_amount = ?, quantity_unit = ?,
           concentration_amount = ?, concentration_unit = ?, leftover_disposition = ?,
           leftover_notes = ?, scientific_question = ?, tundra_expectation = ?
         WHERE id = ?`,
        [
          fields.acronym, fields.assembly_size_angstrom, fields.symmetry, fields.nomenclature_override,
          fields.buffer_description, fields.ph, fields.quantity_amount, fields.quantity_unit,
          fields.concentration_amount, fields.concentration_unit, fields.leftover_disposition,
          fields.leftover_notes, fields.scientific_question, fields.tundra_expectation, sampleId
        ]
      );
      if (result.affectedRows === 0) {
        await conn.rollback();
        return res.status(404).json({ error: 'Sample not found' });
      }
      await replaceComponents(conn, sampleId, components);
      await conn.commit();

      const [sample] = await conn.query('SELECT * FROM cryoem_samples WHERE id = ?', [sampleId]);
      const savedComponents = await conn.query(
        `SELECT id, sample_id, component_type, name, function_description, kda, sequence, copies, sort_order
         FROM cryoem_sample_components WHERE sample_id = ? ORDER BY sort_order`,
        [sampleId]
      );
      res.json(serializeSample(sample, savedComponents));
    } catch (err) {
      await conn.rollback();
      res.status(500).json({ error: 'Failed to update sample', message: err.message });
    } finally {
      conn.release();
    }
  });

  return router;
};
