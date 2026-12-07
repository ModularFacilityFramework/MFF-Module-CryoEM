// The chain of cryoSPARC jobs behind a final job, from the import to it, and the
// figures of the result. Read only: `client` is the export's cryoSPARC client.
// Whatever a job's record does not say is left out, never worked out.
const { hideServer } = require('../export/scrub');

const MAX_JOBS = 60;

const number = uid => Number(String(uid).replace(/\D/g, ''));

// the uids of `final` and of every job it was made from, in the order they run
function orderOf(jobs, final) {
  const byUid = new Map(jobs.map(j => [j.uid, j]));
  const depth = new Map();
  const inputsOf = uid => [...new Set(Object.values((byUid.get(uid) || {}).connections || {})
    .reduce((all, list) => all.concat(list), []).map(c => c.job))].filter(u => byUid.has(u));
  const walk = (uid, seen) => {
    if (depth.has(uid)) return depth.get(uid);
    // cryoSPARC has no loops; one in a record is not followed round
    if (seen.has(uid) || depth.size >= MAX_JOBS) return 0;
    seen.add(uid);
    const made = inputsOf(uid).reduce((most, input) => Math.max(most, walk(input, seen) + 1), 0);
    depth.set(uid, made);
    return made;
  };
  if (!byUid.has(final)) return [];
  walk(final, new Set());
  return [...depth.keys()].sort((a, b) => depth.get(a) - depth.get(b) || number(a) - number(b))
    .map(uid => ({ uid, inputs: inputsOf(uid).sort((a, b) => number(a) - number(b)) }));
}

// settings worth telling even where the record leaves them at their default
const KEY_SETTINGS = ['accel_kv', 'cs_mm', 'psize_A', 'total_dose_e_per_A2', 'eer_num_fractions', 'eer_upsamp_factor',
  'output_fcrop_factor', 'box_size_pix', 'bin_size_pix', 'diameter', 'diameter_max', 'class2D_K', 'abinit_K', 'symmetry',
  'refine_symmetry', 'abinit_symmetry', 'refine_res_init', 'refine_defocus_refine', 'refine_ctf_global_refine'];

// a setting that names a file or a folder says where things are on the server,
// not how the data were processed: none leaves
const isPlace = p => /(^|_)(path|paths|dir|file|folder)$/.test(p.name) || JSON.stringify(p.value || '').includes('(a path)');

// cryoSPARC's units for these, so that a number is not read in the wrong one
// where its title does not say
const UNITS = {
  accel_kv: 'kV', cs_mm: 'mm', psize_A: 'Å', total_dose_e_per_A2: 'e⁻/Å²',
  box_size_pix: 'pixels', bin_size_pix: 'pixels', diameter: 'Å', diameter_max: 'Å', refine_res_init: 'Å'
};

function settingsOf(params) {
  return params.filter(p => !isPlace(p)).map(p => ({
    name: p.name,
    title: p.title,
    value: p.value,
    ...(UNITS[p.name] ? { unit: UNITS[p.name] } : {}),
    // null: cryoSPARC's defaults for the type were not read
    isDefault: p.changed === null ? null : !p.changed
  }));
}

const first = (...values) => values.find(v => v !== null && v !== undefined);

function countsOf(facts) {
  const o = (facts.results && facts.results.counts && facts.results.counts.outputs) || {};
  const micrographs = first(o.exposures_accepted, o.micrographs, o.exposures, o.imported_movies, o.imported_micrographs);
  const particles = first(o.particles_selected, o.particles);
  return {
    ...(micrographs !== undefined ? { micrographs } : {}),
    ...(particles !== undefined ? { particles } : {})
  };
}

// the pixel size of what the job made: the particles of an extraction, the map
// of a refinement
function pixelOf(facts) {
  const stats = facts.stats || {};
  if (stats.kind === 'extract') return stats.particlePixelA;
  if (stats.kind === 'refinement') return stats.pixelSizeA;
  return null;
}

// -> { version, jobs: [facts of each job, in order] } or null when the project has
// no such job
async function chainOf(client, uid, final) {
  const order = orderOf((await client.jobsOfProject(uid)).filter(j => !j.deleted), final);
  if (!order.length) return null;
  const version = await client.version();
  const jobs = [];
  for (const one of order) {
    const facts = await client.jobFacts(uid, one.uid, KEY_SETTINGS);
    if (facts) jobs.push({ ...facts, inputs: one.inputs });
  }
  return { version, jobs };
}

// the chain as the methods text reads it
function chainView({ version, jobs }) {
  const paramOf = (job, name) => {
    const found = job && job.params.find(p => p.name === name);
    return found ? found.value : null;
  };
  const imported = jobs.find(j => j.type === 'import_movies');
  const fractions = Number(paramOf(imported, 'eer_num_fractions'));
  return {
    version,
    jobs: jobs.map(j => ({
      uid: j.uid,
      type: j.type,
      title: hideServer(j.title),
      version: j.version || version,
      completedAt: j.endedAt || null,
      params: settingsOf(j.params),
      counts: countsOf(j),
      inputs: j.inputs,
      ...(pixelOf(j) ? { pixelA: pixelOf(j) } : {})
    })),
    motion: {
      // cryoSPARC's records do not say it
      doseWeighting: null,
      eerFractions: fractions > 0 ? fractions : null,
      // whether the import was given a gain reference, never where it is
      gainRef: imported ? !!paramOf(imported, 'gainref_path') : null
    }
  };
}

// the figures of the result. Each comes from the final job, else from the nearest
// job before it that has it
function figuresOf(chain) {
  const back = [...chain.jobs].reverse();
  const final = back[0];
  const withFsc = back.find(j => j.results && j.results.resolutionA !== null);
  const refined = withFsc && withFsc.stats && withFsc.stats.kind === 'refinement' ? withFsc.stats : {};
  const curated = back.find(j => j.stats && j.stats.kind === 'curation' && j.stats.accepted !== null);
  const used = back.find(j => countsOf(j).micrographs !== undefined);
  const particles = back.find(j => countsOf(j).particles !== undefined);
  const ctf = back.find(j => j.stats && j.stats.kind === 'ctf' && j.stats.defocusUm);
  const made = {
    micrographs: curated ? curated.stats.accepted : used ? countsOf(used).micrographs : null,
    particles: first(refined.particlesUsed, particles ? countsOf(particles).particles : null, null),
    resolution_a: withFsc ? withFsc.results.resolutionA : null,
    bfactor: withFsc ? withFsc.results.bFactor : null,
    box_px: first(refined.boxPixels, null),
    pixel_a: first(refined.pixelSizeA, null),
    symmetry: first(refined.symmetry, null),
    defocus_min_um: ctf ? first(ctf.stats.defocusUm.min, null) : null,
    defocus_max_um: ctf ? first(ctf.stats.defocusUm.max, null) : null
  };
  return {
    ...made,
    version: final.version || chain.version,
    // where the resolution is not the final job's own
    resolution_job: withFsc && withFsc.uid !== final.uid ? withFsc.uid : null
  };
}

module.exports = { orderOf, chainOf, chainView, figuresOf, countsOf };
