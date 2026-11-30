// What the export would send to cryoSPARC's Import Movies, from what the check
// read, each value with where it came from and how far to trust it:
//   filled    can be taken as it is, and edited
//   confirm   a suggestion a person must confirm
//   ask       nothing read says it: a person must say
//   info      shown only
// Pure functions.
const path = require('path').posix;
const { extensionOf } = require('./pattern');

// spherical aberration in mm by voltage in kV, as past imports here used
const CS_BY_KV = { 100: 1.9, 200: 2.7, 300: 2.7 };
const EER_FRACTIONS = 40;
// cryoSPARC's own default is 2; past imports here used 1
const EER_UPSAMPLING = 1;

const rounded = (value, digits) => String(Number(value.toFixed(digits)));

function value(key, label, text, trust, source, { unit = '', note = '' } = {}) {
  return { key, label, value: text, unit, trust, source, note };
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
  const warnings = [];

  values.push(value('blob_paths', 'Movie files', chosen.pattern, 'filled', 'MFF\'s records, matched on disc'));

  if (!chosen.gain) {
    values.push(value('gainref_path', 'Gain reference', '', 'confirm', 'none chosen',
      { note: 'Leaving it empty tells cryoSPARC the movies are already gain-corrected.' }));
  } else {
    const name = path.basename(chosen.gain);
    const named = xml.gainName || '';
    let note = '';
    let trust = 'confirm';
    if (named && named.endsWith(name)) { trust = 'filled'; note = 'The EPU XML names this file.'; }
    else if (named) note = `The EPU XML names another gain file: ${named}.`;
    values.push(value('gainref_path', 'Gain reference', chosen.gain, trust, 'chosen from MFF\'s records', { note }));
    if (gain && movie && (gain.width !== movie.width || gain.height !== movie.height)) {
      warnings.push(`The gain reference is ${gain.width} × ${gain.height} pixels and the movies are ` +
        `${movie.width} × ${movie.height}.`);
    }
  }
  const mrcGain = ['mrc', 'mrcs'].includes(extensionOf(chosen.gain));
  values.push(value('gain_orientation', 'Gain flips and rotation', 'none', chosen.gain ? 'ask' : 'info',
    'not in any file header', {
      note: !chosen.gain ? '' : `${mrcGain ? 'Past imports with an .mrc gain used several different ones. ' : ''}` +
        'Check with the first motion correction plots.'
    }));
  if (chosen.defects.length === 1) {
    values.push(value('defect_path', 'Defect file', chosen.defects[0], 'filled', 'the one defect file in MFF\'s records'));
  }

  const kv = xml.voltageV ? Number(rounded(xml.voltageV / 1000, 1)) : null;
  values.push(kv ? value('accel_kv', 'Voltage', String(kv), 'filled', `${XML}: AccelerationVoltage`, { unit: 'kV' })
    : value('accel_kv', 'Voltage', '', 'ask', 'not read', { unit: 'kV' }));

  const others = [];
  if (eerHeader.pixelSizeM) others.push(`the EER header says ${rounded(eerHeader.pixelSizeM * 1e10, 4)} Å`);
  if (gain && gain.pixelSizeA) others.push(`the gain file's header says ${rounded(gain.pixelSizeA, 4)} Å`);
  const caveat = 'A calibrated pixel size can differ from what the files say.';
  const compared = others.length ? ` For comparison, ${others.join(' and ')}.` : '';
  const pixel = { unit: 'Å' };
  if (xml.pixelSizeM && xml.readoutWidth && movie) {
    const scaled = xml.pixelSizeM * 1e10 * xml.readoutWidth / movie.width;
    const source = xml.readoutWidth === movie.width ? `${XML}: pixelSize`
      : `${XML}: pixelSize × readout width ${xml.readoutWidth} ÷ movie width ${movie.width}`;
    values.push(value('psize_A', 'Pixel size', rounded(scaled, 4), 'confirm', source, { ...pixel, note: caveat + compared }));
  } else if (eerHeader.pixelSizeM) {
    values.push(value('psize_A', 'Pixel size', rounded(eerHeader.pixelSizeM * 1e10, 4), 'confirm', 'EER header: sensorPixelSize',
      { ...pixel, note: caveat }));
  } else {
    const raw = xml.pixelSizeM ? ` The EPU XML says ${rounded(xml.pixelSizeM * 1e10, 4)} Å, before scaling to the movie's size.` : '';
    values.push(value('psize_A', 'Pixel size', '', 'ask', 'not read', { ...pixel, note: (raw + compared).trim() }));
  }

  const dose = { unit: 'e⁻/Å²' };
  if (xml.doseOnSample) {
    values.push(value('total_dose_e_per_A2', 'Total dose', rounded(xml.doseOnSample / 1e20, 2), 'confirm',
      `${XML}: DoseOnSample`, { ...dose, note: 'Compare it with the dose planned for the session.' }));
  } else {
    values.push(value('total_dose_e_per_A2', 'Total dose', '', 'ask', 'not filled in', {
      ...dose,
      note: xml.dose ? `The EPU XML's "Dose" would give ${rounded(xml.dose / 1e20, 2)}. On one sample that did not ` +
        'match the dose typed, so it is not filled in.' : ''
    }));
  }

  const cs = kv ? CS_BY_KV[Math.round(kv)] : undefined;
  values.push(cs ? value('cs_mm', 'Spherical aberration (Cs)', String(cs), 'filled', `preset for ${kv} kV`, { unit: 'mm' })
    : value('cs_mm', 'Spherical aberration (Cs)', '', 'ask', 'no preset for this voltage', { unit: 'mm' }));

  const frames = movie ? movie.frames : null;
  if (eer) {
    values.push(value('eer_num_fractions', 'EER fractions', String(EER_FRACTIONS), 'filled', 'this facility\'s practice'));
    values.push(value('eer_upsamp_factor', 'EER upsampling', String(EER_UPSAMPLING), 'filled', 'this facility\'s practice',
      { note: 'Always sent: cryoSPARC\'s own default is 2.' }));
    if (frames && frames < EER_FRACTIONS) {
      warnings.push(`The movie has ${frames} frames, fewer than the ${EER_FRACTIONS} fractions.`);
    }
  }
  if (frames) {
    const each = eer && frames >= EER_FRACTIONS ? Math.floor(frames / EER_FRACTIONS) : null;
    const left = each ? frames - each * EER_FRACTIONS : 0;
    values.push(value('frames', 'Frames per movie', String(frames), 'info',
      movie.format === 'EER' ? 'EER header' : `${movie.format} header`, {
        note: each ? `${each} frames in each fraction${left ? `; the last ${left} are not used` : ''}.` : ''
      }));
  }
  if (movie) {
    values.push(value('frame_size', 'Movie size', `${movie.width} × ${movie.height}`, 'info', `${movie.format} header`,
      { unit: 'pixels' }));
  }
  if (xml.microscope) values.push(value('microscope', 'Microscope', xml.microscope, 'info', `${XML}: InstrumentModel`));
  if (xml.phasePlate !== undefined && xml.phasePlate !== null) {
    values.push(value('phase_plate', 'Phase plate', xml.phasePlate ? 'used' : 'not used', 'info', `${XML}: PhasePlateUsed`));
  }
  return { values, warnings };
}

module.exports = { prefill, CS_BY_KV, EER_FRACTIONS, EER_UPSAMPLING };
