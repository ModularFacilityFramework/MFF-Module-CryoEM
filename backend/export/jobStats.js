// The numbers cryoSPARC records of a job, for the AI module to read: exposure
// statistics (Patch Motion, Patch CTF, Curate Exposures), refinement diagnostics,
// 2D classification, and a job's parameters and log. Read only; pure. Whatever
// the record does not hold is null, never worked out from something else.
// Histograms are what cryoSPARC keeps of per-exposure values, so a quantile here
// is estimated from its bins (named so in `from`): the exposures themselves are
// in the job's output files, which MFF does not read.
const { hideServer } = require('./scrub');
const { compareDates } = require('../utils/sortDates');

const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const round = (value, places = 4) => (value === null ? null : Number(value.toFixed(places)));
const MAX_EVENTS = 120;
const MAX_EVENT_TEXT = 500;
const MAX_ERROR = 4000;
const MAX_PARAM_TEXT = 300;

// an object, or a JSON text of one (cryoSPARC stores some stats as text)
function asObject(value) {
  if (isRecord(value)) return value;
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    return isRecord(parsed) || Array.isArray(parsed) ? parsed : null;
  } catch (err) {
    return null;
  }
}

// ---- histograms ----

// the value below which `share` (0..1) of the counted items lie, from bins and their edges
function quantile(counts, edges, share) {
  const total = counts.reduce((sum, c) => sum + c, 0);
  if (!(total > 0)) return null;
  const goal = total * share;
  let seen = 0;
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i] > 0 && seen + counts[i] >= goal) {
      return edges[i] + ((goal - seen) / counts[i]) * (edges[i + 1] - edges[i]);
    }
    seen += counts[i];
  }
  return edges[edges.length - 1];
}

// { min, p25, median, p75, p90, max, mean? } of `<name>_hist` and `<name>_hist_bin_edges`, or null
function histogram(stats, name) {
  const counts = stats[`${name}_hist`];
  const edges = stats[`${name}_hist_bin_edges`];
  if (!Array.isArray(counts) || !Array.isArray(edges) || edges.length !== counts.length + 1
    || counts.length > 10000 || !counts.every(c => finite(c) !== null && c >= 0) || !edges.every(e => finite(e) !== null)) return null;
  if (!counts.some(c => c > 0)) return null;
  const first = counts.findIndex(c => c > 0);
  const last = counts.length - 1 - [...counts].reverse().findIndex(c => c > 0);
  return {
    min: round(edges[first]), p25: round(quantile(counts, edges, 0.25)), median: round(quantile(counts, edges, 0.5)),
    p75: round(quantile(counts, edges, 0.75)), p90: round(quantile(counts, edges, 0.9)), max: round(edges[last + 1])
  };
}

const shapeOf = (value, size) => (Array.isArray(value) && value.length === size && value.every(n => Number.isInteger(n) && n > 0) ? value : null);
// "a value is only in an output dataset MFF does not read": said, never worked out
const missing = (problems, ok, what) => { if (ok === null || ok === undefined) problems.push(`${what} is not in the job's record.`); };
const paramOf = (record, name) => {
  const params = isRecord(record) && isRecord(record.spec) && isRecord(record.spec.params) ? record.spec.params : {};
  return params[name];
};
// the jobs a job's input of that name takes its items from, each once, in order
function sourcesOf(record, slot) {
  const input = isRecord(record) && isRecord(record.spec) && isRecord(record.spec.inputs) && isRecord(record.spec.inputs[slot]) ? record.spec.inputs[slot] : null;
  const list = input && Array.isArray(input.connections) ? input.connections : [];
  return [...new Set(list.filter(isRecord).map(c => c.job_uid).filter(u => typeof u === 'string' && /^J\d{1,9}$/.test(u)))];
}

const pick = (summary, keys) => Object.fromEntries(keys.map(k => [k, summary[k]]).filter(([, v]) => v !== undefined && v !== null));
const only = (h, keys) => (h ? pick(h, keys) : null);
const scaled = (h, factor) => (h ? Object.fromEntries(Object.entries(h).map(([k, v]) => [k, v === null ? null : round(v * factor, 4)])) : null);

