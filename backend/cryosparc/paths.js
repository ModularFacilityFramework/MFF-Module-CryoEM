// Path rules shared by the server and the disc worker. Pure functions: nothing
// here touches a disc.
const path = require('path').posix;

// An absolute, normalised path without a trailing slash; null for anything
// else (relative, the file system root, control characters).
function cleanPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.includes('\0')) return null;
  const clean = path.normalize(value).replace(/\/+$/, '');
  return clean && clean !== '/' ? clean : null;
}

// true when `child` is `parent` or inside it
function isWithin(child, parent) {
  return child === parent || child.startsWith(parent === '/' ? '/' : `${parent}/`);
}

const isStrictlyWithin = (child, parent) => child !== parent && isWithin(child, parent);

const withinAny = (child, parents) => parents.some(parent => isWithin(child, parent));

// the longest of `parents` that holds `child`, or null
function closest(child, parents) {
  let best = null;
  for (const parent of parents) {
    if (isWithin(child, parent) && (!best || parent.length > best.length)) best = parent;
  }
  return best;
}

module.exports = { cleanPath, isWithin, isStrictlyWithin, withinAny, closest };
