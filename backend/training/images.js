// Images for training examples: MRC read, TIFF write (the lossless raw image),
// grey levels for showing, a coloured frame as the mark, and a baseline JPEG
// encoder (the marked image). Nothing here touches a disc.

const { deflateSync } = require('zlib');

const MRC_HEADER = 1024;
const MAX_SIDE = 8192;

class ImageError extends Error {}

// an MRC file or stack: { nx, ny, nz, mode, psizeA, slice(k) -> Float32Array }
function readMrc(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MRC_HEADER) throw new ImageError('not an MRC file');
  const nx = buf.readInt32LE(0);
  const ny = buf.readInt32LE(4);
  const nz = buf.readInt32LE(8);
  const mode = buf.readInt32LE(12);
  const nsymbt = buf.readInt32LE(92);
  if (!(nx > 0 && ny > 0 && nz > 0 && nx <= MAX_SIDE && ny <= MAX_SIDE) || nsymbt < 0) throw new ImageError('not an MRC file');
  const bytes = { 0: 1, 1: 2, 2: 4, 6: 2, 12: 2 }[mode];
  if (!bytes) throw new ImageError(`MRC mode ${mode} is not read`);
  const dataAt = MRC_HEADER + nsymbt;
  const sliceBytes = nx * ny * bytes;
  if (dataAt + sliceBytes * nz > buf.length) throw new ImageError('the MRC file is shorter than its header says');
  const mx = buf.readInt32LE(28);
  const cellX = buf.readFloatLE(40);
  const psizeA = mx > 0 && cellX > 0 ? cellX / mx : null;
  const read = {
    0: at => buf.readInt8(at), 1: at => buf.readInt16LE(at), 2: at => buf.readFloatLE(at),
    6: at => buf.readUInt16LE(at), 12: at => half(buf.readUInt16LE(at))
  }[mode];
  return {
    nx, ny, nz, mode, psizeA,
    slice(k) {
      if (!(k >= 0 && k < nz)) throw new ImageError(`the MRC stack has no slice ${k}`);
      const out = new Float32Array(nx * ny);
      const from = dataAt + k * sliceBytes;
      for (let i = 0; i < nx * ny; i += 1) out[i] = read(from + i * bytes);
      return out;
    }
  };
}