// ---- a record's outputs ----

function outputsOf(record) {
  return (isRecord(record) && isRecord(record.spec) && isRecord(record.spec.outputs)) ? record.spec.outputs : {};
}
const itemsOf = (outputs, name) => (isRecord(outputs[name]) && Number.isInteger(outputs[name].num_items) ? outputs[name].num_items : null);
const statsOfOutput = output => (isRecord(output) && isRecord(output.latest_summary_stats) ? output.latest_summary_stats : null);
const summaryOf = output => (isRecord(output) && isRecord(output.summary) ? output.summary : {});

// the first output whose stats have that key
function statsWith(outputs, key) {
  for (const output of Object.values(outputs)) {
    const stats = statsOfOutput(output);
    if (stats && stats[key] !== undefined) return stats;
  }
  return null;
}

function motionStats(record, outputs) {
  const stats = statsWith(outputs, 'motion_total_pix_hist');
  const summary = summaryOf(outputs.micrographs);
  const format = typeof summary['movie_blob/format'] === 'string' ? summary['movie_blob/format'].slice(0, 20) : null;
  const pixelA = finite(summary['movie_blob/psize_A']);
  const shape = Array.isArray(summary['movie_blob/shape']) ? summary['movie_blob/shape'].filter(n => Number.isInteger(n)).slice(0, 4) : null;
  const mean = stats ? finite(stats.motion_total_pix_mean) : null;
  const total = stats ? histogram(stats, 'motion_total_pix') : null;
  // cryoSPARC's own numbers are not to be trusted for EER movies, or when they are absurd
  let reliable = !!total;
  let why = total ? '' : 'The job records no histogram of total motion.';
  if (total && (format === 'EER' || (mean !== null && (mean > 1e4 || mean < 0)) || (total.max !== null && total.max > 1e5))) {
    reliable = false;
    why = format === 'EER' ? 'cryoSPARC\'s motion statistics of EER movies are not reliable.' : 'The recorded values are not plausible.';
  }
  const problems = [];
  const outputPixelA = round(finite(summary['micrograph_blob/psize_A']));
  const outputShape = shapeOf(summary['micrograph_blob/shape'], 2);
  const fcrop = finite(paramOf(record, 'output_fcrop_factor'));
  missing(problems, outputPixelA, 'The pixel size of the output micrographs');
  missing(problems, outputShape, 'The size of the output micrographs');
  missing(problems, fcrop, 'The Fourier crop factor (output_fcrop_factor)');
  return {
    kind: 'motion',
    problems,
    // of the output micrographs, after any Fourier crop; pixelSizeA below is the movies'
    outputPixelA,
    outputShape,
    fcropFactor: fcrop,
    exposures: itemsOf(outputs, 'micrographs'),
    incomplete: itemsOf(outputs, 'micrographs_incomplete'),
    movieFormat: format,
    movieShape: shape,
    pixelSizeA: pixelA,
    totalMotion: total && {
      from: 'histogram', reliable, ...(why ? { why } : {}),
      px: { ...only(total, ['median', 'p90', 'max']), mean: round(mean) },
      ...(pixelA ? { A: scaled(only(total, ['median', 'p90', 'max']), pixelA) } : {})
    },
    // the job's record holds no dose per exposure
    dosePerExposure: null
  };
}

