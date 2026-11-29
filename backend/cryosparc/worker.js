// Everything that touches the project discs runs here, in a separate process
// (see runWorker.js): a network disc that hangs can then stall only this
// process, never the MFF server. The task comes as JSON on stdin and the
// answer goes as JSON to stdout. It only ever reads.
//
// Rules: links are never walked into; nothing in an excluded place is looked
// at, not even to see whether it exists.
const fs = require('fs');
const os = require('os');
const path = require('path').posix;
const { isWithin, withinAny } = require('./paths');

const LOCK_FILE = 'cs.lock';
const PROJECT_FILE = 'project.json';
const JOB_DIR = /^J\d+/;
const UID = /^P\d+$/;
const MAX_PROJECT_JSON = 8 * 1024 * 1024;
const MAX_LINK_PLACES = 20000;
const MAX_HOPS = 40;
const MAX_LISTED = 200;

const errorText = err => `${err.code || err.message} ${err.path || ''}`.trim();

// { uid, lockUid, hasLock, hasJson } of a folder holding the named entries
function projectMarks(dir, names) {
  const marks = { hasLock: false, hasJson: false, lockUid: null, uid: null };
  if (names.includes(LOCK_FILE)) {
    const file = path.join(dir, LOCK_FILE);
    if (fs.lstatSync(file).isFile()) {
      marks.hasLock = true;
      marks.lockUid = fs.readFileSync(file, 'utf8').split('\n')[0].trim() || null;
    }
  }
  if (names.includes(PROJECT_FILE)) {
    const file = path.join(dir, PROJECT_FILE);
    const stat = fs.lstatSync(file);
    if (stat.isFile() && stat.size <= MAX_PROJECT_JSON) {
      try {
        const data = JSON.parse(fs.readFileSync(file, 'utf8'));
        // another program's project.json does not carry such an id
        if (data && typeof data.uid === 'string' && UID.test(data.uid)) {
          marks.hasJson = true;
          marks.uid = data.uid;
        }
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
      }
    }
  }
  return marks.hasLock || marks.hasJson ? marks : null;
}

// Follows a path the way the system would, one step at a time, so that nothing
// excluded or unavailable is ever looked at. `via` collects every link passed
// through on the way: removing a folder that holds one of them breaks the path.
function makeResolver({ exclude, away }) {
  const seen = new Map();
  function look(file) {
    let entry = seen.get(file);
    if (entry) return entry;
    try {
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) entry = { link: fs.readlinkSync(file) };
      else entry = { dir: stat.isDirectory() };
    } catch (err) {
      entry = { error: err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'missing' : 'unchecked' };
    }
    if (seen.size < 200000) seen.set(file, entry);
    return entry;
  }
  return function resolve(start) {
    let rest = start.split('/').filter(Boolean);
    let current = '/';
    let isDir = true;
    let hops = 0;
    const via = [];
    const stop = (status, next) => ({ status, path: path.join(next, ...rest), isDir: false, via });
    while (rest.length) {
      const part = rest.shift();
      if (part === '.') continue;
      if (part === '..') { current = path.dirname(current); isDir = true; continue; }
      const next = path.join(current, part);
      if (withinAny(next, exclude) || withinAny(next, away)) return stop('unchecked', next);
      const entry = look(next);
      if (entry.error) return stop(entry.error, next);
      if (entry.link !== undefined) {
        hops += 1;
        if (hops > MAX_HOPS) return stop('missing', next);
        via.push(next);
        if (entry.link.startsWith('/')) current = '/';
        rest = [...entry.link.split('/').filter(Boolean), ...rest];
        continue;
      }
      current = next;
      isDir = entry.dir;
    }
    return { status: 'ok', path: current, isDir, via };
  };
}