function half(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

// one image as a TIFF file: 32-bit float, one page, one strip, uncompressed,
// little-endian, and no tag but those an image needs (no description, software,
// date or host)
function writeTiffFloat(pixels, nx, ny) {
  const data = nx * ny * 4;
  const tags = [
    [256, 4, 1, nx], // ImageWidth
    [257, 4, 1, ny], // ImageLength
    [258, 3, 1, 32], // BitsPerSample
    [259, 3, 1, 1], // Compression: none
    [262, 3, 1, 1], // Photometric: black is zero
    [273, 4, 1, 0], // StripOffsets, filled below
    [277, 3, 1, 1], // SamplesPerPixel
    [278, 4, 1, ny], // RowsPerStrip
    [279, 4, 1, data], // StripByteCounts
    [284, 3, 1, 1], // PlanarConfiguration
    [339, 3, 1, 3] // SampleFormat: IEEE float
  ];
  const ifdAt = 8;
  const ifdBytes = 2 + tags.length * 12 + 4;
  const dataAt = ifdAt + ifdBytes;
  const out = Buffer.alloc(dataAt + data);
  out.write('II', 0, 'latin1');
  out.writeUInt16LE(42, 2);
  out.writeUInt32LE(ifdAt, 4);
  out.writeUInt16LE(tags.length, ifdAt);
  tags.forEach(([tag, type, count, value], k) => {
    const at = ifdAt + 2 + k * 12;
    out.writeUInt16LE(tag, at);
    out.writeUInt16LE(type, at + 2);
    out.writeUInt32LE(count, at + 4);
    const v = tag === 273 ? dataAt : value;
    if (type === 3) out.writeUInt16LE(v, at + 8);
    else out.writeUInt32LE(v, at + 8);
  });
  out.writeUInt32LE(0, ifdAt + 2 + tags.length * 12); // no next page
  for (let i = 0; i < pixels.length; i += 1) out.writeFloatLE(pixels[i], dataAt + i * 4);
  return out;
}

// the share of a picture's pixels left beyond black, and as many beyond white
const CLIP = 0.005;

// Grey levels 0-255 between the picture's own 0.5 and 99.5 percentiles: the few
// pixels beyond are black or white, so that they do not set the contrast of all
// the others. (A range of so many standard deviations turns the middle of a
// class average plain white: the particle is its brightest part, on a wide flat
// background. Darkest to brightest leaves it dim.)
function toGrey(pixels) {
  const sorted = Float32Array.from(pixels).filter(Number.isFinite).sort();
  const n = sorted.length;
  const at = q => {
    const where = q * (n - 1);
    const i = Math.floor(where);
    return i + 1 < n ? sorted[i] + (where - i) * (sorted[i + 1] - sorted[i]) : sorted[i];
  };
  let lo = n ? at(CLIP) : 0;
  let hi = n ? at(1 - CLIP) : 0;
  // all but a few pixels alike: those few are the picture
  if (!(hi > lo) && n) [lo, hi] = [sorted[0], sorted[n - 1]];
  const span = hi > lo ? hi - lo : 1;
  const out = new Uint8Array(pixels.length);
  for (let i = 0; i < pixels.length; i += 1) out[i] = Math.max(0, Math.min(255, Math.round(((pixels[i] - lo) / span) * 255)));
  return out;
}

// the image k times larger (nearest pixel), in colour, with a frame of the
// colour given round it: the mark
function framed(grey, nx, ny, colour, { scale = 1, border = 6 } = {}) {
  const w = nx * scale + 2 * border;
  const h = ny * scale + 2 * border;
  const rgb = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const o = (y * w + x) * 3;
      const ix = Math.floor((x - border) / scale);
      const iy = Math.floor((y - border) / scale);
      if (x < border || y < border || x >= w - border || y >= h - border || ix >= nx || iy >= ny) {
        rgb[o] = colour[0]; rgb[o + 1] = colour[1]; rgb[o + 2] = colour[2];
      } else {
        const v = grey[iy * nx + ix];
        rgb[o] = v; rgb[o + 1] = v; rgb[o + 2] = v;
      }
    }
  }
  return { rgb, width: w, height: h };
}

// ---- baseline JPEG (4:4:4, standard tables), no metadata segments ----

const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const LUMA_Q = [16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56, 14, 17, 22, 29, 51, 87, 80, 62,
  18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99];
const CHROMA_Q = [17, 18, 24, 47, 99, 99, 99, 99, 18, 21, 26, 66, 99, 99, 99, 99, 24, 26, 56, 99, 99, 99, 99, 99, 47, 66, 99, 99, 99, 99, 99, 99,
  99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99, 99];
