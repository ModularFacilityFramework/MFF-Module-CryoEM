// The allowed and excluded places (backend/folders/rules.js), changed from the
// cryoSPARC or the Raw data tab by someone with either tab's manage permission.
// The lists are one for both tabs; each tab's state carries them. Nothing here
// writes on a disc, and an excluded place is not even looked at.
const express = require('express');
const { rulesFor, withRules, KINDS } = require('../folders/rules');
const { checkAllowedPlace, checkExcludedPlace } = require('../folders/folders');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');

const MANAGE = ['cryosparc_manage', 'rawdata_manage'];

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'Places can only be changed by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const asSelf = (req, res, next) => (req.user.viewAs
  ? res.status(403).json({ error: 'Not while viewing as someone else.' })
  : next());

module.exports = function buildRouter(coreApi, { rules = rulesFor(coreApi), checkOptions = {} } = {}) {
  const router = express.Router();
  const need = coreApi.requirePage
    ? coreApi.requirePage(MANAGE)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for these pages.' });
  const manage = [coreApi.authenticateToken, need, directUserOnly, asSelf];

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

  router.post('/places', manage, express.json(), handle('add', async (req, res) => {
    const body = req.body || {};
    if (!KINDS.includes(body.kind)) return res.status(400).json({ error: 'Allowed or excluded?' });
    await rules.load();
    const checked = body.kind === 'excluded'
      ? checkExcludedPlace({ input: body.path })
      : await checkAllowedPlace({ input: body.path, config: withRules(readConfig(coreApi), rules), ...checkOptions });
    if (checked.problem) return res.status(400).json({ error: checked.problem });
    const added = await rules.add(body.kind, checked.path, {
      userId: req.user.id, userName: req.user.name || req.user.username || ''
    });
    if (!added) return res.status(400).json({ error: 'That place is on the list already.' });
    console.log(`[cryoem] places: user ${req.user.id} added ${body.kind} place ${checked.path}`);
    return res.json({ added: checked.path });
  }));

  router.post('/places/:id/remove', manage, handle('remove', async (req, res) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
    const removed = id && await rules.remove(id, { userId: req.user.id });
    if (!removed) return res.status(409).json({ error: 'That place is not on the list any more.' });
    console.log(`[cryoem] places: user ${req.user.id} removed ${removed.kind} place ${removed.path}`);
    return res.json({ removed: removed.path });
  }));

  return router;
};
