// The cryoSPARC page's routes. Two permissions (module.manifest.json "pages";
// developers and administrators only until an admin grants them at Setup ->
// Preferences -> Access), enforced here on every call:
//   cryosparc          see the tab and recount one folder
//   cryosparc_manage   also assign groups, recount everything, add folders and act
// What an action checks and sends is in ../cryosparc/actions.js.
// Calls made by another module on a user's behalf, and background calls, are
// refused: core's requirePage lets the first through without a page grant.
const express = require('express');
const { readConfig, NO_SUCH_TABLE, missingTable } = require('../cryosparc/config');
const { createClient } = require('../cryosparc/client');
const { createStore } = require('../cryosparc/store');
const { createService } = require('../cryosparc/service');
const { createActions } = require('../cryosparc/actions');
const { coreCheck } = require('../folders/browser');
const { createFolderStore } = require('../folders/store');
const { namingRoots, rowGroups, checkSharing, accountFinder } = require('../cryosparc/groupLinks');
const { coreDirectory } = require('../cryosparc/coreDirectory');
const { checkNewFolder, HOME } = require('../folders/folders');

const TAB = 'cryosparc';
const RAWDATA_TAB = 'rawdata';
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

module.exports = function buildRouter(coreApi, {
  makeService, makeClient = createClient, actionOptions = {}, folderOptions = {}, home = HOME
} = {}) {
  const router = express.Router();
  const need = pages => (coreApi.requirePage
    ? coreApi.requirePage(pages)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the cryoSPARC page.' }));
  const view = [coreApi.authenticateToken, need([VIEW, MANAGE]), directUserOnly];
  const manage = [coreApi.authenticateToken, need(MANAGE), directUserOnly];

  // made on first use: the module must load even where the page is not set up
  let parts = null;
  function theParts() {
    if (!parts) {
      const config = { ...readConfig(coreApi), home };
      const client = config.connection ? makeClient(config.connection) : null;
      const store = createStore(coreApi.pool);
      const folders = createFolderStore(coreApi.pool);
      const addedFolders = () => folders.list(TAB);
      const rawFolders = () => folders.list(RAWDATA_TAB);
      const service = (makeService || createService)({ config, client, store, addedFolders, rawFolders });
      const actions = createActions({
        config, client, store, service,
        notify: coreApi.notify ? (userId, message) => coreApi.notify(userId, message) : null,
        ...actionOptions
      });
      parts = { service, actions, store, folders, config };
    }
    return parts;
  }

  const handle = (name, act) => async (req, res) => {
    try {
      const all = theParts();
      await act(req, res, all.service, all.actions, all.store, all);
    } catch (err) {
      console.error(`[cryoem] cryosparc ${name}: ${err.stack || err.message}`);
      res.status(500).json({
        error: err.errno === NO_SUCH_TABLE ? missingTable(err) : 'The cryoSPARC request failed on the server.',
        code: 'server_error'
      });
    }
  };

  const named = list => list.map(g => ({ id: g.id, name: g.group_name, archived: !!g.archived_at }));
  async function groups() {
    if (!coreApi.listGroups) return [];
    return named(await coreApi.listGroups());
  }

  // state: the service's view, with the folders added on this tab
  const linksOf = (state, directory) => rowGroups(state.rows, {
    roots: namingRoots(readConfig(coreApi).groupFolders, (state.addedFolders || []).map(f => f.path)),
    groups: directory.groups, pis: directory.pis
  });

  // The rows with the group the folder gives them, and what is to be said of the
  // people each is shared with. No e-mail address leaves here
  function withGroups(state, directory) {
    const links = linksOf(state, directory);
    const find = accountFinder(directory.users);
    return state.rows.map(row => {
      const { shared, ...rest } = row;
      const link = links.get(row.id);
      return {
        ...rest,
        groupId: link.groupId,
        handGroupId: link.handGroupId,
        groupLink: { folder: link.folder, how: link.how, several: link.several },
        groupSuggestion: link.groupId === null ? row.groupSuggestion : null,
        sharing: shared && !directory.problem
          ? checkSharing(shared, link.groupId, directory, find) : null
      };
    });
  }

  // The refresh goes on after the answer: the page asks for the state until it
  // is done.
  function startRefresh(s, options) {
    s.refresh(options)
      .then(() => s.queueStale())
      .catch(err => console.error(`[cryoem] cryosparc refresh: ${err.stack || err.message}`));
  }

  router.get('/cryosparc/state', view, handle('state', async (req, res, s, actions, store) => {
    const state = await s.view();
    const unresolved = await store.unresolvedActions();
    const directory = await coreDirectory(coreApi);
    const rows = withGroups(state, directory).map(row => ({
      ...row,
      buttons: actions.buttons(row, { version: state.version, unresolved, recordsError: state.recordsError })
    }));
    // listed apart from the rows: an action may outlive its row
    res.json({
      ...state,
      rows,
      unresolved,
      groups: named(directory.groups),
      sharingProblem: directory.problem
    });
  }));

  // sent when the tab comes into focus: reads the records and folders again (at
  // most once a minute) and recounts what is out of date
  router.post('/cryosparc/refresh', view, handle('refresh', async (req, res, s) => {
    startRefresh(s);
    res.status(202).json({ started: true });
  }));

  router.get('/cryosparc/rows/:id', view, handle('row', async (req, res, s, actions, store) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
    const detail = id ? await s.detail(id) : null;
    if (!detail) return res.status(404).json({ error: 'That folder is not listed any more.' });
    const row = s.snapshot().rows.find(r => r.id === id);
    return res.json({ ...detail, actions: await store.actionsFor(row.path) });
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
    if (groupId !== null) {
      const links = linksOf(state, await coreDirectory(coreApi));
      const fixed = ids.filter(id => ['name', 'pi'].includes(links.get(id).how)).length;
      if (fixed) {
        return res.status(409).json({
          error: `${fixed === 1 ? 'One of these folders gets' : `${fixed} of these folders get`} the group from the ` +
            'cryoSPARC group folder it is in, which a choice by hand does not change.'
        });
      }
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

  // --- actions on cryoSPARC: first the checks and what to confirm, then the
  // confirmation. Both are refused under "view as". ---
  const asSelf = (req, res, next) => (req.user.viewAs
    ? res.status(403).json({ error: 'Not while viewing as someone else.' })
    : next());
  const refusal = (res, result) => res.status(409).json({
    error: result.problems.join(' '), problems: result.problems, retype: !!result.retype
  });

  router.post('/cryosparc/rows/:id/actions/:kind/prepare', manage, asSelf,
    handle('prepare action', async (req, res, s, actions) => {
      const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : null;
      const kind = String(req.params.kind);
      const result = id ? await actions.prepare(req.user, id, kind) : { problems: ['Unknown folder.'] };
      if (result.figures) {
        // the group as the page shows it
        const link = linksOf(await s.view(), await coreDirectory(coreApi)).get(id);
        if (link) result.figures.groupId = link.groupId;
      }
      return result.problems ? refusal(res, result) : res.json(result);
    }));

  router.post('/cryosparc/actions/confirm', manage, asSelf, express.json(),
    handle('confirm action', async (req, res, s, actions) => {
      const body = req.body || {};
      const result = await actions.execute(req.user, String(body.ticket || ''),
        typeof body.typed === 'string' ? body.typed : '');
      return result.problems ? refusal(res, result) : res.json(result);
    }));

  router.post('/cryosparc/actions/:id/checked', manage, asSelf,
    handle('mark checked', async (req, res, s, actions) => {
      const done = /^\d{1,15}$/.test(req.params.id) && await actions.markChecked(req.user, Number(req.params.id));
      return done
        ? res.json({ checked: true })
        : res.status(409).json({ error: 'Only an action with an unknown outcome can be dismissed.' });
    }));

  // --- Add folder: a folder to search for project folders, besides the folders
  // cryoSPARC records, which are looked at anyway ---
  router.post('/cryosparc/folders', manage, asSelf, express.json(),
    handle('add folder', async (req, res, s, actions, store, { folders, config }) => {
      const others = (await folders.list(TAB)).map(f => ({ path: f.path, what: 'added already' }));
      const checked = await checkNewFolder({
        input: (req.body || {}).path, config, others, ...folderOptions
      });
      if (checked.problem) return res.status(400).json({ error: checked.problem });
      const agreed = await coreCheck(coreApi, checked.path);
      if (agreed.problem) return res.status(400).json({ error: agreed.problem });
      const folder = await folders.add({
        tab: TAB, path: agreed.path, discPoint: checked.disc.point, discSource: checked.disc.source,
        userId: req.user.id, userName: req.user.name || req.user.username || '', at: Date.now()
      });
      s.refreshAfter()
        .then(() => s.queueStale())
        .catch(err => console.error(`[cryoem] cryosparc refresh: ${err.stack || err.message}`));
      return res.json({ added: folder.path });
    }));

  // only takes it off MFF's list
  router.post('/cryosparc/folders/:id/remove', manage, asSelf,
    handle('remove folder', async (req, res, s, actions, store, { folders }) => {
      const removed = /^\d{1,15}$/.test(req.params.id) && await folders.remove(TAB, Number(req.params.id), Date.now());
      if (!removed) return res.status(409).json({ error: 'That folder is not on the list any more.' });
      s.refreshAfter().catch(err => console.error(`[cryoem] cryosparc refresh: ${err.stack || err.message}`));
      return res.json({ removed: true });
    }));

  // stops reporting a disc that is not coming back; touches no files
  router.post('/cryosparc/discs/forget', manage, asSelf, express.json(),
    handle('forget disc', async (req, res, s) => {
      const { point } = req.body || {};
      const folders = typeof point === 'string' ? await s.forgetDisc(point) : null;
      if (folders === null) {
        return res.status(409).json({ error: 'That disc is mounted, or is not reported as missing any more.' });
      }
      s.refreshAfter().catch(err => console.error(`[cryoem] cryosparc refresh: ${err.stack || err.message}`));
      return res.json({ folders });
    }));

  // Actions left unresolved by a restart are watched without waiting for
  // someone to open the page. Where the page is not set up this does nothing.
  const started = setTimeout(() => {
    try {
      theParts().actions.resume().catch(err => console.warn(`[cryoem] cryosparc: ${err.message}`));
    } catch (err) {
      console.warn(`[cryoem] cryosparc: ${err.message}`);
    }
  }, 3000);
  if (started.unref) started.unref();

  // for the export: the stored list of projects is read again, when an export has
  // made a project or a workspace (`changed`: after a reading under way, so that
  // the new one is in it) and every so often (`tick`: not more than once a minute)
  const readable = () => {
    const all = theParts();
    return all.config.connection ? all.service : null;
  };
  const quiet = err => { if (err.errno !== NO_SUCH_TABLE) throw err; };
  router.tab = {
    changed: async () => { const s = readable(); if (s) await s.refreshAfter().catch(quiet); },
    tick: async () => { const s = readable(); if (s) await s.refresh().catch(quiet); }
  };
  router.parts = theParts;

  return router;
};
