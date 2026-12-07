// Module entry point. mff-core's auto-loader (App_backend/src/core/services/moduleLoader.js)
// requires this file and calls register(coreApi) once at startup - see docs/MFF-Core_module-core-api.md
// for the full coreApi contract. This file is the ONLY place this module talks to core.
const express = require('express');
const manifest = require('../module.manifest.json');
const createPool = require('./config/database');
const buildPageAccessRouter = require('./routes/pageAccessRoutes');
const buildSampleRouter = require('./routes/sampleRoutes');
const buildProposalRouter = require('./routes/proposalRoutes');
const buildFormRouter = require('./routes/formRoutes');
const buildTemControlRouter = require('./routes/temcontrolRoutes');
const buildCryosparcRouter = require('./routes/cryosparcRoutes');
const buildRawdataRouter = require('./routes/rawdataRoutes');
const buildFolderRouter = require('./routes/folderRoutes');
const buildEpuRouter = require('./routes/epuRoutes');
const buildExperimentRouter = require('./routes/experimentRoutes');

module.exports = function register(coreApi) {
  const moduleApi = { ...coreApi, pool: createPool(coreApi) };
  const router = express.Router();
  router.use(buildPageAccessRouter(moduleApi));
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
  router.use(buildExperimentRouter(moduleApi, { raw: rawdataRouter.data }));
  return {
    router,
    moduleId: manifest.id,
    label: manifest.label,
    version: manifest.version
  };
};
