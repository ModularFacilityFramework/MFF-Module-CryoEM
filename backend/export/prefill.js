// What the export would send to cryoSPARC's Import Movies, from what the check
// read, each value with where it came from ('' when nothing says it). Pure
// functions.
const path = require('path').posix;
const { extensionOf } = require('./pattern');

// spherical aberration in mm by voltage in kV, as past imports here used
const CS_BY_KV = { 100: 1.9, 200: 2.7, 300: 2.7 };
const EER_FRACTIONS = 40;
// cryoSPARC's own default is 2; past imports here used 1
const EER_UPSAMPLING = 1;

const rounded = (value, digits) => String(Number(value.toFixed(digits)));

function value(key, label, text, source, unit = '') {
  return { key, label, value: text, unit, source };
}

//   chosen   { pattern (full path), gain (full path or ''), defects: [full paths] }
//   disc     the disc check's answer
function prefill(chosen, disc) {
  const movie = disc.movie && !disc.movie.problem ? disc.movie : null;
  const xml = (disc.xml && disc.xml.values) || {};
  const gain = disc.gain && !disc.gain.problem && !disc.gain.why ? disc.gain : null;
  const eer = extensionOf(chosen.pattern) === 'eer';
  const eerHeader = (movie && movie.eer) || {};
  const XML = 'EPU XML';
  const values = [];
  // `warnings` are only recorded with an export; `errors` the person is shown
  const warnings = [];
  const errors = [];

  values.push(value('blob_paths', 'Movie files', chosen.pattern, 'MFF\'s records, matched on disc'));

  if (!chosen.gain) {
    values.push(value('gainref_path', 'Gain reference', '', 'none chosen'));
  } else {
    const name = path.basename(chosen.gain);
    const named = xml.gainName || '';
    values.push(value('gainref_path', 'Gain reference', chosen.gain, 'the file chosen above'));
    if (named && !named.endsWith(name)) warnings.push(`The EPU XML names another gain file: ${named}.`);
    if (gain && movie && (gain.width !== movie.width || gain.height !== movie.height)) {
      errors.push(`The gain reference is ${gain.width} × ${gain.height} pixels and the movies are ` +
        `${movie.width} × ${movie.height}.`);
    }
  }
  if (chosen.defects.length === 1) {
    values.push(value('defect_path', 'Defect file', chosen.defects[0], 'the one defect file in MFF\'s records'));
  }

  const kv = xml.voltageV ? Number(rounded(xml.voltageV / 1000, 1)) : null;
  values.push(value('accel_kv', 'Voltage', kv ? String(kv) : '', kv ? `${XML}: AccelerationVoltage` : '', 'kV'));

  if (xml.pixelSizeM && xml.readoutWidth && movie) {
    const scaled = xml.pixelSizeM * 1e10 * xml.readoutWidth / movie.width;
    const source = xml.readoutWidth === movie.width ? `${XML}: pixelSize`
      : `${XML}: pixelSize × readout width ${xml.readoutWidth} ÷ movie width ${movie.width}`;
    values.push(value('psize_A', 'Pixel size', rounded(scaled, 4), source, 'Å'));
  } else if (eerHeader.pixelSizeM) {
    values.push(value('psize_A', 'Pixel size', rounded(eerHeader.pixelSizeM * 1e10, 4), 'EER header: sensorPixelSize', 'Å'));
  } else {
    values.push(value('psize_A', 'Pixel size', '', '', 'Å'));
  }

  values.push(value('total_dose_e_per_A2', 'Total dose', xml.doseOnSample ? rounded(xml.doseOnSample / 1e20, 2) : '',
    xml.doseOnSample ? `${XML}: DoseOnSample` : '', 'e⁻/Å²'));

  const cs = kv ? CS_BY_KV[Math.round(kv)] : undefined;
  values.push(value('cs_mm', 'Spherical aberration (Cs)', cs ? String(cs) : '', cs ? `preset for ${kv} kV` : '', 'mm'));

  const frames = movie ? movie.frames : null;
  if (eer) {
    values.push(value('eer_num_fractions', 'EER fractions', String(EER_FRACTIONS), 'this facility\'s practice'));
    values.push(value('eer_upsamp_factor', 'EER upsampling', String(EER_UPSAMPLING), 'this facility\'s practice'));
    if (frames && frames < EER_FRACTIONS) {
      errors.push(`The movie has ${frames} frames, fewer than the ${EER_FRACTIONS} fractions.`);
    }
  }
  if (frames) {
    values.push(value('frames', 'Frames per movie', String(frames), movie.format === 'EER' ? 'EER header'
      : `${movie.format} header`));
  }
  if (movie) {
    values.push(value('frame_size', 'Movie size', `${movie.width} × ${movie.height}`, `${movie.format} header`, 'pixels'));
  }
  if (xml.microscope) values.push(value('microscope', 'Microscope', xml.microscope, `${XML}: InstrumentModel`));
  if (xml.phasePlate !== undefined && xml.phasePlate !== null) {
    values.push(value('phase_plate', 'Phase plate', xml.phasePlate ? 'used' : 'not used', `${XML}: PhasePlateUsed`));
  }
  return { values, warnings, errors };
}

module.exports = { prefill, CS_BY_KV, EER_FRACTIONS, EER_UPSAMPLING };
