// What the export would send to cryoSPARC's Import Movies, from what was read
// ('' when nothing says it). Pure functions.
const path = require('path').posix;
const { extensionOf } = require('./pattern');

// the four values that come only from CREMP's cremp_acquisition.json:
// [Import Movies key, CREMP's field, label, unit, decimals]
const FROM_CREMP = [
  ['accel_kv', 'voltage_kv', 'Voltage', 'kV', 1],
  ['psize_A', 'pixel_size_angstrom', 'Pixel size', 'Å', 4],
  ['total_dose_e_per_A2', 'total_dose_e_per_angstrom2', 'Total dose', 'e⁻/Å²', 2],
  ['cs_mm', 'spherical_aberration_mm', 'Spherical aberration (Cs)', 'mm', 3]
];
const EER_FRACTIONS = 40;
// cryoSPARC's own default is 2; past imports here used 1
const EER_UPSAMPLING = 1;

const rounded = (value, digits) => String(Number(value.toFixed(digits)));

const value = (key, label, text, unit = '') => ({ key, label, value: text, unit });

// one of the four is filled in only where every collection of the sample has it
// and they agree: nothing says which collection a movie is of, so none is taken
// for the others and nothing is worked out another way
//   found    the disc check's `acquisition`
//   sample   the name of the movies' sample folder, or ''
//   -> { texts: { key: value or '' }, problems }
function fromCremp(found, sample) {
  const texts = Object.fromEntries(FROM_CREMP.map(([key]) => [key, '']));
  const none = problem => ({ texts, problems: [problem] });
  if (!found || found.why === 'missing') {
    return none(`No ${found ? found.rel : 'cremp_acquisition.json'} was found.`);
  }
  if (found.why) return none(`${found.rel} was not opened.`);
  if (found.problem) return none(`${found.rel} could not be read: ${found.problem}.`);
  // its records for this sample slot, else those of a copy without slots
  const slotted = sample ? found.records.filter(r => r.slot === sample) : [];
  const records = slotted.length ? slotted : found.records.filter(r => r.slot === null);
  if (!records.length) return none(`${found.rel} has no record for these movies' sample.`);
  const missing = [];
  const problems = [];
  for (const [key, field, label, unit, digits] of FROM_CREMP) {
    const named = label.toLowerCase().replace('(cs)', '(Cs)');
    const all = records.map(r => (r[field] === null ? null : rounded(r[field], digits)));
    const different = [...new Set(all.filter(v => v !== null))];
    if (different.length > 1) {
      problems.push(`${found.rel} has more than one ${named} for these movies' sample: ` +
        `${different.join(', ')} ${unit}.`);
    } else if (all.includes(null)) {
      missing.push(named);
    } else {
      texts[key] = different[0];
    }
  }
  if (missing.length) problems.unshift(`${found.rel} has no value for: ${missing.join(', ')}.`);
  return { texts, problems };
}

//   chosen   { pattern (full path), gain (full path or ''), defects: [full paths],
//              sample (the name of the movies' sample folder, or '') }
//   disc     the disc check's answer
function prefill(chosen, disc) {
  const movie = disc.movie && !disc.movie.problem ? disc.movie : null;
  const xml = (disc.xml && disc.xml.values) || {};
  const gain = disc.gain && !disc.gain.problem && !disc.gain.why ? disc.gain : null;
  const eer = extensionOf(chosen.pattern) === 'eer';
  const values = [];
  // `warnings` are only recorded with an export; `errors` the person is shown
  const warnings = [];
  const errors = [];

  values.push(value('blob_paths', 'Movie files', chosen.pattern));

  values.push(value('gainref_path', 'Gain reference', chosen.gain || ''));
  if (chosen.gain) {
    const name = path.basename(chosen.gain);
    const named = xml.gainName || '';
    if (named && !named.endsWith(name)) warnings.push(`The EPU XML names another gain file: ${named}.`);
    if (gain && movie && (gain.width !== movie.width || gain.height !== movie.height)) {
      errors.push(`The gain reference is ${gain.width} × ${gain.height} pixels and the movies are ` +
        `${movie.width} × ${movie.height}.`);
    }
  }
  if (chosen.defects.length === 1) values.push(value('defect_path', 'Defect file', chosen.defects[0]));

  const cremp = fromCremp(disc.acquisition, chosen.sample || '');
  for (const [key, , label, unit] of FROM_CREMP) values.push(value(key, label, cremp.texts[key], unit));
  errors.push(...cremp.problems);

  const frames = movie ? movie.frames : null;
  if (eer) {
    values.push(value('eer_num_fractions', 'EER fractions', String(EER_FRACTIONS)));
    values.push(value('eer_upsamp_factor', 'EER upsampling', String(EER_UPSAMPLING)));
    if (frames && frames < EER_FRACTIONS) {
      errors.push(`The movie has ${frames} frames, fewer than the ${EER_FRACTIONS} fractions.`);
    }
  }
  if (frames) values.push(value('frames', 'Frames per movie', String(frames)));
  if (movie) values.push(value('frame_size', 'Movie size', `${movie.width} × ${movie.height}`, 'pixels'));
  if (xml.microscope) values.push(value('microscope', 'Microscope', xml.microscope));
  if (xml.phasePlate !== undefined && xml.phasePlate !== null) {
    values.push(value('phase_plate', 'Phase plate', xml.phasePlate ? 'used' : 'not used'));
  }
  return { values, warnings, errors };
}

module.exports = { prefill, EER_FRACTIONS, EER_UPSAMPLING };
