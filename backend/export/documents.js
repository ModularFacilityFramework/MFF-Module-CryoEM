// The lines of a collection-parameters document (a .docx or a .txt kept with a
// dataset) that say something of how the data was collected. Only those lines
// leave, never the whole text, and never one with an e-mail address. A .docx is
// a zip: only its word/document.xml is read, in memory, and nothing is written.
// Pure: the reader is given read(offset, length) -> Buffer.
const zlib = require('zlib');

const MAX_LINES = 40;
const MAX_LINE = 300;
const MAX_XML = 8 * 1024 * 1024;
const MAX_TEXT = 1024 * 1024;
const MAX_CHUNK = 1024 * 1024;
const MAX_ENTRIES = 5000;
const MAX_CENTRAL = 2 * 1024 * 1024;
const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

// what makes a line worth passing on: the instrument, the camera and how the data was taken, or a date
const ABOUT = new RegExp([
  'microscope', 'instrument', 'camera', 'detector', 'kv\\b', 'ke-?v\\b', 'voltage', 'hardware', 'pixel', 'magnification', '\\bmag\\b', 'dose', 'exposure', 'frames?\\b', '\\bepu\\b',
  '\\b\\d{1,2}[/.-]\\d{1,2}[/.-]\\d{2,4}\\b', '\\b\\d{4}-\\d{2}-\\d{2}\\b', '\\b\\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]* \\d{2,4}\\b'
].join('|'), 'i');
const EMAIL = /[^\s@]+@[^\s@]+/;

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const decode = text => text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-z]+);/g, (all, name) => {
  if (name[0] !== '#') return Object.prototype.hasOwnProperty.call(entities, name) ? entities[name] : all;
  const code = name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1));
  return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ' ';
});

const tidy = line => line.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();

// the lines worth passing on, of text already split into lines
function pickLines(lines) {
  const out = [];
  for (const raw of lines) {
    const line = tidy(raw).slice(0, MAX_LINE);
    if (!line || EMAIL.test(line) || !ABOUT.test(line)) continue;
    out.push(line);
    if (out.length >= MAX_LINES) break;
  }
  return out;
}

// the paragraphs of a word/document.xml
function paragraphsOf(xml) {
  return xml.split(/<\/w:p>/).map(p => decode([...p.replace(/<w:(tab|br|cr)\b[^>]*\/>/g, '</w:t><w:t> ')
    .matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>/g)].map(m => m[1]).join('')));
}

// word/document.xml out of a zip, as text; throws on anything it does not understand
function docxXml(read, size) {
  if (size < 22) throw new Error('not a zip');
  const tailAt = Math.max(0, size - 65557);
  const tail = read(tailAt, size - tailAt);
  let at = -1;
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) === EOCD) { at = i; break; }
  }
  if (at < 0) throw new Error('not a zip');
  const count = tail.readUInt16LE(at + 10);
  const centralSize = tail.readUInt32LE(at + 12);
  const centralAt = tail.readUInt32LE(at + 16);
  if (count === 0xffff || centralSize === 0xffffffff || centralAt === 0xffffffff) throw new Error('a zip too large to read');
  if (count > MAX_ENTRIES || centralSize > MAX_CENTRAL || centralAt + centralSize > size) throw new Error('a damaged zip');
  const central = read(centralAt, centralSize);
  let p = 0;
  for (let n = 0; n < count && p + 46 <= central.length; n += 1) {
    if (central.readUInt32LE(p) !== CENTRAL) throw new Error('a damaged zip');
    const method = central.readUInt16LE(p + 10);
    const packed = central.readUInt32LE(p + 20);
    const nameLength = central.readUInt16LE(p + 28);
    const rest = central.readUInt16LE(p + 30) + central.readUInt16LE(p + 32);
    const local = central.readUInt32LE(p + 42);
    const name = central.toString('utf8', p + 46, p + 46 + nameLength);
    p += 46 + nameLength + rest;
    if (name !== 'word/document.xml') continue;
    if (packed > MAX_XML || local + 30 > size) throw new Error('a damaged zip');
    const head = read(local, 30);
    if (head.readUInt32LE(0) !== LOCAL) throw new Error('a damaged zip');
    const start = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    if (start + packed > size) throw new Error('a damaged zip');
    const parts = [];
    for (let done = 0; done < packed; done += MAX_CHUNK) parts.push(read(start + done, Math.min(MAX_CHUNK, packed - done)));
    const data = Buffer.concat(parts);
    if (method === 0) return data.toString('utf8');
    if (method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_XML }).toString('utf8');
    throw new Error('a zip with a method not read');
  }
  throw new Error('no word/document.xml');
}

// -> the lines worth passing on, of a .docx (kind 'docx') or a .txt (kind 'txt')
function linesOf(kind, read, size) {
  if (kind === 'docx') return pickLines(paragraphsOf(docxXml(read, size)));
  if (size > MAX_TEXT) throw new Error('too large');
  const text = read(0, Math.min(size, MAX_TEXT)).toString('utf8');
  return pickLines(text.split(/\r?\n|\r/));
}

module.exports = { linesOf, pickLines, paragraphsOf, docxXml, MAX_LINES };
