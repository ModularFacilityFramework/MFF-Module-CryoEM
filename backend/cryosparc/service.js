// The cryoSPARC page's data: reads cryoSPARC's records, looks at the folders,
// checks the discs and counts folders in the background. Everything slow is
// saved, so the page shows the last figures at once.
//
// What is looked at: each project folder cryoSPARC records, if it is inside
// /home, and the folders added in MFF, which are searched for more. A disc that
// is missing is found by itself (see mounts.js): nothing on it is judged,
// counted over or forgotten.
const path = require('path').posix;
const { layout, readMounts, sameDisc } = require('./mounts');
const { runWorker, isStopping, refuseWhenStopping } = require('./runWorker');
const { buildRows, normaliseRecord, COUNT_RULES } = require('./inventory');
const { isWithin, isStrictlyWithin } = require('./paths');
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
// folder levels below an added folder
const MAX_DEPTH = 6;

// the rows of the last reading that the page shows: a deleted project that was
// hidden, with no folder left, is not among them
//   folders  the store's folder rows
function shownRows(rows, folders) {
  const byId = new Map(folders.map(f => [f.id, f]));
  return rows.filter(row => {
    const folder = byId.get(row.id);
    return folder && !(folder.hidden && row.state === 'deleted' && !row.hasFolder);
  });
}