// Project folders under one area: a folder holding cs.lock or a cryoSPARC
// project.json. Job folders are not searched, other discs are other areas.
function discover({ area, maxDepth, exclude, skip }) {
  const found = [];
  const errors = [];
  let unreadable = 0;
  const resolve = makeResolver({ exclude, away: [] });
  const start = resolve(area);
  if (start.status !== 'ok' || !start.isDir) return { found, errors: [`${area}: not found`], unreadable: 1, ok: false };
  const stack = [{ shown: area, real: start.path, depth: 0 }];
  while (stack.length) {
    const { shown, real, depth } = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(real, { withFileTypes: true });
    } catch (err) {
      unreadable += 1;
      if (errors.length < 5) errors.push(errorText(err));
      continue;
    }
    const names = entries.map(e => e.name);
    try {
      const marks = projectMarks(real, names);
      if (marks) {
        const stat = fs.lstatSync(real);
        found.push({ path: real, shownPath: shown, inode: String(stat.ino), ...marks });
      }
    } catch (err) {
      unreadable += 1;
      if (errors.length < 5) errors.push(errorText(err));
    }
    if (depth >= maxDepth) continue;
    for (const entry of entries) {
      if (!entry.isDirectory() || JOB_DIR.test(entry.name)) continue;
      const child = path.join(real, entry.name);
      if (withinAny(child, exclude) || skip.includes(child)) continue;
      stack.push({ shown: path.join(shown, entry.name), real: child, depth: depth + 1 });
    }
  }
  return { found, errors, unreadable, ok: true };
}

// What is at each recorded path: { exists, realPath, isDir, inode, marks }
function look({ paths, exclude, away }) {
  const resolve = makeResolver({ exclude, away });
  const results = {};
  for (const target of paths) {
    const at = resolve(target);
    if (at.status === 'unchecked') { results[target] = { checked: false }; continue; }
    if (at.status !== 'ok' || !at.isDir) {
      results[target] = { checked: true, exists: false };
      continue;
    }
    try {
      const names = fs.readdirSync(at.path);
      results[target] = {
        checked: true,
        exists: true,
        realPath: at.path,
        inode: String(fs.lstatSync(at.path).ino),
        marks: projectMarks(at.path, names)
      };
    } catch (err) {
      results[target] = { checked: false, error: errorText(err) };
    }
  }
  return { results };
}

