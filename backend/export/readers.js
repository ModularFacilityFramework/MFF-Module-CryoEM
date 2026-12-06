// What the export's check reads from the three files it may open: one EPU XML,
// one movie's header and the gain file's header. Only the values named here are
// returned: such a file can hold much more. Each reader is given
// read(offset, length) -> Buffer, so these functions touch no disc themselves.
const { parseXml, textAt, all } = require('./xml');

const MAX_FRAMES = 20000;
const MAX_ENTRIES = 1000;
const MAX_METADATA = 1024 * 1024;
const TAG_WIDTH = 256;
const TAG_HEIGHT = 257;
const TAG_BITS = 258;
const TAG_COMPRESSION = 259;
// the XML an EER movie carries in its first IFD
const TAG_EER = 65001;
const NUMBER_TYPES = { 3: 2, 4: 4, 16: 8 }; // SHORT, LONG, LONG8
const MAX_SIDE = 100000;

const number = text => {
  if (typeof text !== 'string' || !/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(text.trim())) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};
const positive = text => {
  const value = number(text);
  return value !== null && value > 0 ? value : null;
};
const word = (text, max = 120) => String(text || '').replace(/\p{Cc}/gu, ' ').trim().slice(0, max);
const yesNo = text => (/^true$/i.test(text) ? true : (/^false$/i.test(text) ? false : null));

// an EPU acquisition XML
function readEpuXml(source) {
  const root = parseXml(source);
  if (root.name !== 'MicroscopeImage') throw new Error('not an EPU image XML');
  const custom = new Map();
  for (const holder of all(root, 'CustomData')) {
    const pairs = e => {
      const key = textAt(e, 'Key');
      if (key) custom.set(key, textAt(e, 'Value'));
      e.children.forEach(pairs);
    };
    pairs(holder);
  }
  const gainKey = [...custom.keys()].find(k => /^Detectors\[[^\]]*\]\.EerGainReference$/.test(k) && custom.get(k));
  const camera = 'microscopeData/acquisition/camera';
  return {
    pixelSizeM: positive(textAt(root, 'SpatialScale/pixelSize/x/numericValue')),
    voltageV: positive(textAt(root, 'microscopeData/gun/AccelerationVoltage')),
    microscope: word(textAt(root, 'microscopeData/instrument/InstrumentModel')),
    readoutWidth: positive(textAt(root, `${camera}/ReadoutArea/width`)),
    binning: positive(textAt(root, `${camera}/Binning/x`)),
    doseOnSample: positive(custom.get('DoseOnSample')),
    dose: positive(custom.get('Dose')),
    phasePlate: yesNo(custom.get('PhasePlateUsed') || ''),
    // the name only: the rest is a path on the microscope's computer
    gainName: gainKey ? word(custom.get(gainKey).split(/[\\/]/).pop(), 255) : ''
  };
}

// What an EPU image XML says of the instrument, the camera, the detectors and the
// energy filter, for finding out which microscope a dataset came from. Only the
// values named here leave: the XML also holds the computer's name and the
// operator's, serial numbers and gain paths. A value that is not there is '' or
// null, or has no row: nothing is worked out from another.
const CAMERA_FIELDS = ['Name', 'CameraLocation', 'SuperResolutionFactor', 'ExposureTime', 'DarkGainCorrection',
  'ElectronCountingEnabled', 'EnableCompression', 'NumberOffractions'];
const CUSTOM_KEYS = ['DetectorCommercialName', 'BinaryResult.Detector', 'DoseOnCamera'];
const DETECTOR_KEY = /^Detectors\[([^\]]{1,60})\]\.(.{1,100})$/;
const DETECTOR_FIELDS = ['CommercialName', 'ElectronCounted', 'FrameRate', 'TotalDose', 'DoseRate', 'CountsToElectrons'];
const FILTER_FIELDS = ['EnergySelectionSlitInserted', 'EnergySelectionSlitWidth', 'EnergyShift'];
const MAX_DEPTH = 8;

