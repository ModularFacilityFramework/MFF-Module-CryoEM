// Everything that touches the project discs runs here, in a separate process
// (see runWorker.js): a network disc that hangs can then stall only this
// process, never the MFF server. The task comes as JSON on stdin and the
// answer goes as JSON to stdout. It only ever reads.
//
// Rules: links are never walked into (the export's check follows them one by
// one, inside one dataset only); nothing on a disc that is away is looked at.
const fs = require('fs');
const os = require('os');
const path = require('path').posix;
const { Worker: Thread } = require('worker_threads');
const { isWithin } = require('./paths');
const { makeResolver } = require('./resolve');
const folders = require('../folders/check');
const { exportCheck, gainFiles, microscopeFiles } = require('../export/discCheck');
const training = require('../training/examples');
const { classImages } = require('../export/classImages');
const { exposureFailures } = require('../export/exposureFailures');

const LOCK_FILE = 'cs.lock';
const PROJECT_FILE = 'project.json';
const JOB_DIR = /^J\d+/;
const UID = /^P\d+$/;
const MAX_PROJECT_JSON = 8 * 1024 * 1024;
const MAX_LINK_PLACES = 20000;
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

// Project folders under one area: a folder holding cs.lock or a cryoSPARC
// project.json. Job folders are not searched, other discs are other areas.
function discover({ area, maxDepth, skip }) {
  const found = [];
  const errors = [];
  let unreadable = 0;
  const resolve = makeResolver();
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
      if (skip.includes(child)) continue;
      stack.push({ shown: path.join(shown, entry.name), real: child, depth: depth + 1 });
    }
  }
  return { found, errors, unreadable, ok: true };
}

