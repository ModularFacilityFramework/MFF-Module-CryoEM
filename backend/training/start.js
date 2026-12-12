// Starts the sending of training examples (./sender.js): a pass 10 minutes
// after the module loads, then every 6 hours. The bank takes examples through
// core as a person (the AI module stores nobody): the last administrator or
// developer who opened the Classification view (kept in cryoem_training_state,
// name 'actor') while that account is still active and holds one of those
// roles; otherwise the first active account with the developer role (lowest
// id). Only with no such account at all is nothing sent.
const { createTrainingSender } = require('./sender');
const { readConfig } = require('../cryosparc/config');
const { createWriter } = require('../export/client');
const { TESTED_VERSIONS } = require('../export/checks');
const { runWorker } = require('../cryosparc/runWorker');
const { readMounts, sameDisc } = require('../cryosparc/mounts');
const { blockedReason, mountOf } = require('../folders/folders');
const { createStore } = require('../cryosparc/store');
const manifest = require('../../module.manifest.json');

const FIRST_MS = 10 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;
const SOON_MS = 60 * 1000;
const EDITOR_ROLES = ['administrator', 'developer'];

// an account core will act as: active, able to sign in, not a pending registration
const usable = u => u && u.status !== 'inactive' && u.account_type !== 'no_login' && !Number(u.registration_pending);
const holds = (u, roles) => (u.roles || []).some(r => roles.includes(String(r).toLowerCase()));

// who the examples are sent as: the saved opener if still usable, else the
// first usable developer; null when there is nobody
function chooseActor(savedId, users) {
  const saved = users.find(u => Number(u.id) === savedId);
  if (saved && usable(saved) && holds(saved, EDITOR_ROLES)) return savedId;
  const developers = users.filter(u => usable(u) && holds(u, ['developer'])).map(u => Number(u.id)).filter(Number.isInteger);
  return developers.length ? Math.min(...developers) : null;
}

function startTraining(coreApi, { log = console, timers = true } = {}) {
  const pool = coreApi.pool;
  let actorId = null;
  const saved = async () => {
    if (actorId) return actorId;
    const rows = await pool.query('SELECT value FROM cryoem_training_state WHERE name = ?', ['actor']);
    actorId = rows.length ? Number(rows[0].value) || null : null;
    return actorId;
  };
  const actor = async () => {
    const users = typeof coreApi.listUsers === 'function' ? await coreApi.listUsers() : [];
    return chooseActor(await saved(), users);
  };
  const call = (userId, method, route, body) => (typeof coreApi.callModuleAsUser === 'function'
    ? coreApi.callModuleAsUser(userId, 'ai', method, route, { body, timeoutMs: 60000 })
    : Promise.resolve({ ok: false, status: 0, error: 'this MFF-core cannot call the AI module in the background', refused: true }));
  const sender = createTrainingSender({
    pool,
    readConfig: () => readConfig(coreApi),
    clientFor: createWriter,
    testedVersions: TESTED_VERSIONS,
    run: runWorker,
    folders: () => createStore(pool).listFolders(),
    mountsReader: readMounts,
    mountOf,
    sameDisc,
    blockedReason,
    call,
    actor,
    version: manifest.version,
    log
  });
  const pass = () => sender.pass().catch(err => log.error(`[cryoem] training examples: ${err.message}`));
  if (timers) {
    const first = setTimeout(pass, FIRST_MS);
    const every = setInterval(pass, EVERY_MS);
    if (first.unref) first.unref();
    if (every.unref) every.unref();
  }
  return {
    pass,
    // an administrator or developer opened the Classification view: they act
    // for MFF from now on; the first time, a pass starts soon after
    async noteActor(user) {
      const id = Number(user && user.id);
      if (!Number.isInteger(id) || id <= 0 || id === actorId) return;
      const had = await saved().catch(() => null);
      await pool.query('INSERT INTO cryoem_training_state (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', ['actor', String(id)]);
      actorId = id;
      if (!had && timers) {
        const soon = setTimeout(pass, SOON_MS);
        if (soon.unref) soon.unref();
      }
    }
  };
}

module.exports = { startTraining, chooseActor };