const DC_LUMA = { counts: [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const DC_CHROMA = { counts: [0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], values: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] };
const AC_LUMA = {
  counts: [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 0x7d],
  values: [0x01, 0x02, 0x03, 0x00, 0x04, 0x11, 0x05, 0x12, 0x21, 0x31, 0x41, 0x06, 0x13, 0x51, 0x61, 0x07, 0x22, 0x71, 0x14, 0x32, 0x81, 0x91,
    0xa1, 0x08, 0x23, 0x42, 0xb1, 0xc1, 0x15, 0x52, 0xd1, 0xf0, 0x24, 0x33, 0x62, 0x72, 0x82, 0x09, 0x0a, 0x16, 0x17, 0x18, 0x19, 0x1a, 0x25,
    0x26, 0x27, 0x28, 0x29, 0x2a, 0x34, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54, 0x55,
    0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x83, 0x84,
    0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7, 0xa8, 0xa9,
    0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3, 0xd4, 0xd5,
    0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa]
};
const AC_CHROMA = {
  counts: [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 0x77],
  values: [0x00, 0x01, 0x02, 0x03, 0x11, 0x04, 0x05, 0x21, 0x31, 0x06, 0x12, 0x41, 0x51, 0x07, 0x61, 0x71, 0x13, 0x22, 0x32, 0x81, 0x08, 0x14,
    0x42, 0x91, 0xa1, 0xb1, 0xc1, 0x09, 0x23, 0x33, 0x52, 0xf0, 0x15, 0x62, 0x72, 0xd1, 0x0a, 0x16, 0x24, 0x34, 0xe1, 0x25, 0xf1, 0x17, 0x18,
    0x19, 0x1a, 0x26, 0x27, 0x28, 0x29, 0x2a, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3a, 0x43, 0x44, 0x45, 0x46, 0x47, 0x48, 0x49, 0x4a, 0x53, 0x54,
    0x55, 0x56, 0x57, 0x58, 0x59, 0x5a, 0x63, 0x64, 0x65, 0x66, 0x67, 0x68, 0x69, 0x6a, 0x73, 0x74, 0x75, 0x76, 0x77, 0x78, 0x79, 0x7a, 0x82,
    0x83, 0x84, 0x85, 0x86, 0x87, 0x88, 0x89, 0x8a, 0x92, 0x93, 0x94, 0x95, 0x96, 0x97, 0x98, 0x99, 0x9a, 0xa2, 0xa3, 0xa4, 0xa5, 0xa6, 0xa7,
    0xa8, 0xa9, 0xaa, 0xb2, 0xb3, 0xb4, 0xb5, 0xb6, 0xb7, 0xb8, 0xb9, 0xba, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc8, 0xc9, 0xca, 0xd2, 0xd3,
    0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7, 0xe8, 0xe9, 0xea, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8,
    0xf9, 0xfa]
};

// code -> [bits, length] for each symbol
function huffman({ counts, values }) {
  const table = new Map();
  let code = 0;
  let k = 0;
  for (let len = 1; len <= 16; len += 1) {
    for (let i = 0; i < counts[len - 1]; i += 1) {
      table.set(values[k], [code, len]);
      code += 1;
      k += 1;
    }
    code <<= 1;
  }
  return table;
}
const TABLES = { dcL: huffman(DC_LUMA), acL: huffman(AC_LUMA), dcC: huffman(DC_CHROMA), acC: huffman(AC_CHROMA) };

const scaled = (table, quality) => {
  const q = Math.max(1, Math.min(100, quality));
  const s = q < 50 ? 5000 / q : 200 - 2 * q;
  return table.map(v => Math.max(1, Math.min(255, Math.floor((v * s + 50) / 100))));
};

// forward DCT of an 8×8 block (straightforward, exact enough for images this size)
const COS = Array.from({ length: 8 }, (_, x) => Array.from({ length: 8 }, (__, u) => Math.cos(((2 * x + 1) * u * Math.PI) / 16)));
function dct(block) {
  const out = new Float64Array(64);
  for (let v = 0; v < 8; v += 1) {
    for (let u = 0; u < 8; u += 1) {
      let s = 0;
      for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) s += block[y * 8 + x] * COS[x][u] * COS[y][v];
      const cu = u === 0 ? Math.SQRT1_2 : 1;
      const cv = v === 0 ? Math.SQRT1_2 : 1;
      out[v * 8 + u] = 0.25 * cu * cv * s;
    }
  }
  return out;
}