// { value, unit } of an element: its text, or a numericValue with its unit
function valueOfElement(e) {
  const numeric = e.children.find(c => c.name === 'numericValue' && !c.children.length);
  if (numeric) return { value: word(numeric.text, 200), unit: word(textAt(e, 'unit/symbol'), 20) };
  return e.children.length ? { value: '', unit: '' } : { value: word(e.text, 200), unit: '' };
}

// the first element of that name below `element` (any depth) that holds a value,
// or a Key/Value pair of that key: { value, unit } or null
function lookup(element, name, depth = 0) {
  if (!element || depth > MAX_DEPTH) return null;
  for (const c of element.children) {
    if (c.name === name) {
      const found = valueOfElement(c);
      if (found.value) return found;
    }
    if (textAt(c, 'Key') === name) {
      const value = word(textAt(c, 'Value'), 200);
      if (value) return { value, unit: '' };
    }
    const deeper = lookup(c, name, depth + 1);
    if (deeper) return deeper;
  }
  return null;
}

function readEpuInstrument(source) {
  const root = parseXml(source);
  if (root.name !== 'MicroscopeImage') throw new Error('not an EPU image XML');
  const camera = 'microscopeData/acquisition/camera';
  const rows = [];
  const row = (field, value, unit = '', note = '') => { if (value) rows.push({ field, value, unit, note }); };
  // the detectors EPU names in its custom data: Detectors[<name>].<setting>
  const detectors = [];
  const custom = new Map();
  const detectorRows = [];
  for (const holder of all(root, 'CustomData')) {
    const walk = e => {
      const key = textAt(e, 'Key');
      const found = DETECTOR_KEY.exec(key);
      if (found) {
        const name = word(found[1], 60);
        if (!detectors.includes(name) && detectors.length < 10) detectors.push(name);
        if (DETECTOR_FIELDS.includes(found[2]) && detectorRows.length < 60) detectorRows.push([`detector/${found[2]}`, word(textAt(e, 'Value'), 200), `Detectors[${name}]`]);
      }
      if (CUSTOM_KEYS.includes(key) && !custom.has(key)) custom.set(key, word(textAt(e, 'Value'), 200));
      e.children.forEach(walk);
    };
    walk(holder);
  }
  const data = root.children.find(c => c.name === 'microscopeData');
  const at = (element, ...names) => names.reduce((x, n) => (x ? x.children.find(c => c.name === n) : undefined), element);
  // the application that wrote the file, and the nominal magnification
  const software = lookup(root, 'ApplicationSoftwareVersion');
  if (software) row('software/EpuVersion', software.value);
  const magnification = data ? lookup(data, 'NominalMagnification') : null;
  if (magnification) row('optics/NominalMagnification', magnification.value, magnification.unit);
  const cameraElement = at(data, 'acquisition', 'camera');
  if (cameraElement) {
    const field = name => lookup(cameraElement, name);
    const one = name => { const f = field(name); if (f) row(`camera/${name}`, f.value, f.unit); };
    ['Name', 'CameraLocation'].forEach(one);
    const area = at(cameraElement, 'ReadoutArea');
    const size = a => (area ? lookup(area, a) : null);
    if (size('width') && size('height')) row('camera/ReadoutArea', `${size('width').value}x${size('height').value}`);
    const bin = at(cameraElement, 'Binning');
    const b = a => (bin ? lookup(bin, a) : null);
    if (b('x') && b('y')) row('camera/Binning', `${b('x').value},${b('y').value}`);
    CAMERA_FIELDS.filter(n => !['Name', 'CameraLocation'].includes(n)).forEach(one);
  }
  for (const key of CUSTOM_KEYS) row(`custom/${key}`, custom.get(key));
  for (const [field, value, note] of detectorRows) row(field, value, '', note);
  const filter = at(data, 'optics', 'EnergyFilter');
  if (filter) for (const name of FILTER_FIELDS) { const f = lookup(filter, name); if (f) row(`filter/${name}`, f.value, f.unit); }
  return {
    model: word(textAt(root, 'microscopeData/instrument/InstrumentModel')),
    instrumentId: word(textAt(root, 'microscopeData/instrument/InstrumentID')),
    voltageV: positive(textAt(root, 'microscopeData/gun/AccelerationVoltage')),
    camera: word(textAt(root, `${camera}/Name`)),
    detectors,
    pixelSizeM: positive(textAt(root, 'SpatialScale/pixelSize/x/numericValue')),
    rows
  };
}

