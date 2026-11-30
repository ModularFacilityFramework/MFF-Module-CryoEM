// "Export to cryoSPARC" on the Raw data tab. Only its check is built: it creates,
// changes and queues nothing in cryoSPARC and writes nothing on disc
// (../export/checks.js). It needs the permission "cryosparc_export" as well as
// one of the Raw data tab's, from a signed-in person acting as themselves:
// checking signs in to cryoSPARC with the account in the server settings.
//
// Added to the Raw data tab's router (rawdataRoutes.js), which hands over how it
// finds datasets.
const express = require('express');
const path = require('path').posix;
const { createExportRecords } = require('../export/records');
const { createExportChecks, Busy } = require('../export/checks');
const { suggested } = require('../export/pattern');
const { readConfig } = require('../cryosparc/config');
const { cleanPath } = require('../cryosparc/paths');
const { layout } = require('../cryosparc/mounts');
const { addBrowserRoute, coreCheck } = require('../folders/browser');

const EXPORT = 'cryosparc_export';
// states in which a dataset's folder cannot be looked at now, or its records are
// changing
const BLOCKED = {
  not_looked_at: 'MFF may not look at it now',
  disc_unavailable: 'its disc is not available',
  not_found: 'its folder was not found',
  scanning: 'a scan of it is still open'
};

// why a dataset cannot be exported, or ''. `shown` is what the tab shows of it
function blockedExport(shown) {
  if (shown.loose) return 'Loose files are not a dataset.';
  if (BLOCKED[shown.state]) return `It cannot be exported while ${BLOCKED[shown.state]}.`;
  if (!shown.files) return 'No file is recorded: it has to be scanned first.';
  return '';
}

function addExportRoutes(router, {
  coreApi, rules, need, guards, handle, theParts, oneDataset, showing, mountsReader, toId, checks
}) {
  const guard = [coreApi.authenticateToken, need(guards.view), need(EXPORT), guards.directUserOnly, guards.asSelf];
  let records = null;
  const read = () => {
    if (!records) records = createExportRecords(coreApi.pool);
    return records;
  };
  const running = checks || createExportChecks({ rules });

  // the folders to choose a new project's parent from
  addBrowserRoute(router, coreApi, rules, EXPORT, '/rawdata/export/server-folders');

  // a dataset that can be shown, with what its records offer; null if not listed
  async function offered(all, id) {
    const found = await oneDataset(all, id);
    if (!found) return null;
    const { show, awayBy } = showing(all, found.added);
    const shown = show(found.dataset);
    const blocked = awayBy.get(found.dataset.folderId)
      ? `It cannot be exported now: ${awayBy.get(found.dataset.folderId)}.` : blockedExport(shown);
    const movies = blocked ? { candidates: [], unusable: 0, capped: false } : await read().movies(id);
    const references = blocked ? { gains: [], defects: [] } : await read().references(id);
    return { ...found, shown, blocked, movies, references };
  }

  router.get('/rawdata/datasets/:id/export', guard, handle('export options', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    const settings = readConfig(coreApi);
    const { candidates, unusable, capped } = found.movies;
    return res.json({
      dataset: found.shown,
      blocked: found.blocked,
      candidates,
      suggested: suggested(candidates),
      unusable,
      capped,
      gains: found.references.gains,
      defects: found.references.defects,
      cryosparc: { configured: !!settings.connection, problem: settings.connectionProblem }
    });
  }));

  // starts a check of one pattern. Everything but the parent folder is chosen
  // from what the records offer: no path or pattern is taken as typed
  router.post('/rawdata/datasets/:id/export/check', guard, express.json(), handle('export check', async (req, res) => {
    const all = theParts();
    const found = await offered(all, toId(req.params.id));
    if (!found) return res.status(404).json({ error: 'That dataset is not listed any more.' });
    if (found.blocked) return res.status(409).json({ error: found.blocked });
    const body = req.body || {};
    const candidate = found.movies.candidates.find(c => c.key === body.candidate);
    if (!candidate) return res.status(409).json({ error: 'Choose the movies to import. The choices may have changed.' });
    const gain = typeof body.gain === 'string' ? body.gain : '';
    if (gain && !found.references.gains.some(g => g.path === gain)) {
      return res.status(409).json({ error: 'That gain reference is not in the records any more. Choose again.' });
    }
    let parent = '';
    if (typeof body.parent === 'string' && body.parent) {
      parent = cleanPath(body.parent) || '';
      if (!parent || Buffer.byteLength(parent) > 2000 || /\p{Cc}/u.test(parent)) {
        return res.status(400).json({ error: 'The folder for a new project is not a usable path.' });
      }
      const agreed = await coreCheck(coreApi, parent, all.config.exclude);
      if (agreed.problem) return res.status(400).json({ error: agreed.problem });
    }
    const added = await all.folders.list(guards.tab);
    // the defect files of the same sample
    const under = d => !candidate.sampleRoot || d.path.startsWith(`${candidate.sampleRoot}/`);
    const request = {
      dataset: { id: found.dataset.id, path: found.dataset.path },
      candidate,
      xml: await read().epuXml(found.dataset.id, candidate.sampleRoot),
      gain,
      defects: found.references.defects.filter(under).map(d => d.path),
      parent,
      rawFolders: [...new Set([...added.map(f => f.path), path.normalize(found.dataset.path)])],
      home: all.config.home,
      away: layout(mountsReader(), all.config).missing
    };
    try {
      return res.status(202).json({
        check: running.start({ userId: req.user.id, config: readConfig(coreApi), request })
      });
    } catch (err) {
      if (!(err instanceof Busy)) throw err;
      return res.status(409).json({ error: err.message, checkId: err.checkId });
    }
  }));

  router.get('/rawdata/export/checks/:checkId', guard, handle('export check state', async (req, res) => {
    const check = running.get(req.params.checkId, req.user.id);
    if (!check) {
      return res.status(404).json({
        error: 'That check is not kept any more (MFF may have restarted). Run it again.', code: 'check_gone'
      });
    }
    return res.json({ check });
  }));

  return running;
}

module.exports = { addExportRoutes, blockedExport, EXPORT };