function ctfStats(outputs) {
  const stats = statsWith(outputs, 'ctf_fit_to_A_hist');
  if (!stats) return { kind: 'ctf', exposures: itemsOf(outputs, 'exposures'), incomplete: itemsOf(outputs, 'exposures_incomplete'), from: null };
  const defocus = histogram(stats, 'df_avg_A');
  const astigmatism = histogram(stats, 'df_ast_A');
  const ice = histogram(stats, 'ice_thickness_rel');
  const summary = summaryOf(outputs.exposures);
  return {
    kind: 'ctf',
    exposures: itemsOf(outputs, 'exposures'),
    incomplete: itemsOf(outputs, 'exposures_incomplete'),
    from: 'histogram',
    ctfFitToA: only(histogram(stats, 'ctf_fit_to_A'), ['min', 'p25', 'median', 'p75', 'max']),
    defocusA: only(defocus, ['min', 'median', 'max']),
    defocusUm: scaled(only(defocus, ['min', 'median', 'max']), 1e-4),
    astigmatismA: only(astigmatism, ['median']),
    iceThicknessRel: only(ice, ['median', 'p90']),
    accelKv: finite(summary['ctf/accel_kv']),
    csMm: finite(summary['ctf/cs_mm']),
    ampContrast: finite(summary['ctf/amp_contrast'])
  };
}

function curationStats(outputs) {
  const stats = statsOfOutput(outputs.exposures_accepted) || {};
  const thresholds = asObject(stats.threshold_stats);
  const fields = asObject(stats.field_stats_all_exposures);
  return {
    kind: 'curation',
    accepted: itemsOf(outputs, 'exposures_accepted'),
    rejected: itemsOf(outputs, 'exposures_rejected'),
    manuallyRejected: itemsOf(outputs, 'exposures_manual_rejected'),
    // what was cut on: [the threshold, how many it removed]
    thresholds: isRecord(thresholds) ? Object.fromEntries(Object.entries(thresholds).slice(0, 30)
      .filter(([, v]) => Array.isArray(v) && finite(v[0]) !== null).map(([name, v]) => [name.slice(0, 60), { value: v[0], count: finite(v[1]) }])) : null,
    fields: Array.isArray(fields) ? fields.slice(0, 40).filter(isRecord).map(f => ({
      name: typeof f.name === 'string' ? f.name.slice(0, 60) : '', title: typeof f.title === 'string' ? f.title.slice(0, 80) : '',
      ...Object.fromEntries(['min', 'max', 'mean', 'median'].filter(k => finite(f[k]) !== null).map(k => [k, f[k]]))
    })) : null
  };
}

// the curves of one FSC record, by what each is
const CURVES = [
  ['noMask', ['nomask']], ['sphericalMask', ['sphericalmask']], ['looseMask', ['loosemask']], ['resolutionMask', ['resmask']],
  ['tightMask', ['autotight', 'tightmask']], ['corrected', ['autotight_noisesub', 'noisesub']]
];