function encodeJpeg(rgb, width, height, quality = 90) {
  if (!(width > 0 && height > 0 && width <= 65535 && height <= 65535)) throw new ImageError('image size');
  const qL = scaled(LUMA_Q, quality);
  const qC = scaled(CHROMA_Q, quality);
  const bytes = [];
  const marker = (m, payload) => { bytes.push(0xff, m, (payload.length + 2) >> 8, (payload.length + 2) & 0xff, ...payload); };
  bytes.push(0xff, 0xd8);
  marker(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]); // JFIF, no thumbnail
  marker(0xdb, [0, ...ZIGZAG.map(i => qL[i]), 1, ...ZIGZAG.map(i => qC[i])]);
  marker(0xc0, [8, height >> 8, height & 0xff, width >> 8, width & 0xff, 3, 1, 0x11, 0, 2, 0x11, 1, 3, 0x11, 1]);
  const dht = (cls, id, t) => [(cls << 4) | id, ...t.counts, ...t.values];
  marker(0xc4, [...dht(0, 0, DC_LUMA), ...dht(1, 0, AC_LUMA), ...dht(0, 1, DC_CHROMA), ...dht(1, 1, AC_CHROMA)]);
  marker(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]);

  let acc = 0;
  let nbits = 0;
  const put = (code, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      acc = (acc << 1) | ((code >> i) & 1);
      nbits += 1;
      if (nbits === 8) {
        bytes.push(acc);
        if (acc === 0xff) bytes.push(0);
        acc = 0;
        nbits = 0;
      }
    }
  };
  const category = v => { let a = Math.abs(v); let n = 0; while (a) { n += 1; a >>= 1; } return n; };
  const bitsOf = (v, n) => (v >= 0 ? v : v + (1 << n) - 1);
  const block = (data, q, prev, dc, ac) => {
    const coeffs = dct(data);
    const z = ZIGZAG.map(i => Math.round(coeffs[i] / q[i]));
    const diff = z[0] - prev;
    const n = category(diff);
    put(...dc.get(n));
    if (n) put(bitsOf(diff, n), n);
    let run = 0;
    for (let k = 1; k < 64; k += 1) {
      if (z[k] === 0) { run += 1; continue; }
      while (run > 15) { put(...ac.get(0xf0)); run -= 16; }
      const m = category(z[k]);
      put(...ac.get((run << 4) | m));
      put(bitsOf(z[k], m), m);
      run = 0;
    }
    if (run) put(...ac.get(0x00));
    return z[0];
  };
  const Y = new Float64Array(64); const Cb = new Float64Array(64); const Cr = new Float64Array(64);
  let pY = 0; let pCb = 0; let pCr = 0;
  for (let by = 0; by < height; by += 8) {
    for (let bx = 0; bx < width; bx += 8) {
      for (let y = 0; y < 8; y += 1) {
        for (let x = 0; x < 8; x += 1) {
          const px = Math.min(bx + x, width - 1);
          const py = Math.min(by + y, height - 1);
          const o = (py * width + px) * 3;
          const r = rgb[o]; const g = rgb[o + 1]; const b = rgb[o + 2];
          Y[y * 8 + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
          Cb[y * 8 + x] = -0.168736 * r - 0.331264 * g + 0.5 * b;
          Cr[y * 8 + x] = 0.5 * r - 0.418688 * g - 0.081312 * b;
        }
      }
      pY = block(Y, qL, pY, TABLES.dcL, TABLES.acL);
      pCb = block(Cb, qC, pCb, TABLES.dcC, TABLES.acC);
      pCr = block(Cr, qC, pCr, TABLES.dcC, TABLES.acC);
    }
  }
  if (nbits) put((1 << (8 - nbits)) - 1, 8 - nbits);
  bytes.push(0xff, 0xd9);
  return Buffer.from(bytes);
}

// ---- PNG, 8-bit grey ----

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const out = Buffer.alloc(body.length + 8);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), body.length + 4);
  return out;
}

function encodePng(grey, width, height) {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8; // bits; colour type 0 (grey), no interlace
  const rows = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) rows[y * (width + 1) + 1 + x] = grey[y * width + x];
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

// an image averaged down so that neither side is over `max`
function shrunk(pixels, nx, ny, max) {
  const scale = Math.max(1, Math.max(nx, ny) / max);
  if (scale === 1) return { pixels, nx, ny };
  const w = Math.max(1, Math.round(nx / scale));
  const h = Math.max(1, Math.round(ny / scale));
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const [y0, y1] = [Math.floor((y * ny) / h), Math.floor(((y + 1) * ny) / h)];
    for (let x = 0; x < w; x += 1) {
      const [x0, x1] = [Math.floor((x * nx) / w), Math.floor(((x + 1) * nx) / w)];
      let sum = 0;
      for (let j = y0; j < y1; j += 1) for (let i = x0; i < x1; i += 1) sum += pixels[j * nx + i];
      out[y * w + x] = sum / ((y1 - y0) * (x1 - x0));
    }
  }
  return { pixels: out, nx: w, ny: h };
}

module.exports = { readMrc, writeTiffFloat, toGrey, framed, encodeJpeg, encodePng, shrunk, ImageError };