// EPU's session file (EpuSession.dm): only the elements named here, and only
// where they hold plain text, first one found of each; and the name of each camera
// of its acquisition settings. The layout of the file is not documented by its
// maker; what is not found is not reported
const SESSION_FIELDS = ['InstrumentModel', 'InstrumentID', 'MicroscopeID', 'MicroscopeModel', 'AccelerationVoltage',
  'CameraName', 'DetectorName'];
const SESSION_VERSIONS = ['ApplicationSoftwareVersion', 'EpuVersion'];
const MAX_CAMERAS = 5;
function readEpuSession(source) {
  const wanted = new Map(SESSION_FIELDS.map(name => [name.toLowerCase(), name]));
  const versions = new Set(SESSION_VERSIONS.map(n => n.toLowerCase()));
  const fields = new Map();
  const cameras = [];
  const walk = (e, parent) => {
    const name = wanted.get(e.name.toLowerCase());
    if (name && !e.children.length && !fields.has(name)) {
      const text = word(e.text);
      if (text) fields.set(name, text);
    }
    if (versions.has(e.name.toLowerCase()) && !e.children.length && !fields.has('software/EpuVersion')) {
      const text = word(e.text, 60);
      if (text) fields.set('software/EpuVersion', text);
    }
    // <camera><Name>..</Name></camera>, wherever the acquisition settings are
    if (e.name === 'Name' && !e.children.length && parent && parent.toLowerCase() === 'camera') {
      const text = word(e.text, 60);
      if (text && !cameras.includes(text) && cameras.length < MAX_CAMERAS) cameras.push(text);
    }
    e.children.forEach(c => walk(c, e.name));
  };
  walk(parseXml(source), '');
  return [...fields].map(([name, value]) => ({ name, value })).concat(cameras.map(value => ({ name: 'camera/Name', value })));
}

// the <item name="..."> values of an EER movie
function readEerXml(source) {
  const items = new Map(all({ children: [parseXml(source)] }, 'item')
    .map(e => [e.attributes.name, e.text.trim()]));
  return {
    frames: positive(items.get('numberOfFrames')),
    pixelSizeM: positive(items.get('sensorPixelSize.width')),
    dosePerPixel: positive(items.get('totalDose')),
    camera: word(items.get('cameraName'))
  };
}

