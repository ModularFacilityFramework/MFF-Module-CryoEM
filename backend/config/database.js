const mariadb = require('mariadb');

// Own database, own credentials - read via coreApi.getModuleConfig() (see
// docs/MFF-Core_module-core-api.md), which resolves to MODULE_CRYOEM_DB_*
// in core's one App_backend/.env. This module never reads or writes a
// .env of its own, in production or in the dev harness - CLAUDE.md's
// "exactly one .env in the entire system" rule applies to this module's
// database credentials same as any other config value.
//
// Must be called from inside register(coreApi) (see ../index.js), not at
// require() time - coreApi doesn't exist yet when this file is first
// required, since register(coreApi) is exactly the call that hands it in.
module.exports = function createPool(coreApi) {
  const cfg = coreApi.getModuleConfig();
  return mariadb.createPool({
    host: cfg.DB_HOST || '127.0.0.1',
    user: cfg.DB_USER,
    password: cfg.DB_PASSWORD,
    database: cfg.DB_NAME,
    connectionLimit: Number(cfg.DB_CONNECTION_LIMIT) || 5,
    bigIntAsNumber: true,
    insertIdAsNumber: true
  });
};