function refinementStats(record, outputs, type) {
  const stats = statsWith(outputs, 'fsc_info_best') || statsWith(outputs, 'fsc_info') || statsWith(outputs, 'fsc_info_autotight');
  const volume = summaryOf(outputs.volume);
  const aboutMap = /refine|abinit/.test(type) && !/^ctf_refine/.test(type);
  if (!stats && !aboutMap) return null;
  const s0 = stats || {};
  const info = asObject(s0.fsc_info_best) || asObject(s0.fsc_info) || asObject(s0.fsc_info_autotight) || {};
  const curves = {};
  for (const [name, keys] of CURVES) {
    const key = keys.find(k => finite(info[`radwn_${k}_A`]) !== null || finite(info[`radwn_${k}_05_A`]) !== null);
    if (key) curves[name] = { at0143A: round(finite(info[`radwn_${key}_A`])), at05A: round(finite(info[`radwn_${key}_05_A`])) };
  }
  const params = isRecord(record.spec.params) ? record.spec.params : {};
  const symmetry = ['refine_symmetry', 'abinit_symmetry', 'symmetry'].map(k => params[k]).find(v => typeof v === 'string' && v);
  const masks = Object.keys(outputs).filter(n => /^mask/.test(n)).slice(0, 10);
  const particles = summaryOf(outputs.particles);
  // the map's own box and pixel size, as the volume output records them; else those of the FSC record
  const mapKey = ['map', 'map_sharp'].find(k => volume[`${k}/psize_A`] !== undefined);
  const mapShape = mapKey && Array.isArray(volume[`${mapKey}/shape`]) && volume[`${mapKey}/shape`].every(n => Number.isInteger(n)) ? volume[`${mapKey}/shape`].slice(0, 3) : null;
  const sources = sourcesOf(record, 'particles');
  const problems = [];
  const boxPixels = mapShape ? mapShape[0] : finite(info.N);
  const pixelSizeA = round(mapKey ? finite(volume[`${mapKey}/psize_A`]) : finite(info.psize));
  const particlePixelA = round(finite(particles['blob/psize_A']));
  missing(problems, boxPixels, 'The box size of the map');
  missing(problems, pixelSizeA, 'The pixel size of the map');
  missing(problems, particlePixelA, 'The pixel size of the particles');
  if (!sources.length) problems.push('The job that the particles came from is not in the job\'s record.');
  return {
    kind: 'refinement',
    problems,
    // the resolution cryoSPARC reports: the GSFSC at 0.143
    gsfscA: round(finite(info.radwn_final_A)),
    curves,
    // the map's
    boxPixels,
    pixelSizeA,
    mapShape,
    particlePixelA,
    // the job(s) whose particles it used, the first one named first
    inputParticlesJob: sources[0] || null,
    inputParticlesJobs: sources,
    cfar: round(finite(s0.cfar)),
    // not kept in the record of the versions seen
    scf: round(finite(s0.scf)),
    guinierB: round(finite(s0.guinier_bfactor), 2),
    extent: round(finite(s0.extent), 2),
    processedFraction: round(finite(s0.processed_fraction)),
    particlesUsed: itemsOf(outputs, 'particles'),
    particlesRejected: itemsOf(outputs, 'particles_rejected'),
    symmetry: symmetry ? symmetry.slice(0, 20) : null,
    maskOutputs: masks,
    // cryoSPARC shows it as pictures in the job's log only
    viewingDirection: null
  };
}

function extractStats(record, outputs) {
  const summary = summaryOf(outputs.particles);
  const problems = [];
  const crop = finite(paramOf(record, 'bin_size_pix'));
  const found = {
    boxPixels: finite(paramOf(record, 'box_size_pix')),
    micrographPixelA: round(finite(summary['location/micrograph_psize_A'])),
    particlePixelA: round(finite(summary['blob/psize_A'])),
    particleShape: shapeOf(summary['blob/shape'], 2),
    particles: itemsOf(outputs, 'particles')
  };
  missing(problems, found.boxPixels, 'The extraction box size (box_size_pix)');
  missing(problems, found.micrographPixelA, 'The pixel size of the input micrographs');
  missing(problems, found.particlePixelA, 'The pixel size of the particles');
  missing(problems, found.particleShape, 'The size of the particle images');
  return {
    kind: 'extract',
    problems,
    ...found,
    // null: no Fourier crop was asked for
    cropPixels: crop,
    micrographShape: shapeOf(summary['location/micrograph_shape'], 2)
  };
}

function class2dStats(outputs) {
  const summary = summaryOf(outputs.class_averages);
  const stats = statsOfOutput(outputs.particles) || {};
  const shape = Array.isArray(summary['blob/shape']) ? summary['blob/shape'] : [];
  return {
    kind: 'class2d',
    classes: itemsOf(outputs, 'class_averages'),
    particles: itemsOf(outputs, 'particles'),
    particlesRejected: itemsOf(outputs, 'particles_rejected'),
    meanClassEss: round(finite(stats.mean_class_ESS)),
    boxPixels: finite(shape[0]),
    pixelSizeA: round(finite(summary['blob/psize_A'])),
    // per class (particles, resolution, ESS) only in the output files, which MFF does not read
    perClass: null
  };
}

const MOTION = ['patch_motion_correction_multi', 'rigid_motion_correction_multi', 'motion_correction_multi'];
const CTF = ['patch_ctf_estimation_multi', 'ctf_estimation_multi', 'ctf_estimation'];

