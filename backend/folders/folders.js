// "Add folder": what may be added, and whether an added folder may still be
// looked at. The rules are fixed here; there is nothing to set.
//
// MFF looks nowhere outside /home, and everything inside it is allowed. A folder
// is accepted only if it is inside /home (not /home itself), is a real folder
// reached by no link and is on a mounted disc. The text of a path is checked
// first, so that a refused place is never looked at. The disc a folder is on is
// kept with it: while that disc is not the one under its path, nothing on it is
// judged.
const { cleanPath, isWithin } = require('../cryosparc/paths');
const { readMounts, layout } = require('../cryosparc/mounts');
const { runWorker } = require('../cryosparc/runWorker');

const CHECK_TIMEOUT_MS = 30 * 1000;
// Nothing set in the app or on the server changes it; only tests, which work in
// made-up folders, give another.
const HOME = '/home';
const homeOf = config => config.home || HOME;
const outside = config => `Only ${homeOf(config)} and the folders inside it can be used.`;
// all of it holds every user's own files: any folder inside it can be chosen, but
// not /home as a whole to search
const whole = config => `Choose a folder inside ${homeOf(config)}, not ${homeOf(config)} itself.`;

const refuse = problem => ({ problem });

// the mount holding a path
const mountOf = (mounts, target) => layout(mounts, { roots: [], home: HOME }).mountOf(target);

// '' while a path may be looked at
const blockedReason = (target, config) => (isWithin(target, homeOf(config)) ? '' : `it is outside ${homeOf(config)}`);

// '' while an added folder may be looked at and is on the disc it was added
// from; otherwise why nothing on it can be judged
function awayReason(folder, mounts, config) {
  const blocked = blockedReason(folder.path, config);
  if (blocked) return blocked;
  const mount = mountOf(mounts, folder.path);
  if (!mount || mount.point !== folder.discPoint || mount.source !== folder.discSource) {
    return `the disc it was added from (${folder.discSource} at ${folder.discPoint}) is not mounted there now`;
  }
  return '';
}

// the path as typed, cleaned; or why it cannot be used
function typedPath(input) {
  const typed = typeof input === 'string' ? input.trim() : '';
  const target = cleanPath(typed);
  if (!target || /\p{Cc}/u.test(typed) || typed.split('/').includes('..')) {
    return refuse('Give the folder\'s full path, starting with /.');
  }
  if (Buffer.byteLength(target) > 2000) return refuse('That path is too long.');
  return { path: target };
}

// what is there, asked in a disc process; refused unless it is a real folder
// reached by no link
async function lookAtFolder(target, run) {
  let look;
  try {
    look = await run({ task: 'checkFolder', folder: target }, { timeoutMs: CHECK_TIMEOUT_MS });
  } catch (err) {
    return refuse(`The folder could not be looked at: ${err.message}.`);
  }
  if (!look.checked) return refuse('The folder could not be looked at.');
  if (!look.exists) return refuse('There is no folder under that path.');
  if (look.throughLink) {
    const leads = look.realPath && look.realPath !== target ? ` It leads to ${look.realPath}.` : '';
    return refuse(`That path is, or goes through, a link. Give the folder's real path.${leads}`);
  }
  if (!look.isDir) return refuse('That is not a folder.');
  return { look };
}

// why a new folder overlaps one of `others`, [{ path, what }]; '' if none
function overlap(target, others) {
  for (const other of others) {
    if (target === other.path) return `That folder is ${other.what}.`;
    if (isWithin(target, other.path)) return `That folder is already covered: ${other.path} is ${other.what}.`;
    if (isWithin(other.path, target)) return `That folder holds ${other.path}, which is ${other.what}.`;
  }
  return '';
}

// the disc a folder that is there is on: { disc } or { problem }
function discUnder(target, look, mountsReader) {
  const mount = mountOf(mountsReader(), target);
  if (!mount) return refuse('Which disc the folder is on could not be told.');
  // what an unmounted disc leaves behind
  if (look.empty && mount.point === '/') {
    return refuse('The folder is empty and on the system disc. If it should be on another disc, that disc is not mounted.');
  }
  return { disc: { point: mount.point, source: mount.source } };
}

//   config   { home }
//   others   [{ path, what }] folders that must not overlap the new one
// Resolves { path, disc } or { problem }.
async function checkNewFolder({ input, config, others, mountsReader = readMounts, run = runWorker }) {
  const typed = typedPath(input);
  if (typed.problem) return typed;
  const target = typed.path;
  if (blockedReason(target, config)) return refuse(outside(config));
  if (target === homeOf(config)) return refuse(whole(config));
  const clash = overlap(target, others);
  if (clash) return refuse(clash);
  const found = await lookAtFolder(target, run);
  if (found.problem) return found;
  const on = discUnder(target, found.look, mountsReader);
  return on.problem ? on : { path: target, disc: on.disc };
}

module.exports = { checkNewFolder, awayReason, blockedReason, mountOf, HOME };
