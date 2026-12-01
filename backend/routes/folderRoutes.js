// The folders to choose from when "Add folder" is used, on the cryoSPARC or the
// Raw data tab: core's browser of the server's folders, for a user who may add
// folders on either.
const express = require('express');
const { addBrowserRoute } = require('../folders/browser');

const MANAGE = ['cryosparc_manage', 'rawdata_manage', 'epu_run'];

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  addBrowserRoute(router, coreApi, MANAGE);
  return router;
};
