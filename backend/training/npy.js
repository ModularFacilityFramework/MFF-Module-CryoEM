// Reads a cryoSPARC result file (.cs): a NumPy .npy file holding one structured
// array (one row per item, one named field per column). Only fixed-size fields
// are read: numbers, booleans and byte strings ('S'). A file with an object
// field ('O', pickled) or another layout is refused: nothing in it is run.
//
// readNpy(buffer) -> { rows, fields: [{ name, type, shape }], column(name) -> [] }
// npyColumn(file, name, each, also): one plain field of a file of any size, row
// by row, a piece at a time (a particles file can be larger than a GB), with a
// second field of the same row if named.

const MAGIC = Buffer.from([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59]); // \x93NUMPY
const MAX_HEADER = 1024 * 1024;
const PIECE = 8 * 1024 * 1024;

class NpyError extends Error {}

// the header: a Python dict literal with 'descr', 'fortran_order' and 'shape'
function parseHeader(text) {
  let at = 0;
  const fail = why => { throw new NpyError(`not a readable .cs file (${why})`); };
  const space = () => { while (at < text.length && /\s/.test(text[at])) at += 1; };
  const value = () => {
    space();
    const c = text[at];
    if (c === '{') {
      at += 1;
      const dict = {};
      for (;;) {
        space();
        if (text[at] === '}') { at += 1; return dict; }
        const key = value();
        space();
        if (text[at] !== ':') fail('header');
        at += 1;
        dict[key] = value();
        space();
        if (text[at] === ',') at += 1;
      }
    }
    if (c === '[' || c === '(') {
      const close = c === '[' ? ']' : ')';
      at += 1;
      const list = [];
      for (;;) {
        space();
        if (text[at] === close) { at += 1; return list; }
        list.push(value());
        space();
        if (text[at] === ',') at += 1;
      }
    }
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, at + 1);
      if (end < 0) fail('header');
      const s = text.slice(at + 1, end);
      at = end + 1;
      return s;
    }
    const word = /^(True|False|None|-?\d+)/.exec(text.slice(at));
    if (!word) fail('header');
    at += word[0].length;
    if (word[0] === 'True') return true;
    if (word[0] === 'False') return false;
    if (word[0] === 'None') return null;
    return Number(word[0]);
  };
  const dict = value();
  if (!dict || typeof dict !== 'object' || Array.isArray(dict)) fail('header');
  return dict;
}

const SIZES = { f: [2, 4, 8], i: [1, 2, 4, 8], u: [1, 2, 4, 8], b: [1], S: null, V: null };

// one field's type: '<f4', '|u1', '|S64', '|b1', ...
function fieldType(code) {
  const m = /^([<>|=])([fiubSV])(\d+)$/.exec(code);
  if (!m) throw new NpyError(`a .cs field of type ${code} is not read`);
  const [, order, kind, size] = m;
  const bytes = Number(size);
  if (SIZES[kind] && !SIZES[kind].includes(bytes)) throw new NpyError(`a .cs field of type ${code} is not read`);
  if (order === '>' && bytes > 1) throw new NpyError('big-endian .cs files are not read');
  return { kind, bytes };
}

function readOne(buf, at, { kind, bytes }) {
  if (kind === 'f') return bytes === 4 ? buf.readFloatLE(at) : (bytes === 8 ? buf.readDoubleLE(at) : halfToFloat(buf.readUInt16LE(at)));
  if (kind === 'b') return buf[at] !== 0;
  if (kind === 'u') return bytes === 8 ? Number(buf.readBigUInt64LE(at)) : buf.readUIntLE(at, bytes);
  if (kind === 'i') return bytes === 8 ? Number(buf.readBigInt64LE(at)) : buf.readIntLE(at, bytes);
  if (kind === 'S') {
    let end = at;
    while (end < at + bytes && buf[end] !== 0) end += 1;
    return buf.toString('utf8', at, end);
  }
  return null; // 'V': padding
}