// One pass over a project folder.
function count({ folder, exclude, away, mountPoints, deadline }) {
  const resolve = makeResolver({ exclude, away });
  const totals = {
    files: 0, folders: 0, links: 0, brokenLinks: 0, uncheckedLinks: 0, outsideLinks: 0,
    bytesDisc: 0, bytesApparent: 0
  };
  const errors = [];
  let errorCount = 0;
  const fail = err => {
    errorCount += 1;
    if (errors.length < 5) errors.push(errorText(err));
  };
  const hardLinked = new Set();
  const nested = [];
  const mountsInside = [];
  const excludedInside = [];
  const topItems = [];
  // where links in this folder lead outside it: folder -> { links, example }
  const places = new Map();
  let placesCut = false;
  let timedOut = false;

  const root = resolve(folder);
  if (root.status !== 'ok' || !root.isDir || root.path !== folder) {
    return { ok: false, error: 'The folder is not there under this name.' };
  }

  function note(place, linkPath) {
    const entry = places.get(place);
    if (entry) entry.links += 1;
    else if (places.size < MAX_LINK_PLACES) places.set(place, { links: 1, example: linkPath });
    else placesCut = true;
  }

  function follow(linkPath) {
    const at = resolve(linkPath);
    if (at.status === 'missing') totals.brokenLinks += 1;
    if (at.status === 'unchecked') totals.uncheckedLinks += 1;
    // the first entry of `via` is the link itself
    const through = at.via.slice(1).filter(p => !isWithin(p, folder)).map(p => path.dirname(p));
    const outside = !isWithin(at.path, folder);
    if (outside) through.push(at.status === 'ok' && at.isDir ? at.path : path.dirname(at.path));
    if (outside) totals.outsideLinks += 1;
    for (const place of new Set(through)) note(place, linkPath);
  }

  function addSize(stat) {
    totals.bytesDisc += stat.blocks * 512;
    totals.bytesApparent += stat.size;
  }

  const stack = [folder];
  try {
    addSize(fs.lstatSync(folder));
  } catch (err) {
    fail(err);
  }
  let seen = 0;
  while (stack.length && !timedOut) {
    const dir = stack.pop();
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch (err) {
      fail(err);
      continue;
    }
    if (dir !== folder && (names.includes(LOCK_FILE) || names.includes(PROJECT_FILE))) {
      try {
        if (projectMarks(dir, names) && nested.length < MAX_LISTED) nested.push(dir);
      } catch (err) {
        fail(err);
      }
    }
    for (const name of names) {
      seen += 1;
      if (seen % 500 === 0 && Date.now() > deadline) { timedOut = true; break; }
      const file = path.join(dir, name);
      if (withinAny(file, exclude)) { excludedInside.push(file); continue; }
      let stat;
      try {
        stat = fs.lstatSync(file);
      } catch (err) {
        fail(err);
        continue;
      }
      const kind = stat.isSymbolicLink() ? 'link' : (stat.isDirectory() ? 'folder' : 'file');
      if (dir === folder && !/^J\d+$/.test(name) && topItems.length < MAX_LISTED) topItems.push({ name, kind });
      if (kind === 'link') {
        totals.links += 1;
        addSize(stat);
        try {
          follow(file);
        } catch (err) {
          fail(err);
        }
      } else if (kind === 'folder') {
        if (mountPoints.includes(file)) {
          // another disc: neither counted nor walked
          mountsInside.push(file);
          continue;
        }
        totals.folders += 1;
        addSize(stat);
        stack.push(file);
      } else {
        if (stat.nlink > 1) {
          const key = `${stat.dev}:${stat.ino}`;
          if (hardLinked.has(key)) continue;
          hardLinked.add(key);
        }
        totals.files += 1;
        addSize(stat);
      }
    }
  }

  const incomplete = timedOut || errorCount > 0 || excludedInside.length > 0;
  return {
    ok: true,
    complete: !incomplete,
    timedOut,
    errorCount,
    errors,
    totals,
    topItems: topItems.sort((a, b) => a.name.localeCompare(b.name)),
    nested,
    mountsInside,
    places: [...places].map(([target, entry]) => ({ target, links: entry.links, example: entry.example })),
    placesCut
  };
}

// size and free space of each mounted disc
function discs({ points, exclude }) {
  const results = {};
  for (const point of points) {
    if (withinAny(point, exclude)) continue;
    try {
      const s = fs.statfsSync(point);
      results[point] = {
        total: s.blocks * s.bsize,
        free: s.bavail * s.bsize,
        used: (s.blocks - s.bfree) * s.bsize
      };
    } catch (err) {
      results[point] = { error: errorText(err) };
    }
  }
  return { results };
}

// where each path really leads, link by link, without looking at what must not
// be looked at
function resolveAll({ paths, exclude, away }) {
  const resolve = makeResolver({ exclude, away });
  const results = {};
  for (const target of paths) {
    const at = resolve(target);
    results[target] = { status: at.status, path: at.path, via: at.via };
  }
  return { results };
}

const TASKS = { discover, look, count, discs, resolve: resolveAll };

function run(input) {
  const task = TASKS[input.task];
  if (!task) throw new Error(`unknown task ${input.task}`);
  return task(input);
}

if (require.main === module) {
  try { os.setPriority(0, 10); } catch (e) { /* the normal priority then */ }
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { text += chunk; });
  process.stdin.on('end', () => {
    let answer;
    try {
      answer = { result: run(JSON.parse(text)) };
    } catch (err) {
      answer = { failure: errorText(err) };
    }
    process.stdout.write(JSON.stringify(answer), () => process.exit(0));
  });
}

module.exports = { run, makeResolver };
