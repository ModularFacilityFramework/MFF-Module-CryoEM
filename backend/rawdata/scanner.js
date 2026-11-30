// Finding the dataset folders and scanning them, in the background. The disc
// work runs in separate processes (see walk.js), one batch of directories at a
// time, so that a disc that hangs cannot stall the server. What a batch finds is
// written before the next one starts, and a scan interrupted by a restart goes
// on where it was.
//
// A disc that is not the one a folder was added from is never read as an empty
// folder: nothing on it is judged or marked gone. "Gone" is only ever said after
// the folder that held something was listed without it.
const path = require('path').posix;
const { readMounts, layout } = require('../cryosparc/mounts');
const { runWorker } = require('../cryosparc/runWorker');
const { withinAny } = require('../cryosparc/paths');
const { awayReason } = require('../folders/folders');
const { parseName } = require('./names');
const { classify, RULES_VERSION } = require('./kinds');

const TAB = 'rawdata';
const SCANS_AT_ONCE = 2;
const SCANS_PER_SERVER = 1;
const LIST_TIMEOUT_MS = 5 * 60 * 1000;
const BATCH_TIMEOUT_MS = 15 * 60 * 1000;
const BATCH_DIRS = 500;
const BATCH_ENTRIES = 20000;
const MAX_PROBLEMS = 20;
// the nightly refresh starts between these hours, server time
const NIGHT_FROM = 1;
const NIGHT_TO = 5;

