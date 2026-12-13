// Raw numbers from one raw movie, for the AI module to find movies that are not
// like the others: the mean counts of each frame, and whether the first and the
// last frames still show the same picture. TIFF (no compression, LZW or
// deflate) and MRC stacks are read, one frame at a time. Read only.
//
// movieStats(file, name) -> { frames, meanStep, rateStart, rateEnd, driftPeakPx, peakSnr, frameMeans }
//   file: { size, read(buffer, offset, length, position) }
const zlib = require('zlib');

const BIN = 8;
const ENDS = 10;
const MAX_FRAMES = 20000;
const MAX_SIDE = 16384;
const MAX_MEANS = 2000;

class MovieError extends Error {}

function exactly(file, length, position) {
  if (position < 0 || length < 0 || position + length > file.size) throw new MovieError('the movie file is cut short');
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const got = file.read(buffer, done, length - done, position + done);
    if (!got) throw new MovieError('the movie file is cut short');
    done += got;
  }
  return buffer;
}

// TIFF's LZW: codes from the high bit, one code wider a step early. Every string
// of the table is a piece of what was already written.
const startOf = new Int32Array(4096);
const lengthOf = new Int32Array(4096);
function unLzw(data, out) {
  let bits = 9;
  let next = 258;
  let held = 0;
  let have = 0;
  let at = 0;
  let to = 0;
  let prevStart = -1;
  let prevLength = 0;
  while (to < out.length) {
    while (have < bits) {
      if (at >= data.length) return to;
      held = ((held << 8) | data[at]) & 0xffffff;
      at += 1;
      have += 8;
    }
    have -= bits;
    const code = (held >>> have) & ((1 << bits) - 1);
    if (code === 257) break;
    if (code === 256) { bits = 9; next = 258; prevStart = -1; continue; }
    const start = to;
    if (code < 256) {
      out[to] = code;
      to += 1;
    } else {
      if (code > next || (code === next && prevStart < 0)) throw new MovieError('the movie has a broken LZW strip');
      let from = code < next ? startOf[code] : prevStart;
      const length = code < next ? lengthOf[code] : prevLength + 1;
      for (let i = 0; i < length && to < out.length; i += 1) { out[to] = out[from]; to += 1; from += 1; }
    }
    if (prevStart >= 0 && next < 4096) {
      startOf[next] = prevStart;
      lengthOf[next] = prevLength + 1;
      next += 1;
      if (next >= (1 << bits) - 1 && bits < 12) bits += 1;
    }
    prevStart = start;
    prevLength = to - start;
  }
  return to;
}

// the pages of a classic TIFF: { width, height, bytes per pixel, strips }
function tiffPages(file) {
  const head = exactly(file, 8, 0);
  const little = head.toString('latin1', 0, 2) === 'II';
  const u16 = (b, at) => (little ? b.readUInt16LE(at) : b.readUInt16BE(at));
  const u32 = (b, at) => (little ? b.readUInt32LE(at) : b.readUInt32BE(at));
  if (u16(head, 2) !== 42) throw new MovieError('only classic TIFF movies are read');
  const pages = [];
  let at = u32(head, 4);
  while (at && pages.length < MAX_FRAMES) {
    const count = u16(exactly(file, 2, at), 0);
    const entries = exactly(file, count * 12 + 4, at + 2);
    const tags = new Map();
    for (let i = 0; i < count; i += 1) {
      const e = i * 12;
      const type = u16(entries, e + 2);
      if (type !== 3 && type !== 4) continue; // only whole numbers are needed
      const n = u32(entries, e + 4);
      if (n > 1e6) throw new MovieError('the movie has an unusable TIFF page');
      const size = type === 3 ? 2 : 4;
      const values = n * size <= 4 ? entries.subarray(e + 8, e + 8 + n * size) : exactly(file, n * size, u32(entries, e + 8));
      tags.set(u16(entries, e), Array.from({ length: n }, (_, k) => (type === 3 ? u16(values, k * 2) : u32(values, k * 4))));
    }
    const one = (tag, other) => (tags.has(tag) ? tags.get(tag)[0] : other);
    pages.push({
      width: one(256), height: one(257), bits: one(258, 1), compression: one(259, 1), predictor: one(317, 1),
      samples: one(277, 1), rowsPerStrip: one(278, Infinity), format: one(339, 1), little,
      offsets: tags.get(273) || [], sizes: tags.get(279) || []
    });
    at = u32(entries, count * 12);
  }
  return pages;
}