// what the job's record says, by the kind of job; null for a kind with nothing to say
function statsOf(record) {
  const type = String((isRecord(record) && isRecord(record.spec) && record.spec.type) || '');
  const outputs = outputsOf(record);
  if (MOTION.includes(type)) return motionStats(record, outputs);
  if (/^extract_micrographs/.test(type)) return extractStats(record, outputs);
  if (CTF.includes(type)) return ctfStats(outputs);
  if (type === 'curate_exposures_v2') return curationStats(outputs);
  if (type === 'class_2D_new') return class2dStats(outputs);
  return refinementStats(record, outputs, type);
}

// ---- parameters ----

// cryoSPARC stores a true as 1 in some places
const normal = value => {
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (value === undefined || value === '' || value === null) return null;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const text = value.trim();
    return /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(text) ? Number(text) : text;
  }
  return JSON.stringify(value);
};
const differs = (value, standard) => normal(value) !== normal(standard);

const shown = value => {
  if (typeof value === 'string') return hideServer(value).slice(0, MAX_PARAM_TEXT);
  if (Array.isArray(value)) return value.slice(0, 50).map(shown);
  if (isRecord(value)) return JSON.stringify(value).slice(0, MAX_PARAM_TEXT);
  return value === undefined ? null : value;
};

//   params    the job's own parameters, name -> value
//   register  { name: { title, default, section } } of the job's type, or null
function paramsOf(params, register) {
  const list = isRecord(params) ? Object.entries(params).slice(0, 400) : [];
  return list.map(([name, value]) => {
    const known = register && isRecord(register[name]) ? register[name] : null;
    const standard = known && Object.prototype.hasOwnProperty.call(known, 'default') ? known.default : undefined;
    return {
      name: name.slice(0, 80),
      title: known && known.title ? String(known.title).slice(0, 120) : name,
      ...(known && known.section ? { section: String(known.section).slice(0, 80) } : {}),
      value: shown(value),
      default: standard === undefined ? null : shown(standard),
      // null: the type's defaults are not known
      changed: standard === undefined ? null : differs(value, standard)
    };
  });
}

// { name: { title, default, section } } of one job type, out of cryoSPARC's register of types
function registerOf(register, type) {
  const specs = isRecord(register) && Array.isArray(register.specs) ? register.specs : [];
  const spec = specs.find(s => isRecord(s) && s.type === type);
  if (!spec || !isRecord(spec.params)) return null;
  const out = {};
  for (const [name, p] of Object.entries(spec.params).slice(0, 600)) {
    if (!isRecord(p)) continue;
    out[name] = {
      title: typeof p.title === 'string' ? p.title : name,
      ...(Object.prototype.hasOwnProperty.call(p, 'default') ? { default: p.default } : {}),
      ...(isRecord(p.section) && typeof p.section.title === 'string' ? { section: p.section.title } : {})
    };
  }
  return out;
}

// ---- the log ----

// the last lines of text of a job's log, oldest first
function eventsOf(events) {
  const rows = (Array.isArray(events) ? events : []).filter(e => isRecord(e) && ['text', 'warning', 'error'].includes(e.type)
    && typeof e.text === 'string' && e.text.trim());
  rows.sort((a, b) => compareDates(a.created_at, b.created_at));
  return rows.slice(-MAX_EVENTS).map(e => ({
    at: typeof e.created_at === 'string' ? e.created_at.slice(0, 40) : null,
    type: e.type,
    text: hideServer(e.text.replace(/\p{Cc}/gu, ' ').trimEnd()).slice(0, MAX_EVENT_TEXT)
  }));
}

// the messages of a job's errors, scrubbed
function errorOf(record) {
  const list = isRecord(record) && Array.isArray(record.errors_run) ? record.errors_run : [];
  const text = list.filter(e => isRecord(e) && typeof e.message === 'string' && e.message.trim()).map(e => e.message.trim()).slice(-3).join('\n---\n');
  return text ? hideServer(text.replace(/[^\S\n]+/g, ' ')).slice(-MAX_ERROR) : null;
}

module.exports = { statsOf, paramsOf, registerOf, eventsOf, errorOf, histogram, quantile, differs, asObject };
