// The numbers of one cryoSPARC job, from its record (and, for local resolution,
// its events). Read only. Whatever is not there is null, never worked out from
// something else. Pure: nothing here talks to cryoSPARC.

const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const round = (value, places = 3) => (value === null ? null : Number(value.toFixed(places)));
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);

// the resolution where the curve first falls below `level`, or null
function resolutionAt(curve, shells, size, level) {
  for (let i = 1; i < curve.length; i += 1) {
    const [a, b] = [curve[i - 1], curve[i]];
    if (typeof a !== 'number' || typeof b !== 'number' || a < level || b >= level) continue;
    const shell = shells[i - 1] + ((a - level) / (a - b)) * (shells[i] - shells[i - 1]);
    return shell > 0 ? round(size / shell) : null;
  }
  return null;
}

// FSC at 0.5 and 0.143, with no mask and with cryoSPARC's tight mask
function fscSummary(info) {
  const box = finite(info.N);
  const pixel = finite(info.psize);
  if (!box || !pixel) return null;
  const curves = { noMask: 'fsc_nomask', masked: 'fsc_autotight' };
  const out = {};
  for (const [name, field] of Object.entries(curves)) {
    const curve = info[field];
    if (!Array.isArray(curve)) continue;
    const shells = Array.isArray(info.radwns) && info.radwns.length === curve.length ? info.radwns : curve.map((v, i) => i);
    out[name] = { at05: resolutionAt(curve, shells, box * pixel, 0.5), at0143: resolutionAt(curve, shells, box * pixel, 0.143) };
  }
  return Object.keys(out).length ? out : null;
}

const classesOf = list => (Array.isArray(list) ? list.slice(0, 500).filter(isRecord).map(c => ({
  number: finite(c.class_idx),
  particles: finite(c.num_particles_total),
  resolutionA: round(finite(c.res_A), 2),
  kept: c.selected === true
})).filter(c => c.number !== null) : null);

// "...(min, 25th percentile, median, 75th percentile, max): (2.0, 2.9, 3.9, 6.3, 44.8)"
const LOCAL = /Local resolution stats \(min, 25th percentile, median, 75th percentile, max\):[^(]{0,200}\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)\s*\)/;
function localResolutionOf(events) {
  const found = LOCAL.exec(JSON.stringify(events || ''));
  if (!found) return null;
  const [minA, p25A, medianA, p75A, maxA] = found.slice(1).map(Number);
  return { minA, p25A, medianA, p75A, maxA };
}

// what the numbers of items mean, by the kind of job; null where they do not apply
function countsOf(type, outputs) {
  const n = name => (Object.prototype.hasOwnProperty.call(outputs, name) ? outputs[name] : null);
  const curated = type === 'curate_exposures_v2';
  const accepted = curated ? n('exposures_accepted') : null;
  const picked = type === 'blob_picker_gpu';
  const extracted = type === 'extract_micrographs_multi';
  return {
    exposuresIn: curated
      ? (accepted === null || n('exposures_rejected') === null ? null : accepted + n('exposures_rejected'))
      : (picked || extracted ? n('micrographs') : null),
    exposuresAccepted: accepted,
    particlesPicked: picked ? n('particles') : null,
    particlesExtracted: extracted ? n('particles') : null,
    particlesSelected: type === 'select_2D' ? n('particles_selected') : null,
    // every output of the job by cryoSPARC's own name
    outputs
  };
}

//   record  a job as cryoSPARC's API gives it
function resultsOf(record) {
  const outputs = (isRecord(record) && isRecord(record.spec) && record.spec.outputs) || {};
  const counts = {};
  let info = null;
  let bFactor = null;
  let classes = null;
  for (const [name, output] of Object.entries(outputs)) {
    if (!isRecord(output)) continue;
    if (Number.isInteger(output.num_items)) counts[name] = output.num_items;
    const stats = isRecord(output.latest_summary_stats) ? output.latest_summary_stats : null;
    if (!stats) continue;
    if (isRecord(stats.fsc_info_best)) info = info || stats.fsc_info_best;
    if (bFactor === null) bFactor = finite(stats.guinier_bfactor);
    if (stats.all_class_info) classes = classes || classesOf(stats.all_class_info);
  }
  const type = String((isRecord(record) && isRecord(record.spec) && record.spec.type) || '');
  const workspaces = isRecord(record) && Array.isArray(record.workspace_uids) ? record.workspace_uids : [];
  return {
    workspace: /^W\d{1,9}$/.test(String(workspaces[0])) ? String(workspaces[0]) : '',
    counts: countsOf(type, counts),
    // the number of 2D classes the job has averages of
    classCount: type === 'class_2D_new' && counts.class_averages !== undefined ? counts.class_averages : null,
    resolutionA: info ? round(finite(info.radwn_final_A)) : null,
    fsc: info ? fscSummary(info) : null,
    bFactor: round(bFactor, 1),
    classes2d: classes
  };
}

module.exports = { resultsOf, localResolutionOf };