function halfToFloat(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const exp = (h >> 10) & 0x1f;
  const frac = h & 0x3ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac ? NaN : sign * Infinity;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

// Where the header ends and how the rows are laid out. `buf` holds at least the
// whole header of a file of `size` bytes.
function layoutOf(buf, size) {
  if (!Buffer.isBuffer(buf) || buf.length < 10 || !buf.subarray(0, 6).equals(MAGIC)) {
    throw new NpyError('not a readable .cs file (no NumPy header)');
  }
  const major = buf[6];
  let headerLength;
  let start;
  if (major === 1) { headerLength = buf.readUInt16LE(8); start = 10; }
  else if (major === 2 || major === 3) { headerLength = buf.readUInt32LE(8); start = 12; }
  else throw new NpyError(`a .cs file of NumPy format ${major} is not read`);
  if (headerLength > MAX_HEADER || start + headerLength > buf.length) throw new NpyError('not a readable .cs file (header)');
  const header = parseHeader(buf.toString(major === 3 ? 'utf8' : 'latin1', start, start + headerLength));
  if (header.fortran_order) throw new NpyError('a Fortran-ordered .cs file is not read');
  if (!Array.isArray(header.shape) || header.shape.length !== 1) throw new NpyError('a .cs file must hold one list of rows');
  if (!Array.isArray(header.descr)) throw new NpyError('a .cs file must have named fields');
  const rows = header.shape[0];
  const fields = [];
  let offset = 0;
  for (const entry of header.descr) {
    if (!Array.isArray(entry) || entry.length < 2 || typeof entry[1] !== 'string') {
      throw new NpyError('a .cs file with nested fields is not read');
    }
    const [name, code, shape = []] = entry;
    if (code.includes('O')) throw new NpyError(`the .cs field ${name} is a Python object, which is not read`);
    const type = fieldType(code);
    const count = shape.reduce((a, b) => a * b, 1);
    fields.push({ name, code, type, shape, count, offset });
    offset += type.bytes * count;
  }
  const rowBytes = offset;
  const dataAt = start + headerLength;
  if (!Number.isInteger(rows) || rows < 0 || dataAt + rowBytes * rows > size) {
    throw new NpyError('the .cs file is shorter than its header says');
  }
  return { rows, fields, rowBytes, dataAt, byName: new Map(fields.map(f => [f.name, f])) };
}

function readNpy(buf) {
  const { rows, fields, rowBytes, dataAt, byName } = layoutOf(buf, buf ? buf.length : 0);
  return {
    rows,
    fields: fields.filter(f => f.type.kind !== 'V').map(f => ({ name: f.name, type: f.code, shape: f.shape })),
    has: name => byName.has(name),
    // every row's value of one field (a list for a field with a shape)
    column(name) {
      const f = byName.get(name);
      if (!f) throw new NpyError(`the .cs file has no field ${name}`);
      const out = new Array(rows);
      for (let r = 0; r < rows; r += 1) {
        const at = dataAt + r * rowBytes + f.offset;
        if (f.count === 1 && !f.shape.length) out[r] = readOne(buf, at, f.type);
        else {
          const list = new Array(f.count);
          for (let k = 0; k < f.count; k += 1) list[k] = readOne(buf, at + k * f.type.bytes, f.type);
          out[r] = list;
        }
      }
      return out;
    }
  };
}

// `length` bytes from `position`, or an error: one read may give less
function exactly(file, buffer, length, position) {
  let done = 0;
  while (done < length) {
    const got = file.read(buffer, done, length - done, position + done);
    if (!got) throw new NpyError('the .cs file is shorter than its header says');
    done += got;
  }
  return buffer;
}

// Calls each(value, other) for every row's value of one field with no shape, and
// returns the number of rows. `also` names a second such field, given as `other`:
// null where the file has no such field.
// file: { size, read(buffer, offset, length, position) }
function npyColumn(file, name, each, also) {
  const start = exactly(file, Buffer.alloc(Math.min(12, file.size)), Math.min(12, file.size), 0);
  let wanted = start.length;
  if (start.length >= 12) wanted = start[6] === 1 ? 10 + start.readUInt16LE(8) : 12 + start.readUInt32LE(8);
  const head = Math.min(wanted, file.size, 12 + MAX_HEADER);
  const { rows, rowBytes, dataAt, byName } = layoutOf(exactly(file, Buffer.alloc(head), head, 0), file.size);
  const f = byName.get(name);
  if (!f) throw new NpyError(`the .cs file has no field ${name}`);
  if (f.count !== 1 || f.shape.length) throw new NpyError(`the .cs field ${name} is not a single value`);
  const extra = also ? byName.get(also) : null;
  const second = extra && extra.count === 1 && !extra.shape.length ? extra : null;
  const perPiece = Math.max(1, Math.floor(PIECE / rowBytes));
  const piece = Buffer.alloc(Math.min(rows, perPiece) * rowBytes);
  for (let row = 0; row < rows; row += perPiece) {
    const count = Math.min(perPiece, rows - row);
    exactly(file, piece, count * rowBytes, dataAt + row * rowBytes);
    for (let r = 0; r < count; r += 1) {
      const at = r * rowBytes;
      each(readOne(piece, at + f.offset, f.type), second ? readOne(piece, at + second.offset, second.type) : null);
    }
  }
  return rows;
}

// A plain array of numbers (.npy without named fields): { shape, values }, in C order
function readArray(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12 || !buf.subarray(0, 6).equals(MAGIC)) {
    throw new NpyError('not a readable .npy file (no NumPy header)');
  }
  const [length, start] = buf[6] === 1 ? [buf.readUInt16LE(8), 10] : [buf.readUInt32LE(8), 12];
  if (length > MAX_HEADER || start + length > buf.length) throw new NpyError('not a readable .npy file (header)');
  const { descr, fortran_order: fortran, shape } = parseHeader(buf.toString('latin1', start, start + length));
  if (fortran || typeof descr !== 'string' || !Array.isArray(shape)) throw new NpyError('this .npy array is not read');
  const type = fieldType(descr);
  if (!['f', 'i', 'u'].includes(type.kind)) throw new NpyError('this .npy array does not hold numbers');
  const count = shape.reduce((a, b) => a * b, 1);
  if (!Number.isInteger(count) || count < 0 || start + length + count * type.bytes > buf.length) {
    throw new NpyError('the .npy file is shorter than its header says');
  }
  const values = new Array(count);
  for (let i = 0; i < count; i += 1) values[i] = readOne(buf, start + length + i * type.bytes, type);
  return { shape, values };
}

module.exports = { readNpy, npyColumn, readArray, NpyError };
