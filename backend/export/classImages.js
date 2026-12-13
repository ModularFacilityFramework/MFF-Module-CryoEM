// What each class of a finished 2D Classification looks like, for the AI chat
// to judge: the class average as a PNG, how many particles it holds, its
// resolution and its class ESS. Pure: read(rel) gives a file named inside the project folder,
// open(rel) one to read in pieces (the particles file can be over a GB).
const { readNpy, npyColumn } = require('../training/npy');
const { readMrc, toGrey, encodePng, shrunk } = require('../training/images');
const { MAX_CLASSES } = require('./jobTypes');

const MAX_SIDE = 128;
const JOB_FILE = /^J\d{1,9}\/[^\0]{1,1000}$/;
const round = (v, places) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(places)) : null);
function median(values) {
  const sorted = Float32Array.from(values).sort();
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
}

//   averages   the class_averages .cs, named from the project folder
//   particles  the particles .cs, or null
//   images     false: the numbers only
//   { classes: [{ number, particles, resolutionA, classEss, width, height, png }], particles, problem }
// classEss: the median over the class's particles of the number of classes each
// one is shared between (what cryoSPARC prints as "ECA"); null where not known
function classImages({ averages, particles, images = true }, readCs, readImage, openCs) {
  const cs = readNpy(readCs(averages));
  if (!cs.has('blob/path') || !cs.has('blob/idx')) throw new Error('the class averages file has no images');
  const paths = cs.column('blob/path');
  const idx = cs.column('blob/idx');
  const res = cs.has('blob/res_A') ? cs.column('blob/res_A') : [];

  // how many particles are in each class, and their class ESS; null where that
  // could not be read
  let counts = null;
  let shared = null;
  let total = null;
  let problem = '';
  if (particles) {
    let file = null;
    try {
      file = openCs(particles);
      const found = new Map();
      const ess = new Map();
      total = npyColumn(file, 'alignments2D/class', (c, e) => {
        found.set(c, (found.get(c) || 0) + 1);
        if (!Number.isFinite(e)) return;
        if (!ess.has(c)) ess.set(c, []);
        ess.get(c).push(e);
      }, 'alignments2D/class_ess');
      counts = found;
      shared = ess;
    } catch (err) {
      problem = `The particles per class could not be counted: ${err.message}`;
    } finally {
      if (file) file.close();
    }
  } else problem = 'The job has no particles file, so the particles per class are not known.';

  const stacks = new Map();
  const classes = [];
  for (let r = 0; r < Math.min(cs.rows, MAX_CLASSES); r += 1) {
    const file = paths[r];
    if (!JOB_FILE.test(file) || file.split('/').includes('..') || !Number.isInteger(idx[r])) {
      throw new Error('the class averages file names an image outside the job');
    }
    const one = {
      // cryoSPARC's class number: the average's place in the stack, from 0
      number: idx[r],
      particles: counts ? counts.get(idx[r]) || 0 : null,
      resolutionA: round(res[r], 2),
      classEss: shared && shared.has(idx[r]) ? round(median(shared.get(idx[r])), 3) : null
    };
    if (images) {
      if (!stacks.has(file)) stacks.set(file, readMrc(readImage(file)));
      const stack = stacks.get(file);
      const small = shrunk(stack.slice(idx[r]), stack.nx, stack.ny, MAX_SIDE);
      Object.assign(one, { width: small.nx, height: small.ny, png: encodePng(toGrey(small.pixels), small.nx, small.ny).toString('base64') });
    }
    classes.push(one);
  }
  classes.sort((a, b) => a.number - b.number);
  return { classes, particles: total, problem };
}

// the latest of a job's result files of a kind: the one of the highest iteration
function latestFile(metafiles, ending) {
  return (metafiles || [])
    .filter(f => JOB_FILE.test(f) && !f.includes('_passthrough_') && f.endsWith(ending))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
    .pop() || null;
}

module.exports = { classImages, latestFile, MAX_SIDE };
