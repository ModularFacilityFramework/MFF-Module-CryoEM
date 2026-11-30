// Movie patterns: which ones a dataset's records suggest, and what a pattern may
// hold. MFF builds every pattern itself; none is typed. Only "*" is a wildcard:
// cryoSPARC would also read "?" and "[...]" as wildcards, so a name holding them
// cannot be used. Pure functions.
const { createHash } = require('crypto');

// what Import Movies reads
const MOVIE_EXTENSIONS = ['eer', 'tif', 'tiff', 'mrc', 'mrcs'];
// the folder in which the facility sets bad movies aside
const isLeftOut = name => name.toLowerCase() === 'excluded';
// folders that hold one sample's data: the sample is what comes before them
const DATA_FOLDER = /^(collect|raw|raweer|rawtiff|movies|gridsquare_.*|images-disc\d*|data)$/i;
// EPU's folder per grid square, matched all at once
const GRID_SQUARE = /^GridSquare_\d+$/;
const SPECIAL = /[?[\]*\\]|\p{Cc}/u;

const extensionOf = name => {
  const at = name.lastIndexOf('.');
  return at > 0 ? name.slice(at + 1).toLowerCase() : '';
};

// a pattern's one segment as a regular expression; "*" never crosses a folder
const segmentRegex = segment => new RegExp(
  `^${segment.split('*').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')}$`, 's'
);

// why a pattern cannot be used, or ''
function patternProblem(pattern) {
  const parts = String(pattern).split('/');
  if (parts.some(p => !p || p === '.' || p === '..')) return 'the movie pattern is not a path inside the dataset';
  if (parts.some(isLeftOut)) return 'the movie pattern is in a folder of excluded movies';
  if (parts.some(p => /[?[\]\\]|\p{Cc}/u.test(p))) {
    return 'a name in the movie pattern holds a character cryoSPARC would read as a wildcard';
  }
  return '';
}

const commonStart = (a, b) => {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n += 1;
  return a.slice(0, n);
};
const reversed = text => [...text].reverse().join('');

// "movie_000001.eer" ... "movie_000420.eer" -> "movie_*.eer"
//   names    the smallest and largest name of every folder, in both directions
//   count    files in all of them
function namePattern(names, count) {
  if (count === 1) return names[0];
  const start = names.reduce(commonStart);
  const end = reversed(names.map(reversed).reduce(commonStart));
  // digits next to the wildcard belong to the part that changes
  let prefix = start.replace(/\d+$/, '');
  const suffix = end.replace(/^\d+/, '');
  if (prefix.length + suffix.length > Math.min(...names.map(n => n.length))) prefix = '';
  return `${prefix}*${suffix}`;
}

function sampleOf(folder) {
  const parts = folder ? folder.split('/') : [];
  const at = parts.findIndex(p => DATA_FOLDER.test(p));
  const root = parts.slice(0, at < 0 ? parts.length : at);
  return { root: root.join('/'), name: root.length ? root[root.length - 1] : '' };
}

const keyOf = pattern => createHash('sha256').update(pattern).digest('hex').slice(0, 16);

// groups: [{ rel, links, ext, files, bytes, newest, names: [..] }], one per
// folder, kind and extension, from the records. `names` holds the smallest and
// largest name, also taken from the back.
//   -> candidates, one per pattern, and how many groups could not be used
function candidatesOf(groups) {
  const merged = new Map();
  let unusable = 0;
  for (const group of groups) {
    if (!MOVIE_EXTENSIONS.includes(group.ext.toLowerCase())) continue;
    const parts = group.rel ? group.rel.split('/') : [];
    if (parts.some(isLeftOut)) continue;
    if (parts.some(p => SPECIAL.test(p)) || group.names.some(n => SPECIAL.test(n) || n.includes('�'))) {
      unusable += 1;
      continue;
    }
    const folder = parts.map(p => (GRID_SQUARE.test(p) ? 'GridSquare_*' : p)).join('/');
    const id = JSON.stringify([folder, group.links, group.ext]);
    if (!merged.has(id)) {
      merged.set(id, { folder, links: group.links, ext: group.ext, files: 0, bytes: 0, newest: null, folders: 0, names: [] });
    }
    const into = merged.get(id);
    into.files += group.files;
    into.bytes += group.bytes;
    into.newest = Math.max(into.newest || 0, group.newest || 0) || null;
    into.folders += 1;
    into.names.push(...group.names);
  }
  const candidates = [...merged.values()].map(({ names, bytes, ...c }) => {
    const pattern = [c.folder, namePattern(names, c.files)].filter(Boolean).join('/');
    const sample = sampleOf(c.folder);
    // a link's recorded size is its own, not the movie's
    return { key: keyOf(pattern), pattern, ...c, bytes: c.links ? null : bytes, sample: sample.name, sampleRoot: sample.root };
  }).filter(c => !patternProblem(c.pattern));
  candidates.sort((a, b) => a.pattern.localeCompare(b.pattern, 'en', { numeric: true }));
  return { candidates, unusable };
}

// the one to choose beforehand: the only one, or else the only "movies" folder
function suggested(candidates) {
  if (candidates.length === 1) return candidates[0].key;
  const movies = candidates.filter(c => /(^|\/)movies$/i.test(c.folder));
  return movies.length === 1 ? movies[0].key : null;
}

module.exports = {
  MOVIE_EXTENSIONS, isLeftOut, extensionOf, segmentRegex, patternProblem, namePattern, sampleOf, candidatesOf, suggested
};
