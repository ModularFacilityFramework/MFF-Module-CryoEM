// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see docs/MFF-Core_module-core-api.md
// for the full coreApi contract. This file is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const createPool = require('./config/database');
const buildSampleRouter = require('./routes/sampleRoutes');
const buildProposalRouter = require('./routes/proposalRoutes');
const buildFormRouter = require('./routes/formRoutes');
const buildTemControlRouter = require('./routes/temcontrolRoutes');
const buildCryosparcRouter = require('./routes/cryosparcRoutes');
const buildRawdataRouter = require('./routes/rawdataRoutes');
const buildFolderRouter = require('./routes/folderRoutes');
const buildEpuRouter = require('./routes/epuRoutes');
const buildExperimentRouter = require('./routes/experimentRoutes');
const buildGridBoxRouter = require('./routes/gridBoxRoutes');
const { buildClassifyRouter } = require('./routes/classifyRoutes');
const { usernameChange } = require('./utils/usernameChange');
const { stopWithServer } = require('./cryosparc/runWorker');
const { startTraining } = require('./training/start');
const { registerDailyReport } = require('./report/daily');
const { setCoreDates } = require('./utils/dates');
const { startMoving } = require('./samples/move');

module.exports = function register(coreApi) {
  stopWithServer(coreApi);
  setCoreDates(coreApi.dates);
  const moduleApi = { ...coreApi, pool: createPool(coreApi) };
  const router = express.Router();
  router.use(buildSampleRouter(moduleApi));
  router.use(buildProposalRouter(moduleApi));
  router.use(buildFormRouter(moduleApi));
  router.use(buildTemControlRouter(moduleApi));
  const cryosparcRouter = buildCryosparcRouter(moduleApi);
  router.use(cryosparcRouter);
  const rawdataRouter = buildRawdataRouter(moduleApi, { tab: cryosparcRouter.tab });
  router.use(rawdataRouter);
  router.use(buildFolderRouter(moduleApi));
  router.use(buildEpuRouter(moduleApi));
  router.use(buildGridBoxRouter(moduleApi));
  router.use(buildExperimentRouter(moduleApi, { raw: rawdataRouter.data }));
  // training examples for the AI module's bank, sent in the background
  const training = startTraining(moduleApi);
  router.use(buildClassifyRouter(moduleApi, {
    datasets: rawdataRouter.data.records, counts: rawdataRouter.data.counts, noteEditor: training.noteActor
  }));
  if (coreApi.onUsernameChange) coreApi.onUsernameChange(usernameChange(coreApi));
  // the old samples go to Science, the one place for samples (in the background, repeated until all are there)
  startMoving(moduleApi, moduleApi.pool);
  // this module's part of MFF's daily report (core 0.1.379 and later)
  registerDailyReport(moduleApi);
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
