// The cryoSPARC page's routes. Two permissions (module.manifest.json "pages";
// developers and administrators only until an admin grants them at Setup ->
// Preferences -> Access), enforced here on every call:
//   cryosparc          see the tab and recount one folder
//   cryosparc_manage   also assign groups, recount everything and act
// Calls made by another module on a user's behalf, and background calls, are
// refused: core's requirePage lets the first through without a page grant.
const express = require('express');
const { readConfig } = require('../cryosparc/config');
const { createClient } = require('../cryosparc/client');
const { createStore } = require('../cryosparc/store');
const { createService } = require('../cryosparc/service');

const VIEW = 'cryosparc';
const MANAGE = 'cryosparc_manage';
const MAX_IDS = 1000;

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'The cryoSPARC page can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

const toId = value => (Number.isInteger(value) && value > 0 ? value : null);

function toIds(value) {
  if (!Array.isArray(value) || !value.length || value.length > MAX_IDS) return null;
  const ids = value.map(toId);
  return ids.includes(null) ? null : [...new Set(ids)];
}

module.exports = function buildRouter(coreApi, { makeService } = {}) {
  const router = express.Router();
  const need = pages => (coreApi.requirePage
    ? coreApi.requirePage(pages)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the cryoSPARC page.' }));
  const view = [coreApi.authenticateToken, need([VIEW, MANAGE]), directUserOnly];
  const manage = [coreApi.authenticateToken, need(MANAGE), directUserOnly];

  // made on first use: the module must load even where the page is not set up
  let service = null;
  function theService() {
    if (!service) {
      const config = readConfig(coreApi);
      const client = config.connection ? createClient(config.connection) : null;
      const store = createStore(coreApi.pool);
      service = makeService ? makeService({ config, client, store }) : createService({ config, client, store });
    }
    return service;
  }

  const handle = (name, act) => async (req, res) => {
    try {
      await act(req, res, theService());
    } catch (err) {
      console.error(`[cryoem] cryosparc ${name}: ${err.stack || err.message}`);
      res.status(500).json({ error: 'The cryoSPARC request failed on the server.', code: 'server_error' });
    }
  };

  async function groups() {
    if (!coreApi.listGroups) return [];
    return (await coreApi.listGroups()).map(g => ({ id: g.id, name: g.group_name, archived: !!g.archived_at }));
  }

  // The refresh goes on after the answer: the page asks for the state until it
  // is done.
  function startRefresh(s, options) {
    s.refresh(options)
      .then(() => s.queueStale())
      .catch(err => console.error(`[cryoem] cryosparc refresh: ${err.stack || err.message}`));
  }

  router.get('/cryosparc/state', view, handle('state', async (req, res, s) => {
    const state = await s.view();
    res.json({ ...state, groups: await groups() });
  }));

  // sent when the tab comes into focus: reads the records and folders again (at
  // most once a minute) and recounts what is out of date
  router.post('/cryosparc/refresh', view, handle('refresh', async (req, res, s) => {
    startRefresh(s);
    res.status(202).json({ started: true });
  }));

  router.get('/cryosparc/rows/:id', view, handle('row', async (req, res, s) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
    const detail = id ? await s.detail(id) : null;
    if (!detail) return res.status(404).json({ error: 'That folder is not listed any more.' });
    return res.json(detail);
  }));

  router.post('/cryosparc/rows/:id/recount', view, handle('recount', async (req, res, s) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
    const queued = id ? await s.queueRows([id]) : 0;
    res.status(202).json({ queued });
  }));

  // also the "link check": it needs every folder counted anew
  router.post('/cryosparc/recount-all', manage, handle('recount all', async (req, res, s) => {
    await s.refresh({ force: true });
    res.status(202).json({ queued: await s.queueAll() });
  }));

  router.post('/cryosparc/groups', manage, express.json(), handle('groups', async (req, res, s) => {
    const body = req.body || {};
    const ids = toIds(body.ids);
    if (!ids) return res.status(400).json({ error: 'Choose at least one folder.' });
    let groupId = null;
    if (body.groupId !== null) {
      groupId = toId(body.groupId);
      const group = groupId && (await groups()).find(g => g.id === groupId);
      if (!group || group.archived) return res.status(400).json({ error: 'That group cannot be chosen.' });
    }
    const state = await s.view();
    const listed = new Set(state.rows.map(r => r.id));
    if (ids.some(id => !listed.has(id))) {
      return res.status(409).json({ error: 'The list has changed. Check it and try again.' });
    }
    await s.setGroup(ids, groupId);
    return res.json({ assigned: ids.length });
  }));

  // takes a Deleted row with no folder off MFF's list; touches no files
  router.post('/cryosparc/rows/:id/remove-from-list', manage, handle('remove from list', async (req, res, s) => {
    const id = Number(req.params.id);
    const row = (await s.view()).rows.find(r => r.id === id);
    if (!row || row.state !== 'deleted' || row.hasFolder) {
      return res.status(409).json({ error: 'Only a Deleted row without a folder can be removed from the list.' });
    }
    await s.hide(id);
    return res.json({ removed: true });
  }));

  return router;
};
