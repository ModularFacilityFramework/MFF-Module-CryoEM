// The data collection values of a dataset: which there are, what a dataset's own
// files say of them, and what is shown of each (typed by a person, read from the
// files, or missing). Pure functions. The keys are also what the methods text
// is written from.
const { fromEvidence } = require('../forms/reportPrefill');

const KINDS = ['spa', 'tomo', 'screening'];
const KIND_WORDS = { spa: 'single particle', tomo: 'tomography', screening: 'screening' };
const field = (key, label, unit = '', tomo = false) => ({ key, label, unit, tomo });
const FIELDS = [
  field('voltage_kv', 'Voltage', 'kV'),
  field('magnification', 'Nominal magnification', 'x'),
  field('pixel_size_a', 'Calibrated pixel size', 'Å'),
  field('cs_mm', 'Spherical aberration', 'mm'),
  field('detector', 'Detector'),
  field('detector_mode', 'Detector mode'),
  field('energy_filter_slit_ev', 'Energy filter slit width', 'eV'),
  field('total_dose_e_a2', 'Total dose', 'e⁻/Å²'),
  field('dose_rate', 'Dose rate', 'e⁻/pixel/s'),
  field('exposure_s', 'Exposure time', 's'),
  field('frames', 'Frames per movie'),
  field('eer_fractions', 'EER fractions'),
  field('defocus_min_um', 'Defocus, nearest to focus', 'µm'),
  field('defocus_max_um', 'Defocus, furthest from focus', 'µm'),
  field('defocus_step_um', 'Defocus step', 'µm'),
  field('movies', 'Number of movies'),
  field('acquisition_software', 'Acquisition software'),
  field('tilt_min', 'Lowest tilt', '°', true),
  field('tilt_max', 'Highest tilt', '°', true),
  field('tilt_step', 'Tilt step', '°', true),
  field('tilt_scheme', 'Tilt scheme', '', true),
  field('dose_per_tilt', 'Dose per tilt', 'e⁻/Å²', true),
  field('tilt_series', 'Number of tilt series', '', true)
];
const fieldsFor = kind => FIELDS.filter(f => !f.tomo || kind === 'tomo');

// the key of the session report's data table that holds the same thing
const FROM_REPORT = {
  voltage: 'voltage_kv', magnification: 'magnification', pixel_size: 'pixel_size_a', cs: 'cs_mm', detector: 'detector',
  slit: 'energy_filter_slit_ev', exposure: 'exposure_s', frames: 'frames', micrographs: 'movies'
};

// -> { key: { value, source } }: only what the files state plainly
function valuesFromEvidence(evidence, { movies = 0, microscopes = [], isEpu = false, kind = 'spa' } = {}) {
  const read = fromEvidence(evidence, { movies }, microscopes);
  const values = {};
  for (const [from, key] of Object.entries(FROM_REPORT)) {
    if (read.values[from] === undefined) continue;
    // the unit is the field's own
    values[key] = { value: read.values[from].replace(/\s*(mm|eV)$/, ''), source: read.sources[from] };
  }
  if (isEpu && kind !== 'tomo') values.acquisition_software = { value: 'EPU', source: 'the EPU session folder' };
  return values;
}

// every value of a dataset of this kind, with where it is from
function shownValues(kind, typed, read) {
  const made = {};
  for (const f of fieldsFor(kind)) {
    const entered = typed && typed[f.key];
    const found = read && read[f.key];
    if (entered) made[f.key] = { value: entered, source: 'typed', status: 'entered', read: found ? found.value : '' };
    else if (found) made[f.key] = { value: found.value, source: found.source, status: 'recorded', read: found.value };
    else made[f.key] = { value: '', source: '', status: 'missing', read: '' };
  }
  return made;
}

// the same values under the keys of the session report's data table
function reportValues(values) {
  const of = key => (values[key] && values[key].value) || '';
  const made = {};
  for (const [to, key] of Object.entries(FROM_REPORT)) if (of(key)) made[to] = of(key);
  if (made.cs) made.cs = `${made.cs} mm`;
  if (made.slit) made.slit = `${made.slit} eV`;
  if (of('total_dose_e_a2')) made.fluence = of('total_dose_e_a2');
  const [min, max, step] = ['defocus_min_um', 'defocus_max_um', 'defocus_step_um'].map(of);
  if (min && max) made.defocus = `${min} to ${max}${step ? ` every ${step}` : ''}`;
  return made;
}

// control characters are never kept
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u001F\u007F]+/g;
const clean = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(UNPRINTABLE, ' ').trim().slice(0, max);

// the request body -> { dataset, typed } or { error }; `isDay` checks a typed day
function datasetFrom(body, isDay) {
  const given = body || {};
  const dataset = {
    line_id: given.line_id === null || given.line_id === undefined || given.line_id === '' ? null : Number(given.line_id),
    kind: String(given.kind || 'spa'),
    label: clean(given.label, 200)
  };
  if (dataset.line_id !== null && !(Number.isInteger(dataset.line_id) && dataset.line_id > 0)) return { error: 'Choose the sample.' };
  if (!KINDS.includes(dataset.kind)) return { error: 'Choose single particle, tomography or screening.' };
  for (const key of ['downloaded_on', 'copied_on', 'exported_on']) {
    dataset[key] = String(given[key] || '');
    if (!isDay(dataset[key])) return { error: 'Give each date as a day.' };
  }
  const typed = {};
  for (const f of FIELDS) {
    const value = clean((given.values || {})[f.key], 100);
    if (value) typed[f.key] = value;
  }
  return { dataset, typed };
}

module.exports = { KINDS, KIND_WORDS, FIELDS, fieldsFor, valuesFromEvidence, shownValues, reportValues, datasetFrom };