function createService({
  config, client, store, run = runWorker, mountsReader = readMounts, now = Date.now, log = console,
  // the folders added in MFF, searched for projects
  addedFolders = async () => [],
  // the Raw data tab's folders: no project holding one has files removed
  rawFolders = async () => []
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
  // folder id -> those waiting for its next count to end
  const countWaiters = new Map();

  let added = [];
  // an added folder outside /home (from an earlier version) is not searched
  const addedPaths = () => added.filter(f => !blockedReason(f.path, config)).map(f => f.path);

  // read again before any disc work
  async function readAdded() {
    added = await addedFolders();
  }

  // An added folder whose disc is not the one it was added from counts as away.
  // So does a disc that project folders were seen on and that has gone, leaving
  // nothing mounted at its place
  function currentLayout() {
    const mounts = mountsReader();
    const searched = addedPaths();
    const away = added.filter(f => searched.includes(f.path) && awayReason(f, mounts, config)).map(f => f.path);
    const gone = ((snapshot && snapshot.lostDiscs) || []).filter(point => !mounts.some(m => m.point === point));
    return layout(mounts, { roots: searched, home: config.home }, [...new Set([...away, ...gone])]);
  }

  function noteStuck(server, err) {
    if (!err.stuck) return;
    stuck.add(server);
    err.stuck.then(() => stuck.delete(server));
  }

  async function disc(server, input, timeoutMs) {
    if (stuck.has(server)) throw new Error('a disc of this server is not answering');
    try {
      return await run(input, { timeoutMs });
    } catch (err) {
      noteStuck(server, err);
      throw err;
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

  // what is at each recorded path that is inside /home and reachable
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
          task: 'look', paths: list, away: lay.missing
        }, LOOK_TIMEOUT_MS);
        Object.assign(looks, answer.results);
      } catch (err) {
        for (const target of list) looks[target] = { checked: false, error: err.message };
        log.warn(`[cryoem] cryosparc: recorded folders could not be looked at: ${err.message}`);
      }
    }));
    return looks;
  }

  // the discs holding added folders and project folders (not the system's own)
  async function discSizes(lay, rows) {
    const shares = [...lay.areas.map(a => a.path), ...rows.filter(r => r.hasFolder).map(r => r.path)]
      .map(place => lay.mountOf(place))
      .filter(m => m && m.point !== '/' && !lay.missing.some(point => isWithin(point, m.point)));
    const unique = [...new Map(shares.map(m => [m.point, m])).values()];
    const results = await Promise.all(unique.map(async mount => {
      const base = { point: mount.point, source: mount.source, type: mount.type };
      try {
        const answer = await disc(lay.serverOf(mount.point), {
          task: 'discs', points: [mount.point]
        }, DISCS_TIMEOUT_MS);
        return { ...base, ...answer.results[mount.point] };
      } catch (err) {
        return { ...base, error: err.message };
      }
    }));
    return results.sort((a, b) => a.point.localeCompare(b.point));
  }

  // The mount points that folders listed here were seen on and where nothing is
  // mounted now, with those of added folders that are away
  function lostDiscs(rows, memory, mounts) {
    const mounted = new Set(mounts.map(m => m.point));
    const lost = rows.map(row => memory.get(row.path))
      .filter(kept => kept && kept.discPoint && kept.discPoint !== '/' && !mounted.has(kept.discPoint))
      .map(kept => kept.discPoint);
    return [...new Set(lost)].sort();
  }

  // a cryoSPARC user, with only what the page uses: null when it cannot be read now
  async function person(id) {
    if (!id || !client) return null;
    if (owners.has(id)) return owners.get(id);
    try {
      const user = await client.user(id);
      const full = [user.first_name, user.last_name].filter(Boolean).join(' ');
      const found = {
        name: String(full || user.name || user.username || '').slice(0, 200),
        login: String(user.name || user.username || '').slice(0, 120),
        emails: (Array.isArray(user.emails) ? user.emails : [])
          .map(e => e && e.address).filter(e => typeof e === 'string').slice(0, 5)
      };
      owners.set(id, found);
      return found;
    } catch (err) {
      return null;
    }
  }

  async function ownerName(id) {
    const user = await person(id);
    return user ? user.name : '';
  }

  // Who a project is shared with, MFF's own cryoSPARC account left out. One
  // cryoSPARC cannot name stays in the list and says so
  async function sharedWith(members, self) {
    const levels = new Map();
    for (const id of members.readOnly) levels.set(id, 'read');
    for (const id of members.full) levels.set(id, 'full');
    const own = String((config.connection && config.connection.email) || '').toLowerCase();
    const shared = [];
    for (const [id, level] of levels) {
      if (id === self) continue;
      const user = await person(id);
      // should the account's id not be had, its sign-in address says which it is
      if (user && own && user.emails.some(e => e.toLowerCase() === own)) continue;
      shared.push(user ? { ...user, level }
        : { name: '', login: id.slice(0, 120), emails: [], level, unknown: true });
    }
    return shared.sort((a, b) => String(a.name || a.login).localeCompare(String(b.name || b.login), 'en',
      { numeric: true, sensitivity: 'base' }));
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
        const readOnlyName = (config.connection || {}).readOnlyName;
        records = (await client.allProjects()).map(r => normaliseRecord(r, readOnlyName));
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
    // a reading cut short by a restart is not kept
    refuseWhenStopping();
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

    let self = null;
    if (records && typeof client.ownId === 'function') {
      try {
        self = await client.ownId();
      } catch (err) {
        log.warn(`[cryoem] cryosparc: ${err.message}`);
      }
    }

    const storedAt = new Map(stored.map(s => [s.path, s]));
    // path -> the disc kept for it, as it will be after this reading
    const memory = new Map(stored.map(s => [s.path, { share: s.share, discPoint: s.discPoint }]));
    for (const row of rows) {
      const kept = storedAt.get(row.path);
      const mount = row.searched ? lay.mountOf(row.path) : null;
      row.mount = mount ? mount.point : null;
      const seenOn = row.seenFiles && mount ? mount : null;
      if (seenOn) memory.set(row.path, { share: seenOn.source, discPoint: seenOn.point });
      // a folder with no record forgets one that now names another folder
      let lastRecord = null;
      if (row.record) lastRecord = row.keptRecord;
      else if (row.state !== 'no_record') lastRecord = (kept && kept.lastRecord) || null;
      let deletedAt = null;
      if (row.state === 'deleted') deletedAt = row.deletedAt;
      else if (!row.record && row.state !== 'no_record') deletedAt = (kept && kept.deletedAt) || null;
      row.id = await store.saveSeen({
        path: row.path,
        share: seenOn ? seenOn.source : null,
        discPoint: seenOn ? seenOn.point : null,
        inode: row.inode,
        lastRecord,
        deletedAt,
        hidden: row.state === 'deleted' && !row.hasFolder ? !!(kept && kept.hidden) : false
      });
      row.owner = await ownerName(row.ownerId);
      row.shared = row.members ? await sharedWith(row.members, self) : null;
      delete row.members;
      delete row.keptRecord;
      delete row.seenFiles;
    }
    // a record that has moved is no longer remembered at its old place
    if (records) {
      const shown = new Set(rows.map(r => r.path));
      const listed = new Set(records.map(r => r.id));
      await store.forgetRecord(stored
        .filter(s => !shown.has(s.path) && s.lastRecord && listed.has(s.lastRecord.id))
        .map(s => s.id));
    }

    const lost = lostDiscs(rows, memory, mountsReader());
    snapshot = {
      refreshedAt: started,
      recordsAt: records ? started : (snapshot && snapshot.recordsAt) || null,
      recordsError: recordsError || '',
      instanceUid,
      version,
      rows,
      discs: [
        ...await discSizes(lay, rows),
        ...lost.map(point => ({ point, error: 'not mounted' }))
      ],
      lostDiscs: lost,
      // added folders that are away, and mount points that have gone
      missing: [...new Set([...lay.missing.filter(point => addedPaths().includes(point)), ...lost])],
      // the added folders this reading took in
      addedRoots: lookedIn,
      // places where a project folder could be hiding unseen
      unsearched: search.unsearched,
      searchProblems: search.problems
    };
    refuseWhenStopping();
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

  // Staff remove a disc that is not coming back: the folders seen on it forget
  // it, so it is no longer reported as not mounted. Only MFF's memory changes;
  // figures, groups and counted links stay. null if the disc is not one reported
  // missing, or is mounted now
  async function forgetDisc(point) {
    // a reading under way would store the list it started from
    if (refreshing) await refreshing.catch(() => {});
    await loadSnapshot();
    await readAdded();
    if (!snapshot || !(snapshot.lostDiscs || []).includes(point)) return null;
    if (mountsReader().some(mount => mount.point === point)) return null;
    const folders = await store.forgetDisc(point);
    const other = value => value !== point;
    snapshot = {
      ...snapshot,
      lostDiscs: snapshot.lostDiscs.filter(other),
      // an added folder at that place stays missing: it has its own removal
      missing: snapshot.missing.filter(value => other(value) || addedPaths().includes(value)),
      discs: snapshot.discs.filter(d => other(d.point))
    };
    await store.setValue('snapshot', snapshot);
    return folders;
  }

  // whether a folder is there, under which real name, and still holds cs.lock;
  // checked false if it cannot be told. Without cryoSPARC's files in it, that
  // can be told only while the disc they were seen on is mounted there
  async function folderAt(target) {
    await readAdded();
    const lay = currentLayout();
    if (!lay.searched(target) || lay.reasonAway(target)) return { checked: false };
    const kept = (await store.listFolders()).find(f => f.path === target);
    try {
      const answer = await disc(lay.serverOf(target), {
        task: 'look', paths: [target], away: lay.missing
      }, LOOK_TIMEOUT_MS);
      const look = answer.results[target];
      if (!look || !look.checked) return { checked: false };
      // asked after the look, so that a disc that left during it is noticed
      if (!look.marks && !(kept && kept.share && sameDisc(currentLayout().mountOf(target), kept))) {
        return { checked: false };
      }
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
      task: 'resolve', paths, away: currentLayout().missing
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
    if (folder && folder.countedAt !== null && oldRules(folder)) gaps.push({ path: row.path, why: OLD_COUNT });
    return {
      row,
      rows: snapshot.rows,
      layout: currentLayout(),
      config,
      folder,
      rawFolders: (await rawFolders()).map(f => f.path),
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
    const kept = (await store.listFolders()).find(f => f.id === job.id);
    // counted only on the disc cryoSPARC's files were last seen on, so that an
    // empty folder left by a missing disc never replaces its figures
    const onItsDisc = () => !kept || !kept.share || sameDisc(currentLayout().mountOf(job.path), kept);
    if (!onItsDisc()) return;
    const countedAt = now();
    let answer;
    try {
      answer = await disc(job.server, {
        task: 'count',
        folder: job.path,
        away: lay.missing,
        mountPoints: lay.points,
        deadline: Date.now() + COUNT_TIMEOUT_MS - 60 * 1000
      }, COUNT_TIMEOUT_MS);
    } catch (err) {
      // cut short by a restart: the earlier figures stay
      if (err.stopped) return;
      answer = { ok: false, error: err.message };
    }
    // a disc that left during the count: what was read proves nothing
    if (currentLayout().reasonAway(job.path) || !onItsDisc()) return;
    if (!answer.ok) {
      log.warn(`[cryoem] cryosparc: ${job.path} could not be counted: ${answer.error}`);
      await store.saveCount(job.id, {
        state: 'failed', countedAt, signature: job.signature, figures: null, linksComplete: false, places: null
      });
      return;
    }
    // a disc seen inside it earlier and gone now would be counted as empty:
    // the earlier figures and links are kept
    const gone = discsGoneFrom(kept, lay);
    if (gone.length) {
      log.warn(`[cryoem] cryosparc: ${job.path}: not counted over, as ${gone.join(', ')} inside it is not mounted`);
      await store.saveCount(job.id, {
        state: 'incomplete', countedAt, signature: job.signature, figures: null, linksComplete: false, places: null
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

  // mount points an earlier count found inside the folder, where nothing is
  // mounted now
  const discsGoneFrom = (folder, lay) => ((folder && folder.figures && folder.figures.mountsInside) || [])
    .filter(point => !lay.points.includes(point));

  function pump() {
    while (!isStopping() && counting.size < COUNTS_AT_ONCE) {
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
          pump();
          (countWaiters.get(job.id) || []).forEach(done => done());
          countWaiters.delete(job.id);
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
    const stale = now() - folder.countedAt > STALE_MS || folder.countSignature !== row.signature;
    return stale ? folder.countedAt : null;
  });
  // asked for by a person: ahead of the rest
  const queueRows = ids => queue(row => (ids.includes(row.id) ? -1 : null));
  const queueAll = () => queue((row, folder) => folder.countedAt || 0);

  const OLD_COUNT = 'counted by an earlier version of MFF';
  const oldRules = folder => !String(folder.countSignature || '').startsWith(COUNT_RULES);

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
      else if (oldRules(folder)) gaps.push({ path: row.path, why: OLD_COUNT });
    }
    // added folders that may not be looked at: their links are unseen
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
  function rowView(row, folder, folders, onDisc, lay) {
    const figures = folder.figures || {};
    const gone = discsGoneFrom(folder, lay);
    return {
      id: row.id,
      path: row.path,
      groupId: folder.groupId,
      state: row.state,
      busy: row.busy,
      notes: gone.length
        ? [...row.notes, `Not mounted now: ${gone.join(', ')}, seen inside it earlier. Its last figures are kept.`]
        : row.notes,
      searched: row.searched,
      hasFolder: row.hasFolder,
      lock: row.lock,
      autodumpFailed: !!(row.record && row.record.autodumpFailed),
      mount: row.mount,
      uid: row.uid,
      uidInFolder: row.uidInFolder,
      title: row.title,
      owner: row.owner,
      shared: row.shared || null,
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
    const visible = shownRows(snapshotRows, folders);
    const onDisc = visible.filter(r => r.hasFolder);
    const lay = currentLayout();
    const rows = visible.map(row => rowView(row, byId.get(row.id), folders, onDisc, lay));
    const toCount = visible.filter(countable);
    const times = toCount.map(r => byId.get(r.id).countedAt).filter(t => t !== null);
    return {
      now: now(),
      setup: {
        connected: !!client,
        connectionProblem: config.connectionProblem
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

  // where project folders are: the added folders, and the folders holding the
  // projects there are
  const projectAreas = () => [...new Set([
    ...addedPaths(),
    ...((snapshot && snapshot.rows) || []).filter(r => r.hasFolder).map(r => path.dirname(r.path))
      .filter(folder => isStrictlyWithin(folder, config.home))
  ])];

  return {
    setGroup: (ids, groupId) => store.setGroup(ids, groupId),
    projectAreas,
    refreshAfter,
    forgetDisc,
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

module.exports = { createService, shownRows, STALE_MS, LINK_CHECK_MS };
