// What each job of a workspace is and gave, for the AI module: type, status,
// inputs, the parameters set away from their defaults, how many items each
// output holds, the FSC of a refinement, and whether its files are still on the
// disc. Read only. Whatever a job's record does not hold is null, never worked
// out from something else. Pure: nothing here talks to cryoSPARC or the disc.
//
// A job's record is the same whether cryoSPARC's API sends it or it is read from
// the job's job.json, so both go through here.
const { paramsOf } = require('./jobStats');

const finite = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);
const round = (value, places = 2) => (value === null ? null : Number(value.toFixed(places)));
const LEVEL = 0.143;
const JOB_UID = /^J\d{1,9}$/;
// a result file named inside the project: "J16/extracted_particles.cs"
const IN_PROJECT = /^J\d{1,9}\/[^/]/;
const PASSTHROUGH = /_passthrough_/;

// What a job's record still says about whether it has run. Clearing a job in
// cryoSPARC empties its dates and outputs and records no date of clearing; the
// count of the times it completed is kept.
//   queuedAt, startedAt, stoppedAt (failed or killed), completedCount,
//   outputItems (the sum of its outputs' items); null where the record has none
function runRecordOf(record) {
  const date = value => (typeof value === 'string' && value ? value.slice(0, 40) : null);
  const outputs = record.spec && record.spec.outputs;
  return {
    queuedAt: date(record.queued_at),
    startedAt: date(record.started_at),
    stoppedAt: date(record.failed_at) || date(record.killed_at),
    completedCount: Number.isInteger(record.completed_count) ? record.completed_count : null,
    outputItems: outputs && typeof outputs === 'object'
      ? Object.values(outputs).reduce((sum, o) => sum + (o && Number.isInteger(o.num_items) ? o.num_items : 0), 0)
      : null
  };
}

// The part of a job's record the summary uses: the rest (the cluster script,
// every result's fields) stays where it was read
function trimJob(record) {
  if (!isRecord(record) || typeof record.uid !== 'string' || !isRecord(record.spec)) return null;
  const spec = record.spec;
  const outputs = {};
  for (const [name, output] of Object.entries(isRecord(spec.outputs) ? spec.outputs : {})) {
    if (!isRecord(output)) continue;
    const stats = isRecord(output.latest_summary_stats) ? output.latest_summary_stats : {};
    const metafiles = (Array.isArray(output.results) ? output.results : [])
      .flatMap(r => (isRecord(r) && Array.isArray(r.metafiles) ? r.metafiles : []))
      .filter(f => typeof f === 'string');
    outputs[name] = {
      type: typeof output.type === 'string' ? output.type : '',
      items: Number.isInteger(output.num_items) ? output.num_items : null,
      fsc: isRecord(stats.fsc_info) ? stats.fsc_info : null,
      cfar: finite(stats.cfar),
      metafiles: [...new Set(metafiles)].slice(0, 200)
    };
  }
  const inputs = [];
  for (const [slot, input] of Object.entries(isRecord(spec.inputs) ? spec.inputs : {})) {
    for (const c of (isRecord(input) && Array.isArray(input.connections) ? input.connections : [])) {
      if (isRecord(c) && JOB_UID.test(String(c.job_uid))) inputs.push({ slot, job: String(c.job_uid), output: String(c.output || '') });
    }
  }
  const text = (value, max = 500) => (typeof value === 'string' ? value.slice(0, max) : '');
  return {
    uid: record.uid,
    type: text(spec.type, 100),
    title: text(record.title),
    status: text(record.status, 40),
    deleted: record.deleted === true,
    workspaces: (Array.isArray(record.workspace_uids) ? record.workspace_uids : []).map(String),
    createdAt: text(record.created_at, 40),
    endedAt: text(record.completed_at, 40),
    run: runRecordOf(record),
    params: isRecord(spec.params) ? spec.params : {},
    inputs,
    outputs
  };
}

