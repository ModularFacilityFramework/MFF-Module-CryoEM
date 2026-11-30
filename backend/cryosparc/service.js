// The cryoSPARC page's data: reads cryoSPARC's records, searches the folders,
// checks the discs and counts folders in the background. Everything slow is
// saved, so the page shows the last figures at once.
const { layout, readMounts } = require('./mounts');
const { runWorker } = require('./runWorker');
const { buildRows, normaliseRecord } = require('./inventory');
const { isWithin, isStrictlyWithin, withinAny } = require('./paths');
const { awayReason, blockedReason } = require('../folders/folders');

const HOUR = 3600 * 1000;
const STALE_MS = 6 * HOUR;
const LINK_CHECK_MS = 24 * HOUR;
const MIN_REFRESH_MS = 60 * 1000;
const COUNTS_AT_ONCE = 4;
const COUNTS_PER_SERVER = 2;
const COUNT_TIMEOUT_MS = 3 * HOUR;
const DISCOVER_TIMEOUT_MS = 3 * 60 * 1000;
const LOOK_TIMEOUT_MS = 2 * 60 * 1000;
const DISCS_TIMEOUT_MS = 20 * 1000;
// folder levels below a searched root
const MAX_DEPTH = 6;

function createService({
  config, client, store, run = runWorker, mountsReader = readMounts, now = Date.now, log = console,
  // the folders added in MFF, searched as well as the configured ones
  addedFolders = async () => [],
  // the allowed and excluded places set in the tabs (../folders/rules.js);
  // config then shows them as they are now
  rules = null
}) {
  let snapshot = null;
  let loaded = null;
  let refreshing = null;
  let lastRefresh = 0;
  // folder id -> { id, path, server, priority }
  const waiting = new Map();
  const counting = new Map();
  // servers with a disc process that could not be killed: they get no more work
  const stuck = new Set();
  const owners = new Map();
  const idleWaiters = [];
  // disc tasks under way, to stop them when MFF may look at less
  const underWay = new Set();
  // folder id -> those waiting for its next count to end
  const countWaiters = new Map();

  let added = [];
  // an added folder that is excluded, or no longer allowed, is not searched; with
  // lists that cannot be relied on, nothing is, added or not
  const addedPaths = () => (config.unsafe ? [] : added.filter(f => !blockedReason(f.path, config)).map(f => f.path));
  const searchedRoots = () => [...config.roots, ...addedPaths()];
  const reopenedAt = () => (rules ? rules.reopenedAt() : 0);

  // what may be looked at, read again before any disc work
  async function readAdded() {
    if (rules) await rules.load();
    added = await addedFolders();
  }

  // an added folder whose disc is not the one it was added from counts as away
  function currentLayout() {
    const mounts = mountsReader();
    const searched = addedPaths();
    const away = added.filter(f => searched.includes(f.path) && awayReason(f, mounts, config)).map(f => f.path);
    return layout(mounts, {
      roots: searchedRoots(), mounts: config.mounts, exclude: config.exclude
    }, away);
  }

  function noteStuck(server, err) {
    if (!err.stuck) return;
    stuck.add(server);
    err.stuck.then(() => stuck.delete(server));
  }

  async function disc(server, input, timeoutMs) {
    if (stuck.has(server)) throw new Error('a disc of this server is not answering');
    const control = new AbortController();
    underWay.add(control);
    try {
      return await run(input, { timeoutMs, signal: control.signal });
    } catch (err) {
      noteStuck(server, err);
      throw err;
    } finally {
      underWay.delete(control);
    }
  }

  function loadSnapshot() {
    if (!loaded) {
      loaded = store.getValue('snapshot').then(saved => {
        if (saved && !snapshot) snapshot = saved;
      }).catch(err => {
        loaded = null;
        throw err;
      });
    }
    return loaded;
  }

  async function searchFolders(lay) {
    const folders = new Map();
    const unread = [];
    const unsearched = [];
    const problems = [];
    await Promise.all(lay.areas.map(async area => {
      const depth = area.path === area.root ? 0 : area.path.slice(area.root.length).split('/').length - 1;
      try {
        const answer = await disc(lay.serverOf(area.path), {
          task: 'discover',
          area: area.path,
          maxDepth: MAX_DEPTH - depth,
          exclude: config.exclude,
          skip: [...lay.points.filter(p => p !== area.path), ...lay.missing]
        }, DISCOVER_TIMEOUT_MS);
        for (const folder of answer.found) folders.set(folder.path, folder);
        if (!answer.ok) unread.push(area.path);
        if (!answer.ok || answer.unreadable) {
          unsearched.push(area.path);
          problems.push(`${answer.unreadable} folder(s) under ${area.path} could not be read${
            answer.errors.length ? ` (${answer.errors[0]})` : ''}.`);
        }
      } catch (err) {
        unread.push(area.path);
        unsearched.push(area.path);
        problems.push(`${area.path} could not be searched: ${err.message}`);
      }
    }));
    return { folders: [...folders.values()], unread, unsearched, problems };
  }

  // what is at each recorded path that is in the searched places and reachable
  async function lookAt(lay, paths, unread) {
    const byServer = new Map();
    for (const target of paths) {
      if (!lay.searched(target) || lay.reasonAway(target)) continue;
      const mount = lay.mountOf(target);
      const key = mount ? mount.point : '/';
      if (!byServer.has(key)) byServer.set(key, []);
      byServer.get(key).push(target);
    }
    const looks = {};
    await Promise.all([...byServer].map(async ([, list]) => {
      try {
        const answer = await disc(lay.serverOf(list[0]), {
          task: 'look', paths: list, exclude: config.exclude, away: lay.missing
        }, LOOK_TIMEOUT_MS);
        Object.assign(looks, answer.results);
      } catch (err) {
        for (const target of list) looks[target] = { checked: false, error: err.message };
        log.warn(`[cryoem] cryosparc: recorded folders could not be looked at: ${err.message}`);
      }
    }));
    return looks;
  }

  // the expected discs and those that hold a searched place (not the system's own)
  async function discSizes(lay) {
    const shares = [...config.mounts, ...lay.areas.map(a => a.path)]
      .map(place => lay.mountOf(place))
      .filter(m => m && m.point !== '/' && !withinAny(m.point, config.exclude) &&
        !lay.missing.some(point => isWithin(point, m.point)));
    const unique = [...new Map(shares.map(m => [m.point, m])).values()];
    const results = await Promise.all(unique.map(async mount => {
      const base = { point: mount.point, source: mount.source, type: mount.type };
      try {
        const answer = await disc(lay.serverOf(mount.point), {
          task: 'discs', points: [mount.point], exclude: config.exclude
        }, DISCS_TIMEOUT_MS);
        return { ...base, ...answer.results[mount.point] };
      } catch (err) {
        return { ...base, error: err.message };
      }
    }));
    const addedHere = addedPaths();
    const gone = lay.missing.filter(point => !addedHere.includes(point)).map(point => ({ point, error: 'not mounted' }));
    return [...results, ...gone].sort((a, b) => a.point.localeCompare(b.point));
  }

  async function ownerName(id) {
    if (!id || !client) return '';
    if (owners.has(id)) return owners.get(id);
    try {
      const user = await client.user(id);
      const full = [user.first_name, user.last_name].filter(Boolean).join(' ');
      const name = String(full || user.name || user.username || '').slice(0, 200);
      owners.set(id, name);
      return name;
    } catch (err) {
      return '';
    }
  }

  // Records cryoSPARC no longer lists: only its own "not found" for the number
  // lets a folder be shown as Deleted.
  async function confirmGone(stored, records) {
    const listed = new Set(records.map(r => r.id));
    const gone = new Set();
    for (const folder of stored) {
      const last = folder.lastRecord;
      if (!last || folder.deletedAt || listed.has(last.id) || gone.has(last.id)) continue;
      try {
        const record = await client.project(last.uid);
        if (record === null || String(record._id) !== last.id) gone.add(last.id);
      } catch (err) {
        log.warn(`[cryoem] cryosparc: could not confirm that ${last.uid} is gone: ${err.message}`);
      }
    }
    return gone;
  }

  async function doRefresh() {
    await loadSnapshot();
    await readAdded();
    const started = now();
    const lay = currentLayout();
    const lookedIn = addedPaths();

    let records = null;
    let recordsError = config.connectionProblem;
    let instanceUid = null;
    let version = null;
    if (client) {
      try {
        records = (await client.allProjects()).map(normaliseRecord);
        recordsError = '';
      } catch (err) {
        recordsError = `cryoSPARC's records could not be read: ${err.message}`;
      }
      if (records) {
        try {
          instanceUid = await client.instanceUid();
        } catch (err) {
          log.warn(`[cryoem] cryosparc: ${err.message}`);
        }
        try {
          version = await client.version();
        } catch (err) {
          version = null;
        }
      }
    }

    const search = await searchFolders(lay);
    const recorded = records ? records.map(r => r.dir).filter(Boolean) : [];
    const stored = await store.listFolders();
    const found = new Set(search.folders.map(f => f.path));
    const looks = await lookAt(lay, [...new Set(recorded)].filter(p => !found.has(p)), search.unread);
    // a folder found by the search needs no second look
    for (const folder of search.folders) {
      if (!looks[folder.path]) {
        looks[folder.path] = { checked: true, exists: true, realPath: folder.path, inode: folder.inode, marks: folder };
      }
    }
    const gone = records ? await confirmGone(stored, records) : new Set();
    const rows = buildRows({
      records, folders: search.folders, looks, stored, gone,
      layout: lay, unread: search.unread, instanceUid, now: started
    });

    const storedAt = new Map(stored.map(s => [s.path, s]));
    for (const row of rows) {
      const kept = storedAt.get(row.path);
      const mount = row.searched ? lay.mountOf(row.path) : null;
      row.mount = mount ? mount.point : null;
      // a folder with no record forgets one that now names another folder
      let lastRecord = null;
      if (row.record) lastRecord = row.keptRecord;
      else if (row.state !== 'no_record') lastRecord = (kept && kept.lastRecord) || null;
      let deletedAt = null;
      if (row.state === 'deleted') deletedAt = row.deletedAt;
      else if (!row.record && row.state !== 'no_record') deletedAt = (kept && kept.deletedAt) || null;
      row.id = await store.saveSeen({
        path: row.path,
        share: row.hasFolder && mount ? mount.source : null,
        inode: row.inode,
        lastRecord,
        deletedAt,
        hidden: row.state === 'deleted' && !row.hasFolder ? !!(kept && kept.hidden) : false
      });
      row.owner = await ownerName(row.ownerId);
      delete row.keptRecord;
    }
    // a record that has moved is no longer remembered at its old place
    if (records) {
      const shown = new Set(rows.map(r => r.path));
      const listed = new Set(records.map(r => r.id));
      await store.forgetRecord(stored
        .filter(s => !shown.has(s.path) && s.lastRecord && listed.has(s.lastRecord.id))
        .map(s => s.id));
    }

    snapshot = {
      refreshedAt: started,
      recordsAt: records ? started : (snapshot && snapshot.recordsAt) || null,
      recordsError: recordsError || '',
      instanceUid,
      version,
      rows,
      discs: await discSizes(lay),
      missing: lay.missing,
      // the added folders this reading took in
      addedRoots: lookedIn,
      // places where a project folder could be hiding unseen
      unsearched: search.unsearched,
      searchProblems: search.problems
    };
    await store.setValue('snapshot', snapshot);
  }

  // At most once a minute unless forced. Callers share a refresh under way.
  function refresh({ force = false } = {}) {
    if (refreshing) return refreshing;
    if (!force && lastRefresh && now() - lastRefresh < MIN_REFRESH_MS) return Promise.resolve();
    lastRefresh = now();
    refreshing = doRefresh()
      .catch(err => {
        lastRefresh = 0;
        throw err;
      })
      .finally(() => { refreshing = null; });
    return refreshing;
  }

  // a refresh that starts after this call: one already under way may have read
  // things before the caller asked
  async function refreshAfter() {
    if (refreshing) await refreshing.catch(() => {});
    await refresh({ force: true });
  }

  // whether a folder is there, under which real name, and still holds cs.lock;
  // checked false if it cannot be told
  async function folderAt(target) {
    await readAdded();
    const lay = currentLayout();
    if (!lay.searched(target) || lay.reasonAway(target)) return { checked: false };
    try {
      const answer = await disc(lay.serverOf(target), {
        task: 'look', paths: [target], exclude: config.exclude, away: lay.missing
      }, LOOK_TIMEOUT_MS);
      const look = answer.results[target];
      if (!look || !look.checked) return { checked: false };
      if (!look.exists) return { checked: true, exists: false };
      return { checked: true, exists: true, realPath: look.realPath, hasLock: !!(look.marks && look.marks.hasLock) };
    } catch (err) {
      return { checked: false };
    }
  }

  // where paths written in cryoSPARC's job settings really lead
  async function resolvePaths(paths) {
    await readAdded();
    const answer = await disc('job settings', {
      task: 'resolve', paths, exclude: config.exclude, away: currentLayout().missing
    }, LOOK_TIMEOUT_MS);
    return answer.results;
  }

  // what the checks before removing files need to know about a folder
  async function surroundings(id) {
    await readAdded();
    const folders = await store.listFolders();
    const folder = folders.find(f => f.id === id) || null;
    const row = snapshot && snapshot.rows.find(r => r.id === id);
    if (!row) return null;
    const gaps = linkCheckGaps(folders, id);
    if (folder && folder.countedAt !== null && folder.countedAt <= reopenedAt()) {
      gaps.push({ path: row.path, why: 'counted before an excluded place was taken off the list' });
    }
    return {
      row,
      rows: snapshot.rows,
      layout: currentLayout(),
      config,
      folder,
      figures: (folder && folder.figures) || null,
      look: await folderAt(row.path),
      gaps,
      inward: await store.linksInto(row.path, id),
      now: now(),
      maxAge: LINK_CHECK_MS
    };
  }

  // where a folder's links lead outside it, for the confirmation of a delete
  async function linksOut(id) {
    return (await store.linksFrom(id)).map(l => ({ target: l.target, links: Number(l.links) }));
  }

  // what the page knows of a folder, kept with an action's log
  async function figures(id) {
    const folder = (await store.listFolders()).find(f => f.id === id);
    const row = snapshot && snapshot.rows.find(r => r.id === id);
    if (!folder || !row) return null;
    const counted = folder.figures || {};
    const known = key => (counted[key] === undefined ? null : counted[key]);
    return {
      owner: row.owner || '',
      groupId: folder.groupId,
      files: known('files'),
      links: known('links'),
      brokenLinks: known('brokenLinks'),
      bytes: known('bytesDisc'),
      countedAt: folder.countedAt,
      countState: folder.countState
    };
  }

  // only a folder that is there, in a searched place, can be counted
  const countable = row => row.searched && row.hasFolder === true && row.state !== 'unavailable';

  function settle() {
    if (!waiting.size && !counting.size) idleWaiters.splice(0).forEach(done => done());
  }

  async function countOne(job) {
    await readAdded();
    const lay = currentLayout();
    if (lay.reasonAway(job.path) || !lay.searched(job.path)) return;
    const countedAt = now();
    let answer;
    try {
      answer = await disc(job.server, {
        task: 'count',
        folder: job.path,
        exclude: config.exclude,
        away: lay.missing,
        mountPoints: lay.points,
        deadline: Date.now() + COUNT_TIMEOUT_MS - 60 * 1000
      }, COUNT_TIMEOUT_MS);
    } catch (err) {
      // stopped because MFF may now look at less: counted again, if it still may be
      if (err.aborted) {
        job.again = true;
        return;
      }
      answer = { ok: false, error: err.message };
    }
    // a disc that left during the count: what was read proves nothing
    if (currentLayout().reasonAway(job.path)) return;
    if (!answer.ok) {
      log.warn(`[cryoem] cryosparc: ${job.path} could not be counted: ${answer.error}`);
      await store.saveCount(job.id, {
        state: 'failed', countedAt, signature: job.signature, figures: null, linksComplete: false, places: null
      });
      return;
    }
    await store.saveCount(job.id, {
      state: answer.complete ? 'ok' : 'incomplete',
      countedAt,
      signature: job.signature,
      figures: {
        ...answer.totals,
        errorCount: answer.errorCount,
        errors: answer.errors,
        timedOut: answer.timedOut,
        topItems: answer.topItems,
        nested: answer.nested,
        mountsInside: answer.mountsInside
      },
      linksComplete: answer.complete && !answer.placesCut,
      places: answer.places
    });
  }

  function pump() {
    while (counting.size < COUNTS_AT_ONCE) {
      const busy = {};
      for (const job of counting.values()) busy[job.server] = (busy[job.server] || 0) + 1;
      let next = null;
      for (const job of waiting.values()) {
        if (counting.has(job.id) || stuck.has(job.server) || (busy[job.server] || 0) >= COUNTS_PER_SERVER) continue;
        if (!next || job.priority < next.priority) next = job;
      }
      if (!next) break;
      const job = next;
      waiting.delete(job.id);
      counting.set(job.id, job);
      countOne(job)
        .catch(err => log.error(`[cryoem] cryosparc: saving the count of ${job.path} failed: ${err.message}`))
        .finally(() => {
          counting.delete(job.id);
          const again = job.again;
          if (again) waiting.set(job.id, { ...job, again: false });
          pump();
          // those waiting for the count wait for the one that is made again
          if (!again) {
            (countWaiters.get(job.id) || []).forEach(done => done());
            countWaiters.delete(job.id);
          }
          settle();
        });
    }
  }

  // Queues counts. which(row, folder) says whether and how urgently (a number,
  // lowest first; null for not at all).
  async function queue(which) {
    await loadSnapshot();
    await readAdded();
    if (!snapshot) return 0;
    const lay = currentLayout();
    const stored = new Map((await store.listFolders()).map(f => [f.id, f]));
    let added = 0;
    for (const row of snapshot.rows) {
      const folder = stored.get(row.id);
      if (!folder || !countable(row) || counting.has(row.id)) continue;
      const priority = which(row, folder);
      if (priority === null) continue;
      const earlier = waiting.get(row.id);
      if (earlier) earlier.priority = Math.min(earlier.priority, priority);
      else {
        waiting.set(row.id, {
          id: row.id, path: row.path, signature: row.signature, server: lay.serverOf(row.path), priority
        });
        added += 1;
      }
    }
    pump();
    return added;
  }

  const countEnd = id => new Promise(done => {
    if (!countWaiters.has(id)) countWaiters.set(id, []);
    countWaiters.get(id).push(done);
  });

  // a count that starts after this call; resolves false if none can be made
  async function recountNow(id) {
    if (counting.has(id)) await countEnd(id);
    const ended = countEnd(id);
    await queueRows([id]);
    if (!waiting.has(id) && !counting.has(id)) return false;
    await ended;
    return true;
  }

  // never counted first, then the oldest
  const queueStale = () => queue((row, folder) => {
    if (folder.countedAt === null) return 0;
    const stale = now() - folder.countedAt > STALE_MS || folder.countSignature !== row.signature ||
      folder.countedAt <= reopenedAt();
    return stale ? folder.countedAt : null;
  });
  // asked for by a person: ahead of the rest
  const queueRows = ids => queue(row => (ids.includes(row.id) ? -1 : null));
  const queueAll = () => queue((row, folder) => folder.countedAt || 0);

  // Is every folder found counted recently and completely enough to say that no
  // other folder's links lead somewhere? Returns what stands in the way.
  function linkCheckGaps(folders, excludeId) {
    const byId = new Map(folders.map(f => [f.id, f]));
    const gaps = [];
    for (const row of (snapshot && snapshot.rows) || []) {
      if (row.id === excludeId || !row.searched) continue;
      if (row.state === 'unavailable') {
        gaps.push({ path: row.path, why: 'its disc is not available' });
        continue;
      }
      if (row.hasFolder !== true) continue;
      const folder = byId.get(row.id);
      if (!folder || folder.countedAt === null) gaps.push({ path: row.path, why: 'never counted' });
      else if (!folder.linksComplete) gaps.push({ path: row.path, why: 'its last count was not complete' });
      else if (now() - folder.countedAt > LINK_CHECK_MS) gaps.push({ path: row.path, why: 'counted more than 24 hours ago' });
      else if (folder.countedAt <= reopenedAt()) {
        gaps.push({ path: row.path, why: 'counted before an excluded place was taken off the list' });
      }
    }
    // folders still on a list that may not be looked at: their links are unseen
    for (const root of config.outsideRoots || []) gaps.push({ path: root, why: `it is outside ${config.home}` });
    for (const folder of added) {
      const why = blockedReason(folder.path, config);
      if (why) gaps.push({ path: folder.path, why });
    }
    for (const point of (snapshot && snapshot.missing) || []) gaps.push({ path: point, why: 'disc not mounted' });
    for (const folder of addedPaths()) {
      if (!((snapshot && snapshot.addedRoots) || []).includes(folder)) {
        gaps.push({ path: folder, why: 'added since the folders were last read' });
      }
    }
    for (const area of (snapshot && snapshot.unsearched) || []) {
      gaps.push({ path: area, why: 'not all of it could be searched' });
    }
    return gaps;
  }

  const progressOf = id => (counting.has(id) ? 'counting' : (waiting.has(id) ? 'queued' : null));

  // a folder with a group that has gone, now seen again under another path
  function suggestion(row, folder, folders, shown) {
    if (folder.groupId !== null || !row.hasFolder || !folder.inode || !folder.share) return null;
    const old = folders.find(f => f.id !== folder.id && f.groupId !== null &&
      f.share === folder.share && f.inode === folder.inode && !shown.has(f.id));
    return old ? { groupId: old.groupId, fromPath: old.path } : null;
  }

  // onDisc: the listed rows that have a folder
  function rowView(row, folder, folders, onDisc) {
    const figures = folder.figures || {};
    return {
      id: row.id,
      path: row.path,
      groupId: folder.groupId,
      state: row.state,
      busy: row.busy,
      notes: row.notes,
      searched: row.searched,
      // in a folder added in MFF: no files are ever removed there
      addedHere: row.searched && !withinAny(row.path, config.roots),
      hasFolder: row.hasFolder,
      lock: row.lock,
      autodumpFailed: !!(row.record && row.record.autodumpFailed),
      mount: row.mount,
      uid: row.uid,
      uidInFolder: row.uidInFolder,
      title: row.title,
      owner: row.owner,
      deletedAt: row.deletedAt,
      earlier: row.earlier,
      counting: progressOf(row.id),
      countState: folder.countState,
      countedAt: folder.countedAt,
      files: figures.files === undefined ? null : figures.files,
      links: figures.links === undefined ? null : figures.links,
      brokenLinks: figures.brokenLinks === undefined ? null : figures.brokenLinks,
      uncheckedLinks: figures.uncheckedLinks === undefined ? null : figures.uncheckedLinks,
      bytes: figures.bytesDisc === undefined ? null : figures.bytesDisc,
      // inside another folder listed here: left out of totals
      insideAnother: onDisc.some(other => isStrictlyWithin(row.path, other.path)),
      groupSuggestion: suggestion(row, folder, folders, new Set(onDisc.map(r => r.id)))
    };
  }

  async function view() {
    await loadSnapshot();
    await readAdded();
    const folders = await store.listFolders();
    const byId = new Map(folders.map(f => [f.id, f]));
    const snapshotRows = (snapshot && snapshot.rows) || [];
    const visible = snapshotRows.filter(row => {
      const folder = byId.get(row.id);
      return folder && !(folder.hidden && row.state === 'deleted' && !row.hasFolder);
    });
    const onDisc = visible.filter(r => r.hasFolder);
    const rows = visible.map(row => rowView(row, byId.get(row.id), folders, onDisc));
    const toCount = visible.filter(countable);
    const times = toCount.map(r => byId.get(r.id).countedAt).filter(t => t !== null);
    return {
      now: now(),
      setup: {
        problems: config.problems,
        connected: !!client,
        connectionProblem: config.connectionProblem,
        searched: config.roots,
        excluded: config.exclude
      },
      addedFolders: (() => {
        const mounts = mountsReader();
        return added.map(f => ({ ...f, away: awayReason(f, mounts, config) }));
      })(),
      refreshedAt: snapshot ? snapshot.refreshedAt : null,
      recordsAt: snapshot ? snapshot.recordsAt : null,
      recordsError: snapshot ? snapshot.recordsError : config.connectionProblem,
      version: (snapshot && snapshot.version) || null,
      searchProblems: snapshot ? snapshot.searchProblems : [],
      missing: snapshot ? snapshot.missing : [],
      stuckServers: [...stuck],
      refreshing: !!refreshing,
      discs: snapshot ? snapshot.discs : [],
      scan: {
        waiting: waiting.size,
        running: counting.size,
        folders: toCount.length,
        counted: times.length,
        incomplete: toCount.filter(r => ['incomplete', 'failed'].includes(byId.get(r.id).countState)).length,
        oldestCountedAt: times.length ? Math.min(...times) : null
      },
      rows
    };
  }

  async function detail(id) {
    await loadSnapshot();
    await readAdded();
    const folders = await store.listFolders();
    const folder = folders.find(f => f.id === id);
    const row = snapshot && snapshot.rows.find(r => r.id === id);
    if (!folder || !row) return null;
    const outward = await store.linksFrom(id);
    const inward = await store.linksInto(row.path, id);
    // where this folder's links lead into another listed folder
    const intoOthers = [];
    for (const other of snapshot.rows) {
      if (other.id === id || !other.hasFolder) continue;
      const links = outward.filter(l => isWithin(l.target, other.path))
        .reduce((sum, l) => sum + Number(l.links), 0);
      if (links) intoOthers.push({ path: other.path, uid: other.uid, links });
    }
    const figures = folder.figures || {};
    return {
      id,
      outsideLinks: figures.outsideLinks === undefined ? null : figures.outsideLinks,
      outsidePlaces: outward.length,
      outsideExamples: outward.slice(0, 50).map(l => ({ target: l.target, links: Number(l.links), example: l.example })),
      linksFromOthers: inward.map(l => ({ ...l, links: Number(l.links) })),
      linksIntoOthers: intoOthers,
      linkCheckGaps: linkCheckGaps(folders, id).length,
      bytesApparent: figures.bytesApparent === undefined ? null : figures.bytesApparent,
      folderCount: figures.folders === undefined ? null : figures.folders,
      errorCount: figures.errorCount || 0,
      errors: figures.errors || [],
      timedOut: !!figures.timedOut,
      topItems: figures.topItems || [],
      nested: figures.nested || [],
      mountsInside: figures.mountsInside || [],
      cryosparcSize: folder.lastRecord ? folder.lastRecord.size : null,
      cryosparcSizeAt: folder.lastRecord ? folder.lastRecord.sizeUpdatedAt : null
    };
  }

  // the lists changed: what is running stops if MFF may now look at less, and
  // everything is read again
  if (rules) {
    rules.onChange(({ narrower }) => {
      if (narrower) underWay.forEach(control => control.abort());
      refreshAfter()
        .then(() => queueStale())
        .catch(err => log.error(`[cryoem] cryosparc refresh: ${err.message}`));
    });
  }

  return {
    setGroup: (ids, groupId) => store.setGroup(ids, groupId),
    searchedRoots,
    refreshAfter,
    folderAt,
    resolvePaths,
    surroundings,
    linksOut,
    recountNow,
    figures,
    hide: id => store.setHidden(id),
    refresh,
    queueStale,
    queueRows,
    queueAll,
    view,
    detail,
    linkCheckGaps,
    snapshot: () => snapshot,
    // resolves when no count is waiting or running (tests)
    idle: () => new Promise(done => {
      idleWaiters.push(done);
      settle();
    })
  };
}

module.exports = { createService, STALE_MS, LINK_CHECK_MS };