function tiffFrame(file, page, pixels) {
  const { width, height, bits } = page;
  const bytes = bits / 8;
  if (page.samples !== 1 || page.format !== 1 || (bits !== 8 && bits !== 16) || page.predictor !== 1) {
    throw new MovieError('this kind of TIFF movie is not read');
  }
  if (![1, 5, 8, 32946].includes(page.compression)) throw new MovieError('this TIFF compression is not read');
  const raw = Buffer.alloc(width * height * bytes);
  const rows = Math.min(page.rowsPerStrip, height);
  page.offsets.forEach((offset, i) => {
    const out = raw.subarray(i * rows * width * bytes, Math.min(raw.length, (i + 1) * rows * width * bytes));
    const data = exactly(file, page.sizes[i], offset);
    let got;
    if (page.compression === 5) got = unLzw(data, out);
    else {
      const plain = page.compression === 1 ? data : zlib.inflateSync(data, { maxOutputLength: out.length });
      got = plain.copy(out);
    }
    if (got !== out.length) throw new MovieError('a movie frame is cut short');
  });
  if (bytes === 1) pixels.set(raw);
  else for (let i = 0; i < pixels.length; i += 1) pixels[i] = page.little ? raw.readUInt16LE(i * 2) : raw.readUInt16BE(i * 2);
}

// -> { width, height, frames, frame(i, pixels) }
function openMovie(file, name) {
  if (/\.tiff?$/i.test(name)) {
    const pages = tiffPages(file);
    if (!pages.length) throw new MovieError('the movie has no frames');
    const { width, height } = pages[0];
    if (pages.some(p => p.width !== width || p.height !== height)) throw new MovieError('the frames are not all one size');
    return { width, height, frames: pages.length, frame: (i, pixels) => tiffFrame(file, pages[i], pixels) };
  }
  if (/\.mrcs?$/i.test(name)) {
    const head = exactly(file, 1024, 0);
    const [width, height, frames, mode] = [0, 4, 8, 12].map(at => head.readInt32LE(at));
    const kind = { 0: [1, (b, i) => b.readInt8(i)], 1: [2, (b, i) => b.readInt16LE(i * 2)],
      2: [4, (b, i) => b.readFloatLE(i * 4)], 6: [2, (b, i) => b.readUInt16LE(i * 2)] }[mode];
    const extended = head.readInt32LE(92);
    if (!kind || frames < 1 || frames > MAX_FRAMES || extended < 0) throw new MovieError('this kind of MRC movie is not read');
    const [bytes, get] = kind;
    return { width, height, frames, frame: (f, pixels) => {
      const data = exactly(file, width * height * bytes, 1024 + extended + f * width * height * bytes);
      for (let i = 0; i < pixels.length; i += 1) pixels[i] = get(data, i);
    } };
  }
  throw new MovieError(`raw movies of this format (${String(name).split('.').pop().slice(0, 8)}) are not read`);
}

// in place, a power of two long; sign -1 forward, 1 back
function fft(re, im, sign) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      let t = re[i]; re[i] = re[j]; re[j] = t;
      t = im[i]; im[i] = im[j]; im[j] = t;
    }
  }
  for (let size = 2; size <= n; size *= 2) {
    const step = (sign * 2 * Math.PI) / size;
    const wr = Math.cos(step);
    const wi = Math.sin(step);
    for (let start = 0; start < n; start += size) {
      let cr = 1;
      let ci = 0;
      for (let k = 0; k < size / 2; k += 1) {
        const a = start + k;
        const b = a + size / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
        const next = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = next;
      }
    }
  }
}

