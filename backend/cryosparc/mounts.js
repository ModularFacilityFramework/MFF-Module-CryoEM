// Which discs are mounted, read from /proc/self/mountinfo. Reading that file
// never waits for a disc, so it is safe even when a network disc hangs.
const fs = require('fs');
const { isWithin, isStrictlyWithin, withinAny, closest } = require('./paths');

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

// What can be looked at now.
//   mounts: from readMounts(); config: { roots, mounts (expected), exclude }
//   alsoAway: more places on which nothing is to be judged
// Returns { missing, areas, mountOf(path), reasonAway(path), searched(path) }.
function layout(mounts, config, alsoAway = []) {
  const points = mounts.map(m => m.point);
  const byPoint = new Map(mounts.map(m => [m.point, m]));
  const missing = [
    ...config.mounts.filter(point => !byPoint.has(point) && !withinAny(point, config.exclude)),
    ...alsoAway
  ];
  // each root, and each disc mounted under a root, is walked on its own
  const areas = [];
  for (const root of config.roots) {
    if (withinAny(root, config.exclude)) continue;
    const under = points.filter(p => isStrictlyWithin(p, root) && !withinAny(p, config.exclude));
    for (const start of [root, ...under]) {
      if (!areas.some(a => a.path === start)) areas.push({ path: start, root });
    }
  }
  const mountOf = target => byPoint.get(closest(target, points)) || null;
  return {
    missing,
    areas: areas.filter(a => !withinAny(a.path, missing)),
    points,
    mountOf,
    serverOf: target => serverOf(mountOf(target)),
    // '' when the path is on a disc that can be looked at
    reasonAway(target) {
      const away = missing.find(point => isWithin(target, point));
      return away ? `the disc at ${away} is not mounted` : '';
    },
    // true when the path is in the places MFF searches (and may therefore look at)
    searched: target => !withinAny(target, config.exclude) && config.roots.some(root => isWithin(target, root))
  };
}

module.exports = { parseMountInfo, readMounts, serverOf, layout };
