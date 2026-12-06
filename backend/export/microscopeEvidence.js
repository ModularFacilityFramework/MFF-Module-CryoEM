// What the files and records of a dataset or an Import Movies job say of the
// microscope they came from, as a list of plain facts for the AI module to weigh.
// Nothing is decided here and nothing is guessed: a value that is not there is
// not listed, and a missing file is a problem, never a default. Only file names
// leave, never a path. Pure functions.

const MAX_MICROSCOPES = 20;
const MAX_LIST = 20;
const text = (value, max = 120) => String(value === undefined || value === null ? '' : value)
  .replace(/\p{Cc}/gu, ' ').trim().slice(0, max);
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const positive = value => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
const round = (value, places) => Number(value.toFixed(places));

// A path, or a string with one in it, is never sent: it names the server.
const PATH_IN_TEXT = /(^|[\s"'(=:])(\/[^\s/"')]+(\/[^\s"')]*)+|[A-Za-z]:\\[^\s"')]+)/g;
const hideServer = value => String(value).replace(PATH_IN_TEXT, (all, before) => `${before}(a path)`);
function scrub(value) {
  if (typeof value === 'string') return hideServer(value);
  if (Array.isArray(value)) return value.map(scrub);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, scrub(v)]));
  return value;
}

// ---- the microscopes the facility knows (the module setting MICROSCOPES) ----
//
// A JSON list: [{ "name": "...", "model": "...", "instrumentModels": ["..."], "instrumentIds": ["..."],
//                 "voltagesKv": [100], "detectors": ["..."], "csMm": 2.7,
//                 "cameras": [{ "name": "as EPU writes it", "model": "...", "readout": "4096x4096" }],
//                 "epuVersions": ["3.14"], "pixelSizesA": [0.6972], "magnifications": [120000] }]
// Only "name" is needed; whatever is left out is not known and is not filled in.
const names = (value, max = 120) => (Array.isArray(value) ? value.map(v => text(v, max)).filter(Boolean).slice(0, MAX_LIST) : []);
function readMicroscopes(raw) {
  const given = String(raw === undefined || raw === null ? '' : raw).trim();
  if (!given) return { microscopes: [], problem: '' };
  let list;
  try {
    list = JSON.parse(given);
  } catch (err) {
    return { microscopes: [], problem: 'The list of microscopes in the module settings is not valid JSON.' };
  }
  if (!Array.isArray(list) || list.length > MAX_MICROSCOPES || list.some(m => !isRecord(m) || !text(m.name))) {
    return { microscopes: [], problem: `The list of microscopes in the module settings must be a list of at most ${MAX_MICROSCOPES} entries, each with a name.` };
  }
  return {
    microscopes: list.map(m => ({
      name: text(m.name, 120),
      model: text(m.model, 120),
      instrumentModels: names(m.instrumentModels),
      instrumentIds: names(m.instrumentIds),
      voltagesKv: Array.isArray(m.voltagesKv) ? m.voltagesKv.map(positive).filter(v => v !== null).slice(0, MAX_LIST) : [],
      detectors: names(m.detectors),
      // what the facility has recorded of its cameras, EPU versions, pixel sizes and magnifications
      cameras: Array.isArray(m.cameras) ? m.cameras.filter(c => isRecord(c) && text(c.name)).slice(0, MAX_LIST)
        .map(c => ({ name: text(c.name, 120), model: text(c.model, 120), readout: text(c.readout, 40) })) : [],
      epuVersions: names(m.epuVersions, 40),
      pixelSizesA: Array.isArray(m.pixelSizesA) ? m.pixelSizesA.map(positive).filter(v => v !== null).slice(0, MAX_LIST) : [],
      magnifications: Array.isArray(m.magnifications) ? m.magnifications.map(positive).filter(v => v !== null).slice(0, MAX_LIST) : [],
      csMm: typeof m.csMm === 'number' && Number.isFinite(m.csMm) && m.csMm >= 0 ? m.csMm : null
    })),
    problem: ''
  };
}

// ---- evidence ----

const fact = (source, file, field, value, unit = '', note = '') => ({
  source, file, field, value, unit, ...(note ? { note } : {})
});

// one EPU image XML (readers.js readEpuInstrument)
function ofImageXml(file, values) {
  const out = [];
  const add = (field, value, unit, note) => {
    if (value !== '' && value !== null && value !== undefined) out.push(fact('epu_movie_xml', file, field, value, unit, note));
  };
  add('InstrumentModel', values.model);
  add('InstrumentID', values.instrumentId);
  // EPU writes volts
  add('AccelerationVoltage', values.voltageV === null ? null : round(values.voltageV / 1000, 3), 'kV', 'EPU writes it in volts');
  add('Detector/CameraName', values.camera);
  for (const name of values.detectors || []) add('Detectors', name);
  add('pixelSize', values.pixelSizeM === null ? null : round(values.pixelSizeM * 1e10, 4), 'Å', 'EPU writes it in metres');
  // the camera, detector and energy filter values, under the names given there
  for (const r of values.rows || []) add(r.field, r.value, r.unit, r.note);
  return out;
}