function fft2(re, im, nx, ny, sign) {
  for (let y = 0; y < ny; y += 1) fft(re.subarray(y * nx, (y + 1) * nx), im.subarray(y * nx, (y + 1) * nx), sign);
  const cr = new Float64Array(ny);
  const ci = new Float64Array(ny);
  for (let x = 0; x < nx; x += 1) {
    for (let y = 0; y < ny; y += 1) { cr[y] = re[y * nx + x]; ci[y] = im[y * nx + x]; }
    fft(cr, ci, sign);
    for (let y = 0; y < ny; y += 1) { re[y * nx + x] = cr[y]; im[y * nx + x] = ci[y]; }
  }
}

// where the cross-correlation of two pictures of w x h peaks: { dx, dy, snr }
function correlate(a, b, w, h) {
  const nx = 2 ** Math.ceil(Math.log2(w));
  const ny = 2 ** Math.ceil(Math.log2(h));
  const spread = from => {
    let mean = 0;
    for (let i = 0; i < from.length; i += 1) mean += from[i];
    mean /= from.length;
    const re = new Float64Array(nx * ny);
    const im = new Float64Array(nx * ny);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) re[y * nx + x] = from[y * w + x] - mean;
    fft2(re, im, nx, ny, -1);
    return { re, im };
  };
  const A = spread(a);
  const B = spread(b);
  const re = new Float64Array(nx * ny);
  const im = new Float64Array(nx * ny);
  for (let i = 0; i < re.length; i += 1) {
    re[i] = A.re[i] * B.re[i] + A.im[i] * B.im[i];
    im[i] = A.im[i] * B.re[i] - A.re[i] * B.im[i];
  }
  fft2(re, im, nx, ny, 1);
  let best = 0;
  let sum = 0;
  let squares = 0;
  for (let i = 0; i < re.length; i += 1) {
    if (re[i] > re[best]) best = i;
    sum += re[i];
    squares += re[i] * re[i];
  }
  const std = Math.sqrt(Math.max(0, squares / re.length - (sum / re.length) ** 2));
  const x = best % nx;
  const y = Math.floor(best / nx);
  // two flat pictures have no peak
  if (!std) return { dx: null, dy: null, snr: null };
  return { dx: x > nx / 2 ? x - nx : x, dy: y > ny / 2 ? y - ny : y, snr: re[best] / std };
}

const middle = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};
const round = (v, places) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(places)) : null);

function movieStats(file, name) {
  const movie = openMovie(file, name);
  const { width, height, frames } = movie;
  if (!(width >= BIN && height >= BIN && width <= MAX_SIDE && height <= MAX_SIDE)) throw new MovieError('the frames have an unusable size');
  const w = Math.floor(width / BIN);
  const h = Math.floor(height / BIN);
  const ends = Math.min(ENDS, Math.max(1, Math.floor(frames / 2)));
  const first = new Float64Array(w * h);
  const last = new Float64Array(w * h);
  const means = [];
  const pixels = new Float32Array(width * height);
  for (let f = 0; f < frames; f += 1) {
    movie.frame(f, pixels);
    let sum = 0;
    for (let i = 0; i < pixels.length; i += 1) sum += pixels[i];
    means.push(sum / pixels.length);
    for (const into of [f < ends ? first : null, f >= frames - ends ? last : null]) {
      if (!into) continue;
      for (let y = 0; y < h * BIN; y += 1) {
        const row = ((y / BIN) | 0) * w;
        for (let x = 0; x < w * BIN; x += 1) into[row + ((x / BIN) | 0)] += pixels[y * width + x];
      }
    }
  }
  const average = list => list.reduce((a, b) => a + b, 0) / list.length;
  const peak = correlate(first, last, w, h);
  return {
    frames,
    meanStep: frames > 1 ? round(middle(means.slice(1).map((m, i) => Math.abs(m - means[i]))), 6) : null,
    rateStart: round(average(means.slice(0, ends)), 4),
    rateEnd: round(average(means.slice(-ends)), 4),
    driftPeakPx: peak.dx === null ? null : round(Math.hypot(peak.dx, peak.dy) * BIN, 1),
    peakSnr: round(peak.snr, 2),
    frameMeans: means.slice(0, MAX_MEANS).map(m => round(m, 4))
  };
}

module.exports = { movieStats, unLzw, correlate, MovieError };
