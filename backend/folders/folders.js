// "Add folder" and the allowed and excluded places: what may be added, and
// whether an added folder may still be looked at.
//
// A folder is accepted only if it is inside an allowed place (see rules.js), is
// a real folder reached by no link, is on a mounted disc and is in no excluded
// place. The text of a path is checked first, so that a refused place is never
// looked at. An excluded place is taken as written and never looked at.
const { cleanPath, isWithin, withinAny } = require('../cryosparc/paths');
const { readMounts, layout } = require('../cryosparc/mounts');
const { runWorker } = require('../cryosparc/runWorker');

const CHECK_TIMEOUT_MS = 30 * 1000;
// folders of the server's own system: they cannot be made allowed places
const SYSTEM = ['/bin', '/boot', '/dev', '/etc', '/lib', '/lib32', '/lib64', '/proc', '/root', '/run', '/sbin',
  '/sys', '/usr', '/var'];
const NO_PLACES = 'No place is allowed yet, so no folder can be added. First add the folder, or one above it, ' +
  'under "Allowed places".';

const refuse = problem => ({ problem });

// the mount holding a path, read now
const mountOf = (mounts, target) => layout(mounts, { roots: [], mounts: [], exclude: [] }).mountOf(target);

// '' while a path may be looked at: in no excluded place and inside an allowed
// one
function blockedReason(target, { exclude, places }) {
  if (withinAny(target, exclude)) return 'it is in an excluded place';
  if (!withinAny(target, places || [])) return 'it is not inside an allowed place any more';
  return '';
}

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

// what is there, asked in a disc process that keeps out of excluded places;
// refused unless it is a real folder reached by no link
async function lookAtFolder(target, exclude, run) {
  let look;
  try {
    look = await run({ task: 'checkFolder', folder: target, exclude }, { timeoutMs: CHECK_TIMEOUT_MS });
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

const EXCLUDED = 'That is in an excluded place (see "Excluded places").';

// "Allow place": { path } or { problem }
async function checkAllowedPlace({ input, config, run = runWorker }) {
  const typed = typedPath(input);
  if (typed.problem) return typed;
  const target = typed.path;
  if (config.unsafe) return refuse(config.blocking.join(' '));
  if (withinAny(target, SYSTEM)) return refuse('That is a folder of the server\'s own system, which cannot be allowed.');
  if (withinAny(target, config.exclude)) return refuse(EXCLUDED);
  const found = await lookAtFolder(target, config.exclude, run);
  return found.problem ? found : { path: target };
}

// "Exclude place": the path as written. It is never looked at, so it need not
// exist or be mounted.
const checkExcludedPlace = ({ input }) => typedPath(input);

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

// A folder where files may be removed: checked as an allowed place is, and it
// must be on a mounted disc. { path, disc } or { problem }
async function checkRemovalFolder({ input, config, others, mountsReader = readMounts, run = runWorker }) {
  const typed = typedPath(input);
  if (typed.problem) return typed;
  const target = typed.path;
  if (config.unsafe) return refuse(config.blocking.join(' '));
  if (withinAny(target, SYSTEM)) return refuse('That is a folder of the server\'s own system, which cannot be listed.');
  if (withinAny(target, config.exclude)) return refuse(EXCLUDED);
  const clash = overlap(target, others);
  if (clash) return refuse(clash);
  const found = await lookAtFolder(target, config.exclude, run);
  if (found.problem) return found;
  const on = discUnder(target, found.look, mountsReader);
  return on.problem ? on : { path: target, disc: on.disc };
}

// A disc that must be mounted: a mount point of this moment, read from the list
// of mounts, so no disc is looked at. { path } or { problem }
function checkMount({ input, config, mountsReader = readMounts }) {
  const typed = typedPath(input);
  if (typed.problem) return typed;
  if (withinAny(typed.path, config.exclude)) return refuse(EXCLUDED);
  if (!mountsReader().some(m => m.point === typed.path)) {
    return refuse('No disc is mounted there now. Give a disc\'s mount point; it can be listed while it is mounted.');
  }
  return { path: typed.path };
}

//   config   { places, exclude, unsafe, blocking } (rules.js, withRules)
//   others   [{ path, what }] folders that must not overlap the new one
async function checkNewFolder({ input, config, others, mountsReader = readMounts, run = runWorker }) {
  const typed = typedPath(input);
  if (typed.problem) return typed;
  const target = typed.path;
  if (config.unsafe) return refuse(config.blocking.join(' '));
  if (withinAny(target, config.exclude)) return refuse(EXCLUDED);
  if (!config.places.length) return refuse(NO_PLACES);
  if (!config.places.some(place => isWithin(target, place))) {
    return refuse(`Folders can be added only from the allowed places: ${config.places.join(', ')}. To add this one, ` +
      'first add it, or a folder above it, under "Allowed places".');
  }
  const clash = overlap(target, others);
  if (clash) return refuse(clash);
  const found = await lookAtFolder(target, config.exclude, run);
  if (found.problem) return found;
  const on = discUnder(target, found.look, mountsReader);
  return on.problem ? on : { path: target, disc: on.disc };
}

module.exports = {
  checkNewFolder, checkAllowedPlace, checkExcludedPlace, checkRemovalFolder, checkMount, awayReason, blockedReason,
  mountOf, NO_PLACES, SYSTEM
};
