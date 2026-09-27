const mariadb = require('mariadb');

// Own database, own credentials - read via coreApi.getModuleConfig() (see
// docs/MFF-Core_env-policy.md and docs/MFF-Core_module-core-api.md), which
// resolves to MODULE_CRYOEM_DB_* in core's one App_backend/.env. This
// module never reads or writes a .env of its own - the one-.env-in-the-
// system rule applies to this module's database credentials same as any
// other config value.
//
// Must be called from inside register(coreApi) (see ../index.js), not at
// require() time - coreApi doesn't exist yet when this file is first
// required, since register(coreApi) is exactly the call that hands it in.
//
// This function must never throw. register(coreApi) throwing is what
// causes moduleLoader.js to skip this module ENTIRELY (its own documented
// "a broken module must never break core" behavior) - meaning a missing
// coreApi.getModuleConfig() (e.g. an older core deployment that predates
// it) would take down every tab this module has, not just the
// database-backed ones. Instead, a missing/broken getModuleConfig() here
// produces a pool stand-in whose getConnection() always rejects with a
// clear message - the module still loads, and only routes that actually
// touch the database fail, with a real error instead of a silent 500.
function brokenPool(reason) {
  const err = () => Promise.reject(new Error(`Module database unavailable: ${reason}`));
  return { getConnection: err, query: err };
}

module.exports = function createPool(coreApi) {
  if (typeof coreApi.getModuleConfig !== 'function') {
    return brokenPool('coreApi.getModuleConfig() is not available on this core deployment');
  }

  let cfg;
  try {
    cfg = coreApi.getModuleConfig();
  } catch (err) {
    return brokenPool(`coreApi.getModuleConfig() threw: ${err.message}`);
  }

  if (!cfg || !cfg.DB_NAME) {
    return brokenPool('MODULE_CRYOEM_DB_* is not configured in App_backend/.env');
  }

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
