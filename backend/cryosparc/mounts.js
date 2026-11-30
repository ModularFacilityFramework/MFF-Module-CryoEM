// Which discs are mounted, read from /proc/self/mountinfo. Reading that file
// never waits for a disc, so it is safe even when a network disc hangs.
//
// A missing disc is found by itself: MFF keeps, for each folder, the disc it was
// seen on (mount point and source), and judges nothing about the folder while
// that disc is not the one under its path.
const fs = require('fs');
const { isWithin, isStrictlyWithin, closest } = require('./paths');

const unescape = text => text.replace(/\\([0-7]{3})/g, (m, octal) => String.fromCharCode(parseInt(octal, 8)));

function parseMountInfo(text) {
  const mounts = new Map();
  for (const line of String(text).split('\n')) {
    const at = line.indexOf(' - ');
    if (at < 0) continue;
    const left = line.slice(0, at).split(' ');
    const right = line.slice(at + 3).split(' ');
    if (left.length < 5 || right.length < 2) continue;
    const point = unescape(left[4]);
    // a later entry for the same place is the one on top
    mounts.set(point, { point, type: right[0], source: unescape(right[1]) });
  }
  return [...mounts.values()];
}

function readMounts() {
  return parseMountInfo(fs.readFileSync('/proc/self/mountinfo', 'utf8'));
}

// discs of one server are counted together when limiting how hard it is worked
function serverOf(mount) {
  if (!mount) return 'unknown';
  const colon = mount.source.indexOf(':');
  if (mount.type.startsWith('nfs') && colon > 0) return mount.source.slice(0, colon);
  return mount.source;
}

// whether `mount`, the one holding a path now, is the disc kept for it. `kept`:
// { share, discPoint }; discPoint is null in rows written by earlier versions
const sameDisc = (mount, kept) => !!mount && !!kept.share && mount.source === kept.share &&
  (!kept.discPoint || mount.point === kept.discPoint);

// What can be looked at now.
//   mounts: from readMounts(); config: { roots (folders to search), home }
//   away: places on which nothing is to be judged
// Returns { missing, areas, points, mountOf(path), serverOf(path),
//           reasonAway(path), searched(path) }.
function layout(mounts, config, away = []) {
  const points = mounts.map(m => m.point);
  const byPoint = new Map(mounts.map(m => [m.point, m]));
  // each folder, and each disc mounted under it, is walked on its own
  const areas = [];
  for (const root of config.roots) {
    const under = points.filter(p => isStrictlyWithin(p, root));
    for (const start of [root, ...under]) {
      if (!areas.some(a => a.path === start)) areas.push({ path: start, root });
    }
  }
  const mountOf = target => byPoint.get(closest(target, points)) || null;
  return {
    missing: [...away],
    areas: areas.filter(a => !away.some(place => isWithin(a.path, place))),
    points,
    mountOf,
    serverOf: target => serverOf(mountOf(target)),
    // '' when the path is on a disc that can be looked at
    reasonAway(target) {
      const place = away.find(point => isWithin(target, point));
      return place ? `the disc at ${place} is not mounted` : '';
    },
    // true when MFF may look at the path: any folder inside /home
    searched: target => isStrictlyWithin(target, config.home)
  };
}

module.exports = { parseMountInfo, readMounts, serverOf, sameDisc, layout };