// EPU's session file (readers.js readEpuSession)
function ofSession(file, fields) {
  return fields.map(f => fact('epu_session_xml', file, f.name, f.value, f.name === 'AccelerationVoltage' ? 'V' : ''));
}

// the gain references kept with the movies: one row each, the value being the extension
//   headers  [{ file, width, height, bits }] of those whose header could be read
function ofGains(gains, headers = []) {
  const out = gains.slice(0, 20).map(g => fact('gain_file', g.name, 'gain', (/\.[A-Za-z0-9]{1,8}$/.exec(g.name) || [''])[0].toLowerCase()));
  for (const h of headers) {
    out.push(fact('gain_file', h.file, 'gain_width', h.width, 'pixels'), fact('gain_file', h.file, 'gain_height', h.height, 'pixels'));
    if (h.bits) out.push(fact('gain_file', h.file, 'gain_bits_per_sample', h.bits, 'bits'));
  }
  return out;
}

// the lines of a collection-parameters document that say how the data was taken
function ofDocument(file, lines) {
  return lines.map(line => fact('document', file, 'line', line));
}

// the header of the first movie (discCheck.js microscopeFiles)
function ofMovie(movie) {
  const out = [fact('movie_header', movie.file, 'format', movie.format)];
  out.push(fact('movie_header', movie.file, 'image_width', movie.width, 'pixels'));
  out.push(fact('movie_header', movie.file, 'image_height', movie.height, 'pixels'));
  if (movie.frames) out.push(fact('movie_header', movie.file, 'frames', movie.frames));
  if (movie.camera) out.push(fact('movie_header', movie.file, 'cameraName', movie.camera));
  if (movie.eerFrames) out.push(fact('movie_header', movie.file, 'numberOfFrames', movie.eerFrames, '', 'as the EER file\'s own metadata says; frames is the number of image directories'));
  const tags = movie.tags || {};
  if (tags.bitsPerSample) out.push(fact('movie_header', movie.file, 'bits_per_sample', tags.bitsPerSample, 'bits'));
  if (tags.compression) {
    out.push(fact('movie_header', movie.file, 'compression', tags.compression, '', { 1: 'none', 5: 'LZW', 65002: 'EER' }[tags.compression] || 'TIFF compression code'));
  }
  if (movie.pixelSizeA) out.push(fact('movie_header', movie.file, 'pixelSize', round(movie.pixelSizeA, 4), 'Å'));
  if (movie.eerPixelSizeM) {
    out.push(fact('movie_header', movie.file, 'sensorPixelSize.width', round(movie.eerPixelSizeM * 1e10, 4), 'Å', 'the EER file writes it in metres'));
  }
  return out;
}

// the values an Import Movies job was given
function ofImport(jobUid, params) {
  const p = isRecord(params) ? params : {};
  const out = [];
  for (const [field, unit] of [['accel_kv', 'kV'], ['psize_A', 'Å'], ['cs_mm', 'mm']]) {
    // 0 is a real Cs
    const value = typeof p[field] === 'number' && Number.isFinite(p[field]) && (p[field] > 0 || field === 'cs_mm') ? p[field] : null;
    if (value !== null) out.push(fact('cryosparc_import', jobUid, field, value, unit));
  }
  return out;
}

// what the Raw data tab records of a dataset: the place a person typed, or the one
// guessed from the folder's name
function ofRecord(shown) {
  const place = text(shown.place, 200);
  if (!place) return [];
  const typed = shown.edited === true && shown.guess && shown.guess.place !== place;
  return [fact('dataset_record', '', 'place', place, '',
    typed ? 'typed by a person' : 'guessed from the dataset folder\'s name, not typed by a person')];
}

// why a file could not be used, in words that name no path
const WHY = {
  missing: 'is not there',
  excluded_folder: 'is in a folder of excluded movies',
  outside: 'leads outside the dataset',
  not_a_file: 'is not a file',
  unreadable: 'could not be opened',
  too_large: 'is too large',
  not_readable: 'is not a file of the kind expected'
};
const reason = code => WHY[code] || 'could not be read';

module.exports = {
  readMicroscopes, ofImageXml, ofSession, ofGains, ofDocument, ofMovie, ofImport, ofRecord, scrub, reason, hideServer, text
};