// A TIFF or BigTIFF (EER movies and .gain files are TIFFs): the first image's
// size, the EER metadata if any, and the number of images
//   countFrames   walk the chain of IFDs (one per frame)
function readTiff(read, { countFrames = true } = {}) {
  const head = read(0, 16);
  const order = head.toString('latin1', 0, 2);
  if (order !== 'II' && order !== 'MM') throw new Error('not a TIFF');
  const le = order === 'II';
  const u16 = (b, at) => (le ? b.readUInt16LE(at) : b.readUInt16BE(at));
  const u32 = (b, at) => (le ? b.readUInt32LE(at) : b.readUInt32BE(at));
  const u64 = (b, at) => {
    const value = Number(le ? b.readBigUInt64LE(at) : b.readBigUInt64BE(at));
    if (!Number.isSafeInteger(value)) throw new Error('a damaged TIFF');
    return value;
  };
  const version = u16(head, 2);
  if (version !== 42 && version !== 43) throw new Error('not a TIFF');
  const big = version === 43;
  const countSize = big ? 8 : 2;
  const entrySize = big ? 20 : 12;
  const offsetSize = big ? 8 : 4;
  const offsetAt = (b, at) => (big ? u64(b, at) : u32(b, at));
  const first = big ? u64(head, 8) : u32(head, 4);

  const entryCount = at => {
    const b = read(at, countSize);
    const n = big ? u64(b, 0) : u16(b, 0);
    if (n < 1 || n > MAX_ENTRIES) throw new Error('a damaged TIFF');
    return n;
  };

  const entries = entryCount(first);
  const table = read(first + countSize, entries * entrySize);
  const found = { width: null, height: null, metadata: null, bitsPerSample: null, compression: null };
  for (let i = 0; i < entries; i += 1) {
    const at = i * entrySize;
    const tag = u16(table, at);
    const type = u16(table, at + 2);
    const count = big ? u64(table, at + 4) : u32(table, at + 4);
    const value = at + (big ? 12 : 8);
    if ((tag === TAG_WIDTH || tag === TAG_HEIGHT) && NUMBER_TYPES[type]) {
      const size = type === 3 ? u16(table, value) : (type === 4 ? u32(table, value) : u64(table, value));
      if (size < 1 || size > MAX_SIDE) throw new Error('a damaged TIFF');
      found[tag === TAG_WIDTH ? 'width' : 'height'] = size;
    } else if ((tag === TAG_BITS || tag === TAG_COMPRESSION) && type === 3 && count === 1) {
      found[tag === TAG_BITS ? 'bitsPerSample' : 'compression'] = u16(table, value);
    } else if (tag === TAG_EER && count > 0 && count <= MAX_METADATA) {
      // BYTE, ASCII or UNDEFINED: one byte each
      const bytes = count <= offsetSize ? table.subarray(value, value + count) : read(offsetAt(table, value), count);
      found.metadata = bytes.toString('utf8').replace(/\0+$/, '');
    }
  }
  if (!found.width || !found.height) throw new Error('a TIFF without an image size');

  let frames = null;
  if (countFrames) {
    const seen = new Set();
    let at = first;
    while (at && seen.size <= MAX_FRAMES) {
      if (seen.has(at)) throw new Error('a damaged TIFF');
      seen.add(at);
      const n = entryCount(at);
      at = offsetAt(read(at + countSize + n * entrySize, offsetSize), 0);
    }
    frames = at ? null : seen.size;
  }
  return { ...found, frames };
}

// an MRC header: the size and the pixel size in angstrom
function readMrc(read) {
  const head = read(0, 256);
  // the machine stamp says which way round the numbers are
  const big = head[212] === 0x11;
  const i32 = at => (big ? head.readInt32BE(at) : head.readInt32LE(at));
  const [width, height, sections, mx] = [i32(0), i32(4), i32(8), i32(28)];
  const cell = big ? head.readFloatBE(40) : head.readFloatLE(40);
  if (![width, height].every(n => n > 0 && n <= MAX_SIDE) || sections < 1 || sections > MAX_FRAMES * 50) {
    throw new Error('not an MRC header');
  }
  const pixelSize = mx > 0 && Number.isFinite(cell) && cell > 0 ? cell / mx : null;
  return { width, height, sections, pixelSizeA: pixelSize };
}

// CREMP's record of the collections it copied into a folder. Of each only the
// sample slot and the four values Import Movies needs are returned: the session
// and collection names can hold a person's name. A value that is not a usable
// number is null, as CREMP writes one it does not know
function readAcquisition(json) {
  let data;
  try {
    data = JSON.parse(json);
  } catch (err) {
    throw new Error('it is not JSON');
  }
  if (!data || data.format !== 'cremp_acquisition' || data.format_version !== 1 || !Array.isArray(data.collections)
    || data.collections.some(c => !c || typeof c !== 'object')) {
    throw new Error('it is not in a format MFF knows');
  }
  if (data.collections.length > MAX_ENTRIES) throw new Error('it lists too many collections');
  const above = value => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
  return data.collections.map(c => ({
    slot: typeof c.sample_slot === 'string' && c.sample_slot ? c.sample_slot : null,
    pixel_size_angstrom: above(c.pixel_size_angstrom),
    total_dose_e_per_angstrom2: above(c.total_dose_e_per_angstrom2),
    voltage_kv: above(c.voltage_kv),
    // 0 is a real aberration: CREMP writes null for one it does not know
    spherical_aberration_mm: c.spherical_aberration_mm === 0 ? 0 : above(c.spherical_aberration_mm)
  }));
}

module.exports = { readEpuXml, readEpuInstrument, readEpuSession, readAcquisition, readEerXml, readTiff, readMrc };
