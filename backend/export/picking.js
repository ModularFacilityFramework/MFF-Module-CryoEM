// Particle picking and extraction, the parts that are numbers only: the box and
// Fourier crop that go with a particle diameter, the diameters earlier jobs
// picked with, and which of the windows tried is kept. Nothing here talks to
// cryoSPARC. The form (frontend/exportForm.js) works the box out the same way.

// the box is this many times the largest diameter (1.6 to 2 is usual)
const BOX_PER_DIAMETER = 1.75;
// particles are Fourier cropped to about this pixel size
const CROP_PIXEL_A = 2.4;
const MIN_BOX = 32;
const MAX_BOX = 2048;
const MIN_CROP = 16;

// tuning: the windows tried where none are given, the micrographs they are tried
// on, and what a good class is
const TUNE_WINDOWS = [[60, 100], [90, 150], [140, 220]];
const TUNE_MICROGRAPHS = 300;
const TUNE_CLASSES = 50;
const GOOD_CLASS_A = 10;

// a size an FFT is quick on: even, with no prime factor above 7
function quick(n) {
  if (n % 2) return false;
  let left = n;
  for (const prime of [2, 3, 5, 7]) while (left % prime === 0) left /= prime;
  return left === 1;
}

function quickAtLeast(value) {
  let n = Math.max(2, Math.ceil(value - 1e-9));
  if (n % 2) n += 1;
  while (!quick(n)) n += 2;
  return n;
}

// the pixel of the micrographs: an EER import is given the camera's own pixel,
// and upsampling divides it
const micrographPixel = (psize, eerUpsampling) => Number(psize) / (Number(eerUpsampling) || 1);

const boxFor = (maxDiameterA, pixelA) => Math.min(MAX_BOX, Math.max(MIN_BOX, quickAtLeast(BOX_PER_DIAMETER * maxDiameterA / pixelA)));

// the Fourier-cropped box for a box, or null where cropping would gain nothing
function cropFor(boxPx, pixelA) {
  const crop = Math.max(MIN_CROP, quickAtLeast(boxPx * pixelA / CROP_PIXEL_A));
  return crop < boxPx ? crop : null;
}

// The diameters the jobs of a project picked with: the newest finished Blob
// Picker, else the newest finished Template Picker (which has one diameter: the
// window is from 0.8 to 1.2 of it). { minDiameterA, maxDiameterA, job, type } or null
function diametersOfJobs(jobs) {
  const newest = type => jobs.filter(j => j.type === type && j.status === 'completed' && !j.deleted)
    .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0));
  for (const job of newest('blob_picker_gpu')) {
    const min = Number(job.params.diameter);
    const max = Number(job.params.diameter_max);
    if (min > 0 && max > min) return { minDiameterA: min, maxDiameterA: max, job: job.uid, type: 'Blob Picker' };
  }
  for (const job of newest('template_picker_gpu')) {
    const d = Number(job.params.diameter);
    if (d > 0) {
      return { minDiameterA: Math.round(d * 0.8), maxDiameterA: Math.round(d * 1.2), job: job.uid, type: 'Template Picker' };
    }
  }
  return null;
}

// which window is kept: the one with most particles in good classes, the first of
// equals. null where no window has any
//   scores  [{ particles }] in the windows' order
function bestWindow(scores) {
  let best = null;
  scores.forEach((score, i) => {
    if (score.particles > 0 && (best === null || score.particles > scores[best].particles)) best = i;
  });
  return best;
}

module.exports = {
  quickAtLeast, micrographPixel, boxFor, cropFor, diametersOfJobs, bestWindow,
  BOX_PER_DIAMETER, CROP_PIXEL_A, MIN_BOX, MAX_BOX, MIN_CROP, TUNE_WINDOWS, TUNE_MICROGRAPHS, TUNE_CLASSES, GOOD_CLASS_A
};
