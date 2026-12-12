// Training examples from cryoSPARC results (the user's order, 12/12/2026), for
// mff-ai's training-data bank, area "cryoem-processing":
//
//   2d-class-selection  one 2D class average (from the 2D Classification job's
//                       stack), labelled kept or rejected by a Select 2D job
//   ctf-curation        one exposure's CTF diagnostic image (the 2D power
//                       spectrum with the fit), labelled accepted or rejected
//                       by a Manually Curate Exposures job
//
// Two steps, both pure (given read(rel) -> Buffer for a file named inside the
// project folder, as the worker gives it):
//   candidates(job, ...)  what can be sent from one job, light: the label, the
//                         numbers and where the image is (never sent itself)
//   render(candidate)     the lossless raw image (MRC, float32, no labels) and
//                         the marked JPEG (a green frame: kept/accepted; red:
//                         rejected)
// Nothing that names a project, sample, person, cryoSPARC uid, title or path
// goes into an example: the label, acquisition and processing are numbers,
// booleans and fixed words only.
const { createHash } = require('crypto');
const { readNpy } = require('./npy');
const { readMrc, writeMrc, toGrey, framed, encodeJpeg } = require('./images');

const AREA = 'cryoem-processing';
const GREEN = [22, 163, 74];
const RED = [220, 38, 38];
// at most this many of each label from one job: a curate job can hold
// thousands of exposures; spread evenly through the job's list
const PER_LABEL = 100;
// a file inside a job's folder, named from the project folder (no "..")
const JOB_FILE = { test: f => typeof f === 'string' && /^J\d{1,9}\/[^\0]{1,1000}$/.test(f) && !f.split('/').some(p => p === '..' || p === '' || p === '.') };
const JOB_UID = /^J\d{1,9}$/;

const finite = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const round = (v, places = 3) => (finite(v) === null ? null : Number(v.toFixed(places)));
const isRecord = v => !!v && typeof v === 'object' && !Array.isArray(v);

// a job's parameters, set away from their defaults: numbers and yes/no only
// (text can name things)
const settings = params => Object.fromEntries(Object.entries(isRecord(params) ? params : {})
  .filter(([k, v]) => /^[a-z0-9_]{1,80}$/i.test(k) && (finite(v) !== null || typeof v === 'boolean'))
  .slice(0, 100));

// evenly spread picks of at most n from a list
function spread(list, n) {
  if (list.length <= n) return list;
  const out = [];
  for (let k = 0; k < n; k += 1) out.push(list[Math.floor((k * list.length) / n)]);
  return out;
}

const fileOf = (job, output, test) => ((job.outputs[output] && job.outputs[output].metafiles) || [])
  .filter(f => JOB_FILE.test(f) && f.endsWith('.cs')).find(test) || null;

// The key a candidate is known by, so it is sent once: from the project, the
// job and the item, hashed (it never leaves the module)
// the day the job ended (the day only), or null
const dayOf = job => (/^\d{4}-\d{2}-\d{2}/.test(job.endedAt || '') ? job.endedAt.slice(0, 10) : null);
const keyOf = (project, job, item) => createHash('sha256').update(`${project}\n${job}\n${item}`).digest('hex');

// ---- 2D class selection ----
// select: the Select 2D job (trimJob shape); classJob: its 2D Classification input
function classCandidates(project, select, classJob, read) {
  if (select.type !== 'select_2D' || select.status !== 'completed') return [];
  const params = isRecord(select.params) ? select.params : {};
  const auto = finite(params.resolution_better_than) !== null || finite(params.particle_count_above) !== null;
  const labelledBy = auto ? 'auto' : 'person';
  const out = [];
  for (const [output, kept] of [['templates_selected', true], ['templates_excluded', false]]) {
    const file = fileOf(select, output, f => !f.includes('_passthrough_'));
    if (!file) continue;
    const cs = readNpy(read(file));
    if (!cs.has('blob/path') || !cs.has('blob/idx')) continue;
    const paths = cs.column('blob/path');
    const idx = cs.column('blob/idx');
    const res = cs.has('blob/res_A') ? cs.column('blob/res_A') : [];
    const psize = cs.has('blob/psize_A') ? cs.column('blob/psize_A') : [];
    const shape = cs.has('blob/shape') ? cs.column('blob/shape') : [];
    const rows = [];
    for (let r = 0; r < cs.rows; r += 1) {
      if (!JOB_FILE.test(paths[r]) || !Number.isInteger(idx[r])) continue;
      rows.push({
        key: keyOf(project, select.uid, `${paths[r]}#${idx[r]}`),
        job: select.uid,
        day: dayOf(select),
        task: '2d-class-selection',
        image: { file: paths[r], idx: idx[r] },
        label: { kept, resolutionA: round(res[r], 2) },
        labelledBy,
        acquisition: { pixelSizeA: round(psize[r], 4), boxPx: Array.isArray(shape[r]) ? shape[r][1] : null },
        processing: {
          classification: { jobType: classJob ? classJob.type : null, settings: classJob ? settings(classJob.params) : {} },
          selection: { jobType: 'select_2D', settings: settings(params) }
        },
        cryosparcVersion: select.version || null
      });
    }
    out.push(...spread(rows, PER_LABEL));
  }
  return out;
}