const localDay = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${
  String(date.getDate()).padStart(2, '0')}`;

// the year a dataset counts as: what a person typed, else its year folder's
const yearOf = dataset => (dataset.yearEdit !== null ? dataset.yearEdit : dataset.folderYear);

// the fields shown, each from what was typed or else from the folder's name
function fieldsOf(dataset, today) {
  const guess = dataset.loose
    ? { place: '', sample: '', date: '', check: '' }
    : parseName(dataset.name, yearOf(dataset), today);
  const pick = (edit, guessed) => (edit === null ? guessed : edit);
  return {
    year: yearOf(dataset),
    place: pick(dataset.placeEdit, guess.place),
    sample: pick(dataset.sampleEdit, guess.sample),
    date: pick(dataset.dateEdit, guess.date),
    // a typed date has been looked at
    check: dataset.dateEdit === null ? guess.check : '',
    edited: ['yearEdit', 'placeEdit', 'sampleEdit', 'dateEdit'].some(k => dataset[k] !== null),
    guess: { year: dataset.folderYear, place: guess.place, sample: guess.sample, date: guess.date }
  };
}

function createScanner({
  config, folders, store, run = runWorker, mountsReader = readMounts, now = Date.now, log = console,
  batchDirs = BATCH_DIRS, batchEntries = BATCH_ENTRIES, rulesVersion = RULES_VERSION,
  // the allowed and excluded places set in the tabs (../folders/rules.js);
  // config then shows them as they are now
  rules = null
}) {
  const running = new Map();
  const stuck = new Set();
  const idleWaiters = [];
  let finding = null;
  let pumping = Promise.resolve();
  // pumps asked for and not finished
  let pumps = 0;

  // disc tasks under way, to stop them when MFF may look at less
  const underWay = new Set();
  // what may be looked at, read again before any disc work
  const readRules = async () => { if (rules) await rules.load(); };
  const away = (folder, mounts = mountsReader()) => awayReason(folder, mounts, config);
  // '' unless the dataset itself may not be looked at
  const excluded = dataset => (withinAny(dataset.path, config.exclude) ? 'it is in an excluded place' : '');
  const points = mounts => mounts.map(m => m.point);
  const serverOf = (mounts, target) => layout(mounts, { roots: [], mounts: [], exclude: [] }).serverOf(target);

  async function disc(server, input, timeoutMs) {
    if (stuck.has(server)) throw new Error('a disc of this server is not answering');
    const control = new AbortController();
    underWay.add(control);
    try {
      return await run(input, { timeoutMs, signal: control.signal });
    } catch (err) {
      if (err.stuck) {
        stuck.add(server);
        err.stuck.then(() => stuck.delete(server));
      }
      throw err;
    } finally {
      underWay.delete(control);
    }
  }

  // ---- the top two levels: which dataset folders there are ----

  async function findIn(folder) {
    await readRules();
    const mounts = mountsReader();
    if (config.unsafe || away(folder, mounts)) return;
    let answer;
    // what the listing leaves out: nothing there may be called gone
    const leftOut = config.exclude;
    try {
      answer = await disc(serverOf(mounts, folder.path), {
        task: 'containers', folder: folder.path, exclude: leftOut, mountPoints: points(mounts)
      }, LIST_TIMEOUT_MS);
    } catch (err) {
      // stopped by a change of the lists, which also asks for a new look
      if (err.aborted) return;
      answer = { ok: false, error: `The folder could not be listed: ${err.message}.` };
    }
    // a disc that left meanwhile: what was read proves nothing
    if (away(folder)) return;
    if (!answer.ok) {
      await folders.listed(folder.id, now(), answer.error);
      return;
    }
    const known = await store.listDatasets([folder.id]);
    const at = now();
    const there = new Set();
    const problems = [];
    const key = (target, loose) => `${loose ? 'loose ' : ''}${target}`;
    const listed = answer.containers.filter(c => c.ok);
    for (const container of answer.containers) {
      const where = path.join(folder.path, container.rel);
      if (!container.ok) problems.push(`${where} could not be listed (${container.error}).`);
      else if (container.error) problems.push(`${where}: ${container.error}.`);
      for (const name of container.otherDiscs || []) {
        problems.push(`${path.join(where, name)}: another disc is mounted there, so it is not listed.`);
      }
    }
    for (const container of listed) {
      const where = path.join(folder.path, container.rel);
      const add = async (name, loose) => {
        const target = loose ? where : path.join(where, name);
        there.add(key(target, loose));
        await store.seen({
          folderId: folder.id, path: target, container: container.rel, name, folderYear: container.year, loose, at
        });
      };
      for (const name of container.folders) await add(name, false);
      if (container.loose) await add('', true);
    }
    // gone only if the folder that held it was listed: itself, or, for a whole
    // year folder, the data folder above it
    const readRels = new Set(listed.map(c => c.rel));
    const presentRels = new Set(answer.containers.map(c => c.rel));
    const otherDiscs = new Set(listed.flatMap(c => (c.otherDiscs || []).map(n => path.join(folder.path, c.rel, n))));
    const gone = known.filter(d => !there.has(key(d.path, d.loose)) && !withinAny(d.path, leftOut) &&
      !withinAny(d.path, config.exclude) &&
      !withinAny(d.path, [...otherDiscs]) &&
      (readRels.has(d.container) || (readRels.has('') && !presentRels.has(d.container))));
    await store.markGone(gone.map(d => d.id), at);
    await folders.listed(folder.id, at, problems.slice(0, MAX_PROBLEMS).join(' '));
  }

  // looks for dataset folders in every data folder (or in one); callers share a
  // look under way
  function findDatasets(onlyId = null) {
    if (finding && onlyId === null) return finding;
    const before = finding || Promise.resolve();
    const task = before.catch(() => {}).then(async () => {
      for (const folder of await folders.list(TAB)) {
        if (onlyId === null || folder.id === onlyId) await findIn(folder);
      }
    }).finally(() => { if (finding === task) finding = null; });
    finding = task;
    return task;
  }

  // ---- scanning one dataset ----

  async function applyListing({ dataset, dir, result, tree, runNo, problems, progress, leftOut }) {
    const at = now();
    const folderNames = dir.rel ? dir.rel.split('/') : [];
    const here = path.join(dataset.path, dir.rel);
    const existing = new Map((await store.dirFiles(dir.id)).map(f => [f.name, f]));
    const added = [];
    const changed = [];
    for (const [name, size, mtime, isLink] of result.files) {
      const kind = classify(name, folderNames, !!isLink);
      const old = existing.get(name);
      if (!old) added.push({ name, size, mtime, kind });
      else if (old.size !== size || old.mtime !== mtime || old.kind !== kind || old.goneSince !== null) {
        changed.push({ name, size, mtime, kind });
      }
      existing.delete(name);
    }
    // what was passed over on purpose has not disappeared
    const passedOver = new Set(result.skipped.map(s => s[0]));
    const lost = name => !passedOver.has(name) && !withinAny(path.join(here, name), leftOut) &&
      !withinAny(path.join(here, name), config.exclude);
    const gone = [...existing.values()].filter(f => f.goneSince === null && lost(f.name)).map(f => f.name);

    const children = tree.childrenOf(dir.id);
    const listed = new Set(result.dirs.map(d => d[0]));
    const vanished = [...children.values()].filter(c => c.goneSince === null && !listed.has(c.name) && lost(c.name));
    const subtree = start => [start, ...[...tree.childrenOf(start.id).values()].flatMap(subtree)];
    const goneDirs = vanished.flatMap(subtree).filter(d => d.goneSince === null);

    await store.transaction(async connection => {
      await store.writeFiles(connection, dir.id, { added, changed, gone }, at);
      const back = [];
      for (const [name] of result.dirs) {
        const child = children.get(name);
        if (!child) tree.add(await store.addDir(connection, dataset.id, dir, name));
        else if (child.goneSince !== null) {
          back.push(child.id);
          child.goneSince = null;
          child.mtimeNs = null;
        }
      }
      await store.dirsBack(connection, back);
      await store.dirsGone(connection, goneDirs.map(d => d.id), at);
      // with something passed over or unread, it is listed again after a restart
      const whole = !result.badNames && !result.skipped.length;
      await store.dirListed(connection, dir.id, { run: whole ? runNo : 0, mtimeNs: result.mtime, mtime: result.changed });
    });
    for (const d of goneDirs) { d.goneSince = at; d.mtimeNs = null; }
    dir.run = runNo;
    dir.state = 'ok';

    if (result.badNames) problems.push(`${here}: ${result.badNames} name(s) are not readable text and are not recorded.`);
    for (const [name, why] of result.skipped) problems.push(`${path.join(here, name)}: ${why}.`);
    progress.files += result.files.length;
  }

  function makeTree(rows) {
    const children = new Map();
    const byId = new Map();
    const childrenOf = id => {
      if (!children.has(id)) children.set(id, new Map());
      return children.get(id);
    };
    const add = d => {
      byId.set(d.id, d);
      if (d.parentId) childrenOf(d.parentId).set(d.name, d);
    };
    rows.forEach(add);
    return { byId, childrenOf, add };
  }

  async function scan(dataset, folder, job) {
    const mode = dataset.scanState === 'never' || dataset.scanWanted === 'full' ? 'full' : 'quick';
    const resumed = dataset.runOpen && dataset.runMode === mode;
    const runNo = resumed ? dataset.run : dataset.run + 1;
    const started = resumed && dataset.runStarted ? dataset.runStarted : now();
    await store.startRun(dataset.id, runNo, mode, started);
    if (dataset.scanState !== 'never' && dataset.rulesVersion !== rulesVersion) {
      await store.reclassify(dataset.id, classify, rulesVersion);
    }
    const tree = makeTree(await store.dirs(dataset.id));
    let root = [...tree.byId.values()].find(d => d.parentId === 0);
    if (!root) {
      root = await store.addDir(null, dataset.id, null, '');
      tree.add(root);
    }
    const problems = [];
    const queue = [root];
    // the directories under a data or year folder are datasets of their own
    const below = dir => (dataset.loose ? [] : [...tree.childrenOf(dir.id).values()].filter(d => d.goneSince === null));

    const fail = async why => {
      await store.totals(dataset.id);
      await store.failRun(dataset.id, [why, ...problems].slice(0, MAX_PROBLEMS));
    };

    while (queue.length) {
      if (job.stop) {
        await fail('Stopped before it finished.');
        return;
      }
      // done before a restart
      while (resumed && queue.length && queue[0].run === runNo) queue.push(...below(queue.shift()));
      if (!queue.length) break;
      const batch = queue.slice(0, batchDirs);
      await readRules();
      const mounts = mountsReader();
      let why = away(folder, mounts) || excluded(dataset);
      let answer = null;
      const leftOut = config.exclude;
      if (!why) {
        try {
          answer = await disc(job.server, {
            task: 'walk',
            root: dataset.path,
            queue: batch.map(d => ({ key: d.id, rel: d.rel, mtime: d.mtimeNs })),
            full: mode === 'full',
            loose: dataset.loose,
            exclude: leftOut,
            mountPoints: points(mounts),
            maxEntries: batchEntries,
            deadline: Date.now() + BATCH_TIMEOUT_MS - 60 * 1000,
            now: now()
          }, BATCH_TIMEOUT_MS);
        } catch (err) {
          // stopped by a change of the lists: the batch is looked at afresh
          if (err.aborted) continue;
          await fail(`The scan stopped: ${err.message}.`);
          return;
        }
        // a disc that left during the batch: what was read proves nothing
        why = away(folder) || excluded(dataset);
      }
      if (why) {
        await fail(`The scan stopped: ${why}.`);
        return;
      }
      if (answer.rootState !== 'ok' || !answer.done) {
        await fail(`The dataset folder could not be opened (${answer.rootState}).`);
        return;
      }
      queue.splice(0, answer.done);
      for (const result of answer.results) {
        const dir = tree.byId.get(result.key);
        const shown = path.join(dataset.path, dir.rel);
        job.progress.dirs += 1;
        if (result.status === 'listed') {
          await applyListing({ dataset, dir, result, tree, runNo, problems, progress: job.progress, leftOut });
          queue.push(...below(dir));
        } else if (result.status === 'unchanged') {
          await store.transaction(connection => store.dirUnchanged(connection, dir.id, runNo));
          dir.run = runNo;
          dir.state = 'ok';
          queue.push(...below(dir));
        } else if (result.status === 'excluded') {
          problems.push(`${shown}: a place MFF must not touch.`);
        } else {
          await store.transaction(connection => store.dirUnreadable(connection, dir.id));
          dir.state = 'unreadable';
          problems.push(result.status === 'missing'
            ? `${shown} disappeared during the scan; its records are unchanged.`
            : `${shown} could not be read (${result.error}); its records are unchanged.`);
        }
      }
    }
    await store.totals(dataset.id);
    const shownProblems = problems.length > MAX_PROBLEMS
      ? [...problems.slice(0, MAX_PROBLEMS - 1), `And ${problems.length - MAX_PROBLEMS + 1} more.`]
      : problems;
    await store.finishRun(dataset.id, {
      state: problems.length ? 'incomplete' : 'complete',
      at: now(),
      seconds: Math.max(0, Math.round((now() - started) / 1000)),
      mode,
      rulesVersion,
      problems: shownProblems,
      again: job.again
    });
  }

  // ---- the queue ----

  function settle() {
    if (!running.size && !pumps) idleWaiters.splice(0).forEach(done => done());
  }

  async function startWaiting() {
    await readRules();
    if (config.unsafe) return;
    const wanted = await store.wanted();
    if (!wanted.length) return;
    const added = new Map((await folders.list(TAB)).map(f => [f.id, f]));
    const mounts = mountsReader();
    for (const dataset of wanted) {
      if (running.has(dataset.id)) continue;
      const folder = added.get(dataset.folderId);
      // not on MFF's list any more, not found, or its disc away: not scanned
      if (!folder || dataset.goneSince !== null || away(folder, mounts) || excluded(dataset)) {
        await store.unwant([dataset.id]);
        continue;
      }
      const server = serverOf(mounts, dataset.path);
      const onServer = [...running.values()].filter(j => j.server === server).length;
      if (running.size >= SCANS_AT_ONCE || onServer >= SCANS_PER_SERVER || stuck.has(server)) continue;
      const job = {
        id: dataset.id, folderId: dataset.folderId, server, stop: false, again: null,
        mode: dataset.scanState === 'never' ? 'full' : dataset.scanWanted,
        since: now(), progress: { dirs: 0, files: 0 }
      };
      running.set(dataset.id, job);
      scan(dataset, folder, job)
        .catch(async err => {
          log.error(`[cryoem] rawdata: the scan of dataset ${dataset.id} failed: ${err.stack || err.message}`);
          await store.failRun(dataset.id, [`The scan failed: ${err.message}.`]);
        })
        .catch(err => log.error(`[cryoem] rawdata: ${err.message}`))
        .finally(() => {
          running.delete(dataset.id);
          pump();
        });
    }
  }

  function pump() {
    pumps += 1;
    pumping = pumping.then(startWaiting)
      .catch(err => log.error(`[cryoem] rawdata: the scan queue: ${err.message}`))
      .finally(() => {
        pumps -= 1;
        settle();
      });
    return pumping;
  }

  async function request(ids, mode) {
    const later = [];
    for (const id of ids) {
      const job = running.get(id);
      // a full scan asked for while a quick one runs comes after it
      if (!job) later.push(id);
      else if (mode === 'full' && job.mode !== 'full') job.again = 'full';
    }
    await store.want(later, mode, now());
    pump();
    return ids.length;
  }

  // takes scans off the list; one running stops after its current batch
  async function stop(which = () => true) {
    const wanted = await store.wanted();
    const idle = [];
    for (const dataset of wanted.filter(which)) {
      const job = running.get(dataset.id);
      if (job) {
        job.stop = true;
        job.again = null;
      } else idle.push(dataset.id);
    }
    await store.unwant(idle);
    return wanted.filter(which).length;
  }

  async function reclassifyStale() {
    const added = await folders.list(TAB);
    for (const dataset of await store.listDatasets(added.map(f => f.id))) {
      if (running.has(dataset.id) || dataset.scanWanted || dataset.scannedAt === null ||
        dataset.rulesVersion === rulesVersion) continue;
      await store.reclassify(dataset.id, classify, rulesVersion);
      await store.totals(dataset.id);
    }
  }

  // ---- the nightly quick refresh of the current year ----

  const nightlySettings = async () => ({
    on: false, lastDay: null, lastAt: null, note: '', ...(await store.getValue('nightly'))
  });

  async function setNightly(on) {
    await store.setValue('nightly', { ...(await nightlySettings()), on: !!on });
  }

  // called every few minutes; does its work once a night, if switched on
  async function nightly() {
    const settings = await nightlySettings();
    const date = new Date(now());
    const day = localDay(date);
    if (!settings.on || date.getHours() < NIGHT_FROM || date.getHours() >= NIGHT_TO || settings.lastDay === day) {
      return null;
    }
    // written first: a failure is not tried again all night
    await store.setValue('nightly', { ...settings, lastDay: day, lastAt: now(), note: 'Started.' });
    await findDatasets();
    await readRules();
    const added = new Map((await folders.list(TAB)).map(f => [f.id, f]));
    const mounts = mountsReader();
    const ids = (await store.listDatasets([...added.keys()]))
      .filter(d => d.goneSince === null && yearOf(d) === date.getFullYear() && !away(added.get(d.folderId), mounts) &&
        !excluded(d))
      .map(d => d.id);
    await request(ids, 'quick');
    const note = `${ids.length} dataset(s) of ${date.getFullYear()} queued.`;
    await store.setValue('nightly', { ...(await nightlySettings()), lastDay: day, lastAt: now(), note });
    return ids.length;
  }

  // the lists changed: what is running stops if MFF may now look at less, and
  // the data folders are listed again
  if (rules) {
    rules.onChange(({ narrower }) => {
      if (narrower) underWay.forEach(control => control.abort());
      Promise.resolve(finding).catch(() => {}).then(() => findDatasets())
        .catch(err => log.error(`[cryoem] rawdata: looking for datasets: ${err.message}`));
    });
  }

  return {
    findDatasets,
    request,
    stop,
    pump,
    nightly,
    nightlySettings,
    setNightly,
    reclassifyStale,
    // after a restart: scans asked for and not finished
    async resume() {
      await pump();
      await reclassifyStale();
    },
    away,
    excluded,
    running: () => [...running.values()].map(j => ({ id: j.id, since: j.since, ...j.progress })),
    finding: () => !!finding,
    stuckServers: () => [...stuck],
    // resolves when no scan is running or about to start (tests)
    idle: () => new Promise(done => {
      idleWaiters.push(done);
      settle();
    })
  };
}

module.exports = { createScanner, fieldsOf, yearOf, TAB };