// What is at each recorded path: { exists, realPath, isDir, inode, marks }
function look({ paths, away }) {
  const resolve = makeResolver({ away });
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
function count({ folder, away, mountPoints, deadline }) {
  const resolve = makeResolver({ away });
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

  const incomplete = timedOut || errorCount > 0;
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
function discs({ points }) {
  const results = {};
  for (const point of points) {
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
function resolveAll({ paths, away }) {
  const resolve = makeResolver({ away });
  const results = {};
  for (const target of paths) {
    const at = resolve(target);
    results[target] = { status: at.status, path: at.path, via: at.via };
  }
  return { results };
}

// What is left of each job's folder in one project: its size, how many files and
// how many .mrc files it holds, and which of the result files its record names
// are missing. Links are counted, never followed. Read only.
//   dir   the project's folder; jobs [{ uid, files: ['J16/x.cs', ...] }]
function jobFiles({ dir, jobs, timeoutMs }) {
  const deadline = Date.now() + (timeoutMs || 60000);
  const results = {};
  for (const job of jobs) {
    if (!/^J\d{1,9}$/.test(job.uid)) continue;
    const folder = path.join(dir, job.uid);
    let stat;
    try {
      stat = fs.lstatSync(folder);
    } catch (err) {
      results[job.uid] = err.code === 'ENOENT' ? { exists: false } : { error: errorText(err) };
      continue;
    }
    if (!stat.isDirectory()) {
      results[job.uid] = { exists: false };
      continue;
    }
    const answer = { exists: true, bytes: 0, files: 0, mrc: 0, missing: [], complete: true };
    for (const file of job.files || []) {
      if (!file.startsWith(`${job.uid}/`) || file.split('/').includes('..')) continue;
      try {
        fs.lstatSync(path.join(dir, file));
      } catch (err) {
        answer.missing.push(file);
      }
    }
    const stack = [folder];
    while (stack.length) {
      if (Date.now() > deadline) { answer.complete = false; break; }
      const at = stack.pop();
      let names;
      try {
        names = fs.readdirSync(at);
      } catch (err) {
        answer.complete = false;
        continue;
      }
      for (const name of names) {
        const file = path.join(at, name);
        let s;
        try {
          s = fs.lstatSync(file);
        } catch (err) {
          answer.complete = false;
          continue;
        }
        if (s.isDirectory()) stack.push(file);
        else {
          answer.files += 1;
          answer.bytes += s.blocks * 512;
          if (s.isFile() && name.toLowerCase().endsWith('.mrc')) answer.mrc += 1;
        }
      }
    }
    results[job.uid] = answer;
  }
  return { results };
}

// The full path of one file of a project, checked: inside the folder, no links
// on the way, a plain file of at most `max` bytes
function projectFile(dir, rel, max) {
  if (typeof rel !== 'string' || rel.startsWith('/') || rel.split('/').some(p => p === '..' || p === '' || p === '.')) {
    throw new Error('a file outside the project folder');
  }
  const full = path.join(dir, rel);
  if (!isWithin(full, dir)) throw new Error('a file outside the project folder');
  let at = dir;
  for (const part of rel.split('/')) {
    at = path.join(at, part);
    const s = fs.lstatSync(at);
    if (s.isSymbolicLink()) throw new Error(`${rel} goes through a link, which is not followed`);
    if (at === full && (!s.isFile() || s.size > max)) throw new Error(`${rel} is not a file of at most ${Math.round(max / 1048576)} MB`);
  }
  return full;
}

// A file named inside a project folder, read whole: never through a link, never
// outside the folder, never larger than `max`
function projectReader(dir, max) {
  const cache = new Map();
  return rel => {
    if (cache.has(rel)) return cache.get(rel);
    const full = projectFile(dir, rel, max);
    const data = fs.readFileSync(full);
    if (cache.size < 8) cache.set(rel, data);
    return data;
  };
}
const MAX_CS = 512 * 1024 * 1024;
const MAX_IMAGE = 256 * 1024 * 1024;
// read a piece at a time (npyColumn), so this only stops a runaway file
const MAX_PARTICLES = 32 * 1024 * 1024 * 1024;

// one project file opened to be read in pieces
function projectOpener(dir, max) {
  return rel => {
    const fd = fs.openSync(projectFile(dir, rel, max), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    return {
      size: fs.fstatSync(fd).size,
      read: (buffer, offset, length, position) => fs.readSync(fd, buffer, offset, length, position),
      close: () => fs.closeSync(fd)
    };
  };
}

// The training examples one project's jobs can give (see ../training/examples.js)
//   dir, project, jobs (trimJob shape)
function trainingCandidates({ dir, project, jobs }) {
  return training.candidates(project, jobs, projectReader(dir, MAX_CS));
}

// The images of these candidates, as base64; stops before `maxBytes`
function trainingImages({ dir, items, maxBytes }) {
  const read = projectReader(dir, MAX_IMAGE);
  const done = [];
  const failed = [];
  let bytes = 0;
  for (const item of items) {
    try {
      const img = training.render(item, read);
      const size = img.raw.length + img.marked.length;
      if (done.length && bytes + size > maxBytes) break;
      bytes += size;
      done.push({ key: item.key, raw: img.raw.toString('base64'), marked: img.marked.toString('base64'),
        width: img.width, height: img.height, markedWidth: img.markedWidth, markedHeight: img.markedHeight });
    } catch (err) {
      failed.push({ key: item.key, why: err.message });
    }
  }
  return { done, failed };
}

// The classes of one 2D Classification with their pictures (../export/classImages.js)
//   dir, averages, particles: result files named from the project folder; images: false for the numbers only
function classPictures({ dir, averages, particles, images }) {
  return classImages({ averages, particles, images },
    projectReader(dir, MAX_CS), projectReader(dir, MAX_IMAGE), projectOpener(dir, MAX_PARTICLES));
}

const LINKS_AT_ONCE = 32;
const MOVIES_AT_ONCE = 8;
const MOVIE_THREAD = require.resolve('../export/movieThread');

// what one thread posts
const onThread = (file, data) => new Promise((done, fail) => {
  const thread = new Thread(file, { workerData: data });
  thread.once('message', done);
  thread.once('error', fail);
  thread.once('exit', () => fail(new Error('a movie could not be read')));
});

// Why some exposures of a CTF or motion job failed (../export/exposureFailures.js).
// A raw movie is the project's link to it, followed one step at a time, and has
// to be a plain file under `home`; several are read at once.
function exposureProblems({ dir, ctf, motion, movies, home }) {
  const read = projectReader(dir, MAX_CS);
  const resolve = makeResolver();
  // what each link says, without looking at what it points to; many at once,
  // as a network file system answers each one slowly
  const linkTargets = async rels => {
    const targets = new Map();
    let at = 0;
    const next = async () => {
      while (at < rels.length) {
        const rel = rels[at];
        at += 1;
        if (typeof rel !== 'string' || rel.startsWith('/') || rel.split('/').includes('..')) continue;
        try {
          targets.set(rel, await fs.promises.readlink(path.join(dir, rel)));
        } catch (err) { /* not a link: no grid square from it */ }
      }
    };
    await Promise.all(Array.from({ length: LINKS_AT_ONCE }, next));
    return targets;
  };
  const rawFile = rel => {
    if (typeof rel !== 'string' || rel.startsWith('/') || rel.split('/').includes('..')) throw new Error('a file outside the project folder');
    const at = resolve(path.join(dir, rel));
    if (at.status !== 'ok' || at.isDir) throw new Error(`a raw movie is ${at.status === 'missing' ? 'not on the disc' : 'not reachable'}`);
    if (!isWithin(at.path, dir) && !(home && isWithin(at.path, home))) throw new Error('a raw movie is outside the folders MFF reads');
    return at.path;
  };
  const movieNumbers = async rels => {
    const results = new Array(rels.length);
    let at = 0;
    const next = async () => {
      while (at < rels.length) {
        const i = at;
        at += 1;
        try {
          results[i] = await onThread(MOVIE_THREAD, rawFile(rels[i]));
        } catch (err) {
          results[i] = { error: err.message };
        }
      }
    };
    await Promise.all(Array.from({ length: MOVIES_AT_ONCE }, next));
    return results;
  };
  return exposureFailures({ ctf, motion, movies },
    { read, readImage: projectReader(dir, MAX_IMAGE), linkTargets, movieNumbers });
}

const TASKS = {
  classImages: classPictures,
  exposureFailures: exposureProblems,
  discover, look, count, discs, resolve: resolveAll, jobFiles,
  // the Raw data tab's and Add folder's: names, sizes and dates only
  checkFolder: folders.checkFolder,
  // the export check's: follows a dataset's links and opens three files' headers
  exportCheck: input => exportCheck(input, { projectMarks }),
  // the names of the gain references in one folder a person chose
  gainFiles,
  // the microscope evidence's: one EPU XML, the session file and one movie's header
  microscopeFiles,
  // training examples for the AI module: result files (.cs) and images, read only
  trainingCandidates,
  trainingImages
};

function run(input) {
  const task = TASKS[input.task];
  if (!task) throw new Error(`unknown task ${input.task}`);
  return task(input);
}

// The server may go away without stopping this process (killed, crashed). The
// tasks read the discs synchronously, so a thread of its own does the watching.
function endWithParent(parentPid) {
  const watch = new Thread(
    `const { workerData } = require('worker_threads');
    setInterval(() => { if (process.ppid !== workerData) process.kill(process.pid, 'SIGKILL'); }, 1000);`,
    { eval: true, workerData: parentPid }
  );
  watch.on('error', () => {});
  watch.unref();
}

if (require.main === module) {
  const parentPid = Number(process.env.MFF_PARENT_PID);
  if (parentPid) endWithParent(parentPid);
  try { os.setPriority(0, 10); } catch (e) { /* the normal priority then */ }
  let text = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { text += chunk; });
  process.stdin.on('end', async () => {
    let answer;
    try {
      // a task may answer with a promise
      answer = { result: await run(JSON.parse(text)) };
    } catch (err) {
      answer = { failure: errorText(err) };
    }
    process.stdout.write(JSON.stringify(answer), () => process.exit(0));
  });
}

module.exports = { run, makeResolver };
