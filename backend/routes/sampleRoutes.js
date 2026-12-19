// Samples are kept in Science, the one place for sample information; they are
// made and changed there. This module only reads them (as the person: Science's
// project access decides what they see), for the forms: "fill from a sample" on
// the sample proposal, with the composition and nomenclature worked out from the
// components as they always were.
const express = require('express');
const { computeNomenclature } = require('../utils/nomenclature');
const { createScience } = require('../samples/science');

function serializeSample(sample) {
  const nomenclature = computeNomenclature(sample.components);
  return {
    ...sample,
    composition_summary: nomenclature.compositionSummary,
    stoichiometry_code: nomenclature.stoichiometryCode,
    nomenclature_term: nomenclature.term,
    nomenclature: sample.nomenclature_override || nomenclature.term
  };
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const science = createScience(coreApi);
  const read = [coreApi.authenticateToken, coreApi.requirePage(['forms'])];

  // GET /api/cryoem/samples - every sample the caller may see, from Science
  router.get('/samples', read, async (req, res) => {
    try {
      const answer = await science.list(req.user);
      if (!answer.ok) return res.status(answer.status === 0 ? 503 : 502).json({ error: answer.error });
      return res.json(answer.samples.map(serializeSample));
    } catch (err) {
      console.error(`[cryoem] samples from Science: ${err.message}`);
      return res.status(500).json({ error: 'Failed to fetch samples', message: err.message });
    }
  });

  return router;
};