// ---- CTF curation ----
const CURATE_OUTPUTS = [
  ['exposures_accepted', 'accepted'],
  ['exposures_rejected', 'rejected'],
  ['exposures_manual_rejected', 'manual']
];

function ctfCandidates(project, curate, read) {
  if (curate.type !== 'curate_exposures_v2' || curate.status !== 'completed') return [];
  const params = isRecord(curate.params) ? curate.params : {};
  const thresholds = Object.entries(params).some(([k, v]) => k.startsWith('auto_threshold_') && v !== null && v !== undefined && v !== false);
  const manualCount = (curate.outputs.exposures_manual_rejected && curate.outputs.exposures_manual_rejected.items) || 0;
  const out = [];
  for (const [output, how] of CURATE_OUTPUTS) {
    const file = fileOf(curate, output, f => f.includes('_passthrough_'));
    if (!file) continue;
    const cs = readNpy(read(file));
    if (!cs.has('ctf_stats/diag_image_path')) continue;
    const col = name => (cs.has(name) ? cs.column(name) : []);
    const uids = col('uid');
    const diag = col('ctf_stats/diag_image_path');
    const fit = col('ctf_stats/ctf_fit_to_A');
    const cc = col('ctf_stats/cross_corr');
    const df1 = col('ctf/df1_A');
    const df2 = col('ctf/df2_A');
    const angle = col('ctf/df_angle_rad');
    const phase = col('ctf/phase_shift_rad');
    const ice = col('ctf_stats/ice_thickness_rel');
    const kv = col('ctf/accel_kv');
    const csmm = col('ctf/cs_mm');
    const amp = col('ctf/amp_contrast');
    const psize = col('micrograph_blob/psize_A');
    let labelledBy = 'auto';
    if (how === 'manual') labelledBy = 'person';
    else if (how === 'accepted') labelledBy = thresholds ? (manualCount ? 'auto_corrected' : 'auto') : 'person';
    const rows = [];
    for (let r = 0; r < cs.rows; r += 1) {
      if (!JOB_FILE.test(diag[r])) continue;
      rows.push({
        key: keyOf(project, curate.uid, `${uids[r] === undefined ? r : uids[r]}`),
        job: curate.uid,
        day: dayOf(curate),
        task: 'ctf-curation',
        image: { file: diag[r], idx: 0 },
        label: {
          accepted: how === 'accepted',
          rejectedBy: how === 'rejected' ? 'threshold' : (how === 'manual' ? 'person' : null),
          ctfFitA: round(fit[r], 2),
          crossCorrelation: round(cc[r], 4),
          defocus1A: round(df1[r], 1),
          defocus2A: round(df2[r], 1),
          astigmatismAngleRad: round(angle[r], 4),
          phaseShiftRad: round(phase[r], 4),
          iceThicknessRel: round(ice[r], 4)
        },
        labelledBy,
        acquisition: { pixelSizeA: round(psize[r], 4), voltageKv: round(kv[r], 1), csMm: round(csmm[r], 3), ampContrast: round(amp[r], 3) },
        processing: { curation: { jobType: 'curate_exposures_v2', settings: settings(params) } },
        cryosparcVersion: curate.version || null
      });
    }
    out.push(...spread(rows, PER_LABEL));
  }
  return out;
}

// every candidate of the jobs of one project (trimJob shape); a job that cannot
// be read is skipped with why
function candidates(project, jobs, read) {
  const byUid = new Map(jobs.map(j => [j.uid, j]));
  const found = [];
  const skipped = [];
  for (const job of jobs) {
    try {
      if (job.type === 'select_2D') {
        const from = job.inputs.find(i => i.slot === 'templates' && JOB_UID.test(i.job));
        found.push(...classCandidates(project, job, from ? byUid.get(from.job) || null : null, read));
      } else if (job.type === 'curate_exposures_v2') {
        found.push(...ctfCandidates(project, job, read));
      }
    } catch (err) {
      skipped.push({ job: job.uid, why: err.message });
    }
  }
  return { found, skipped };
}

// the two images of one candidate: { raw: Buffer (MRC), marked: Buffer (JPEG), width, height }
function render(candidate, readStack) {
  const stack = readMrc(readStack(candidate.image.file));
  const pixels = stack.slice(candidate.image.idx);
  const raw = writeMrc(pixels, stack.nx, stack.ny, stack.psizeA);
  const good = candidate.task === '2d-class-selection' ? candidate.label.kept : candidate.label.accepted;
  const scale = stack.nx <= 160 ? 2 : 1;
  const pic = framed(toGrey(pixels), stack.nx, stack.ny, good ? GREEN : RED, { scale, border: 6 * scale });
  return { raw, marked: encodeJpeg(pic.rgb, pic.width, pic.height, 90), width: stack.nx, height: stack.ny, markedWidth: pic.width, markedHeight: pic.height };
}

module.exports = { candidates, render, AREA, PER_LABEL, keyOf };
