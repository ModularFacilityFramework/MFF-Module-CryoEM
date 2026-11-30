// The lists of places (backend/folders/rules.js), set in the tabs; each tab's
// state carries the ones it shows. Allowed and excluded places are one pair of
// lists for both tabs, changed with either tab's manage permission. The folders
// where files may be removed and the discs that must be mounted belong to the
// cryoSPARC tab and need its manage permission. Nothing here writes on a disc,
// and an excluded place is not even looked at.
const express = require('express');
const { rulesFor, withRules } = require('../folders/rules');
const { checkAllowedPlace, checkExcludedPlace, checkRemovalFolder, checkMount } = require('../folders/folders');
const { createFolderStore } = require('../folders/store');
const { addBrowserRoute } = require('../folders/browser');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');

const MANAGE = ['cryosparc_manage', 'rawdata_manage'];
const SHARED = ['allowed', 'excluded'];
const CRYOSPARC = ['root', 'mount'];
// after a restart the lists are read without waiting for someone to open a tab,
// so that a scanner outside this module is told whether they can be relied on
const FIRST_READ_MS = 1000;

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'Places can only be changed by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const asSelf = (req, res, next) => (req.user.viewAs
  ? res.status(403).json({ error: 'Not while viewing as someone else.' })
  : next());

module.exports = function buildRouter(coreApi, {
  rules = rulesFor(coreApi), checkOptions = {}, timers = true
} = {}) {
  const router = express.Router();
  const need = pages => (coreApi.requirePage
    ? coreApi.requirePage(pages)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for these pages.' }));
  const guard = pages => [coreApi.authenticateToken, need(pages), directUserOnly, asSelf];
  const manage = guard(MANAGE);
  const manageCryosparc = guard(['cryosparc_manage']);
  const current = () => withRules(readConfig(coreApi), rules);
  const who = req => ({ userId: req.user.id, userName: req.user.name || req.user.username || '' });

  const handle = (name, act) => async (req, res) => {
    try {
      await act(req, res);
    } catch (err) {
      console.error(`[cryoem] places ${name}: ${err.stack || err.message}`);
      res.status(500).json({
        error: err.errno === NO_SUCH_TABLE ? missingTable(err) : 'The request about places failed on the server.',
        code: 'server_error'
      });
    }
  };

  async function put(req, res, kind, path) {
    if (!await rules.add(kind, path, who(req))) {
      return res.status(400).json({ error: 'That place is on the list already.' });
    }
    console.log(`[cryoem] places: user ${req.user.id} added ${kind} place ${path}`);
    return res.json({ added: path });
  }

  async function takeOff(req, res, kinds) {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
    const removed = id && await rules.remove(id, { userId: req.user.id, kinds });
    if (!removed) return res.status(409).json({ error: 'That place is not on the list any more.' });
    console.log(`[cryoem] places: user ${req.user.id} removed ${removed.kind} place ${removed.path}`);
    return res.json({ removed: removed.path });
  }

  // the folders to choose from when adding one, on either tab
  addBrowserRoute(router, coreApi, rules, MANAGE);

  router.post('/places', manage, express.json(), handle('add', async (req, res) => {
    const body = req.body || {};
    if (!SHARED.includes(body.kind)) return res.status(400).json({ error: 'Allowed or excluded?' });
    await rules.load();
    const checked = body.kind === 'excluded'
      ? checkExcludedPlace({ input: body.path })
      : await checkAllowedPlace({ input: body.path, config: current(), ...checkOptions });
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    return put(req, res, body.kind, checked.path);
  }));

  router.post('/places/cryosparc', manageCryosparc, express.json(), handle('add for cryoSPARC', async (req, res) => {
    const body = req.body || {};
    if (!CRYOSPARC.includes(body.kind)) return res.status(400).json({ error: 'A folder or a disc?' });
    await rules.load();
    if (body.kind === 'mount') {
      const checked = checkMount({ input: body.path, config: current(), ...checkOptions });
      return checked.problem ? res.status(400).json({ error: checked.problem }) : put(req, res, 'mount', checked.path);
    }
    const config = current();
    const searched = await createFolderStore(coreApi.pool).list('cryosparc');
    const checked = await checkRemovalFolder({
      input: body.path,
      config,
      others: [
        ...config.roots.map(path => ({ path, what: 'listed already' })),
        ...searched.map(f => ({ path: f.path, what: 'on the list of folders searched: remove it there first' }))
      ],
      ...checkOptions
    });
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    // its disc is listed first, so that it is never searched without that guard
    const { point } = checked.disc;
    let mount = null;
    if (point !== '/' && await rules.add('mount', point, who(req))) {
      mount = point;
      console.log(`[cryoem] places: user ${req.user.id} added mount place ${point}`);
    }
    if (!await rules.add('root', checked.path, who(req))) {
      return res.status(400).json({ error: 'That place is on the list already.' });
    }
    console.log(`[cryoem] places: user ${req.user.id} added root place ${checked.path}`);
    return res.json({ added: checked.path, mount });
  }));

  router.post('/places/:id/remove', manage, handle('remove', (req, res) => takeOff(req, res, SHARED)));
  router.post('/places/cryosparc/:id/remove', manageCryosparc,
    handle('remove for cryoSPARC', (req, res) => takeOff(req, res, CRYOSPARC)));

  if (timers) {
    const first = setTimeout(() => {
      rules.load().catch(err => console.warn(`[cryoem] places: ${err.message}`));
    }, FIRST_READ_MS);
    if (first.unref) first.unref();
  }

  return router;
};
