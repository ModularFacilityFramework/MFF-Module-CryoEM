// "Fill from a dataset" of a session report: the datasets of the Raw data tab,
// and what one dataset's own files say as values of the report's data table.
// Read only. Both rights are needed: Forms, and Raw data (it is dataset records
// and files that are read).
//
//   GET /report-prefill/datasets
//   GET /report-prefill?dataset=<id>
const { readConfig } = require('../cryosparc/config');
const { fieldsOf } = require('../rawdata/fields');
const { fromEvidence } = require('../forms/reportPrefill');
const { PAGE } = require('../forms/access');

//   need            rawdataRoutes' page guard      view   the Raw data page keys
//   datasetEvidence exportRoutes' read of one dataset
//   records         async () -> every dataset MFF lists
function addReportPrefillRoutes(router, { coreApi, need, view, directUserOnly, handle, toId, datasetEvidence, records }) {
  const may = [coreApi.authenticateToken, need([PAGE]), need(view), directUserOnly];

  router.get('/report-prefill/datasets', may, handle('report datasets', async (req, res) => {
    const today = new Date().toISOString().slice(0, 10);
    res.json((await records()).map(dataset => {
      const shown = fieldsOf(dataset, today);
      return { id: dataset.id, name: dataset.name, sample: shown.sample, place: shown.place, date: shown.date };
    }));
  }));

  router.get('/report-prefill', may, handle('report prefill', async (req, res) => {
    const id = toId(req.query.dataset);
    if (!id) return res.status(400).json({ error: 'Choose a dataset.' });
    const found = await datasetEvidence(id);
    if (found.status !== 200) return res.status(found.status).json(found.json);
    const { dataset, evidence, problems } = found.json;
    return res.json({
      dataset,
      ...fromEvidence(evidence, { movies: found.movies }, readConfig(coreApi).microscopes),
      problems
    });
  }));
}

module.exports = { addReportPrefillRoutes };