// Where a curve first falls below 0.143: box × pixel / the point's index, no
// interpolation. { A, aboveToNyquist } — A null and aboveToNyquist true when it
// never falls below; both null when there is no such curve
function crossing(curve, size) {
  if (!Array.isArray(curve) || curve.length < 2) return { A: null, aboveToNyquist: null };
  for (let i = 1; i < curve.length; i += 1) {
    if (typeof curve[i] === 'number' && curve[i] < LEVEL) return { A: round(size / i), aboveToNyquist: false };
  }
  return { A: null, aboveToNyquist: true };
}

// FSC at 0.143 with the loose mask and with no mask, Nyquist and cFAR, from a
// volume output's latest numbers
function fscOf(output) {
  const info = output && output.fsc;
  if (!info) return null;
  const box = finite(info.N);
  const pixel = finite(info.psize);
  if (!box || !pixel) return null;
  const loose = crossing(info.fsc_loosemask, box * pixel);
  const noMask = crossing(info.fsc_nomask, box * pixel);
  return {
    looseA: loose.A,
    looseAboveToNyquist: loose.aboveToNyquist,
    noMaskA: noMask.A,
    noMaskAboveToNyquist: noMask.aboveToNyquist,
    nyquistA: round(2 * pixel),
    cfar: output.cfar === null ? null : round(output.cfar, 3),
    boxPx: box,
    pixelA: round(pixel, 4)
  };
}

// the result files a job names inside the project, for the disc check
const filesToCheck = job => [...new Set(Object.values(job.outputs).flatMap(o => o.metafiles))]
  .filter(f => IN_PROJECT.test(f) && !f.split('/').includes('..'));

// the files of one job as the disc check found them, as said to the AI
function filesOf(job, found) {
  if (!found) return { checked: false, why: 'The disc was not looked at.' };
  if (found.error) return { checked: false, why: found.error };
  if (!found.exists) return { checked: true, folder: false, outputsPresent: false, bytes: 0 };
  const missing = new Set(found.missing || []);
  const there = list => list.every(f => !missing.has(f));
  const byOutput = Object.entries(job.outputs)
    .map(([name, o]) => {
      const files = o.metafiles.filter(f => IN_PROJECT.test(f));
      const main = files.filter(f => !PASSTHROUGH.test(f));
      return { name, files, present: there(main.length ? main : files), passthrough: there(files.filter(f => PASSTHROUGH.test(f))) };
    })
    .filter(o => o.files.length);
  return {
    checked: true,
    folder: true,
    // every output's own result files are there; false for a job that records
    // none (never run, or cleared)
    outputsPresent: byOutput.length > 0 && byOutput.every(o => o.present),
    ...(byOutput.length ? {} : { noResultFiles: true }),
    outputsGone: byOutput.filter(o => !o.present).map(o => o.name),
    // the files that carry fields over from the inputs
    passthroughGone: byOutput.filter(o => !o.passthrough).map(o => o.name),
    bytes: found.bytes,
    files: found.files,
    // particle stacks and maps: what a cleared job loses
    mrcFiles: found.mrc,
    ...(found.complete === false ? { incomplete: true } : {})
  };
}

//   job       trimJob()'s record
//   register  { name: { title, default } } of the job's type, or null
//   found     the disc check's answer for the job's folder, or null
function summariseJob(job, register, found) {
  const params = paramsOf(job.params, register).filter(p => p.changed !== false);
  const volume = job.outputs.volume || Object.values(job.outputs).find(o => o.fsc) || null;
  return {
    uid: job.uid,
    type: job.type,
    title: job.title,
    status: job.status,
    createdAt: job.createdAt || null,
    endedAt: job.endedAt || null,
    ...job.run,
    inputs: job.inputs,
    // with the type's defaults known: only those changed; without: every one set (changed null)
    params,
    defaultsKnown: !!register,
    counts: Object.fromEntries(Object.entries(job.outputs).filter(([, o]) => o.items !== null).map(([name, o]) => [name, o.items])),
    fsc: fscOf(volume),
    files: filesOf(job, found)
  };
}

module.exports = { trimJob, runRecordOf, summariseJob, fscOf, crossing, filesToCheck, filesOf };
