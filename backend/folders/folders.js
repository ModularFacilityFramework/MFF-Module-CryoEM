// "Add folder": which folders may be added, and whether the disc an added
// folder was on is still the one there.
//
// A folder is accepted only if it is inside a place the server's configuration
// allows adding from (without that limit, anyone with the permission could make
// the server list any folder it can read), is a real folder reached by no link,
// is on a mounted disc and is in no excluded place. The text of the path is
// checked first, so that a refused place is never looked at.
const { cleanPath, isWithin, withinAny } = require('../cryosparc/paths');
const { readMounts, layout } = require('../cryosparc/mounts');
const { runWorker } = require('../cryosparc/runWorker');
const { settingIn, NO_PLACES } = require('../cryosparc/config');

const CHECK_TIMEOUT_MS = 30 * 1000;

const refuse = problem => ({ problem });

// the mount holding a path, read now
const mountOf = (mounts, target) => layout(mounts, { roots: [], mounts: [], exclude: [] }).mountOf(target);

// '' while the folder is on the disc it was added from; otherwise why nothing on
// it can be judged
function awayReason(folder, mounts, exclude) {
  if (withinAny(folder.path, exclude)) return 'it is now in a place MFF must not touch';
  const mount = mountOf(mounts, folder.path);
  if (!mount || mount.point !== folder.discPoint || mount.source !== folder.discSource) {
    return `the disc it was added from (${folder.discSource} at ${folder.discPoint}) is not mounted there now`;
  }
  return '';
}

//   others   [{ path, what }] folders that must not overlap the new one
async function checkNewFolder({ input, config, others, mountsReader = readMounts, run = runWorker }) {
  const typed = typeof input === 'string' ? input.trim() : '';
  const target = cleanPath(typed);
  if (!target || /\p{Cc}/u.test(typed) || typed.split('/').includes('..')) {
    return refuse('Give the folder\'s full path, starting with /.');
  }
  if (Buffer.byteLength(target) > 2000) return refuse('That path is too long.');
  if (config.unsafe) return refuse(config.problems.join(' '));
  if (!config.places.length) return refuse(NO_PLACES);
  if (!config.places.some(place => isWithin(target, place))) {
    return refuse(`Folders can be added only from: ${config.places.join(', ')} (${settingIn('FOLDER_PLACES')}).`);
  }
  if (withinAny(target, config.exclude)) {
    return refuse(`That is in a place MFF must not touch (${settingIn('CRYOSPARC_EXCLUDE')}).`);
  }
  for (const other of others) {
    if (target === other.path) return refuse(`That folder is ${other.what}.`);
    if (isWithin(target, other.path)) return refuse(`That folder is already covered: ${other.path} is ${other.what}.`);
    if (isWithin(other.path, target)) return refuse(`That folder holds ${other.path}, which is ${other.what}.`);
  }
  let look;
  try {
    look = await run({ task: 'checkFolder', folder: target, exclude: config.exclude }, { timeoutMs: CHECK_TIMEOUT_MS });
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
  const mount = mountOf(mountsReader(), target);
  if (!mount) return refuse('Which disc the folder is on could not be told.');
  // what an unmounted disc leaves behind
  if (look.empty && mount.point === '/') {
    return refuse('The folder is empty and on the system disc. If it should be on another disc, that disc is not mounted.');
  }
  return { path: target, disc: { point: mount.point, source: mount.source } };
}

module.exports = { checkNewFolder, awayReason, mountOf };
