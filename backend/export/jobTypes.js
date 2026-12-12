// The cryoSPARC jobs the AI chat may ask for (the user's approved list). This is
// the whole of what it may choose: the type, which finished jobs of the same
// workspace feed it, and the few settings below within their limits. Everything
// else is fixed here or left to cryoSPARC. Pure: nothing here talks to cryoSPARC.
const { MAX_GPUS } = require('./gpuLimit');

const MAX_AI_JOBS = 4;
const TITLE_MAX = 200;
const WHY_MAX = 2000;
// a job in one of these counts towards a person's limit
const ACTIVE = ['queued', 'launched', 'started', 'running', 'waiting'];

// ---- which output of a finished job feeds what: { job type: output name } ----

const EXPOSURES = {
  curate_exposures_v2: 'exposures_accepted',
  denoise_train: 'exposures',
  junk_detector_v1: 'exposures'
};
const REFINEMENTS = ['nonuniform_refine_new', 'homo_refine_new'];
const of = (types, output) => Object.fromEntries(types.map(type => [type, output]));

// `slot` is cryoSPARC's input; `key` is the name the chat sends
const input = (key, slot, from, extra = {}) => ({ key, slot, from, ...extra });

const whole = (name, param, min, max, extra = {}) => ({ name, param, kind: 'whole', min, max, ...extra });
const number = (name, param, min, max, extra = {}) => ({ name, param, kind: 'number', min, max, ...extra });

const TYPES = Object.freeze({
  pick_blob: {
    label: 'Blob Picker',
    type: 'blob_picker_gpu',
    inputs: [input('exposures', 'micrographs', EXPOSURES)],
    params: [
      number('minDiameterA', 'diameter', 20, 1000, { required: true }),
      number('maxDiameterA', 'diameter_max', 20, 1000, { required: true })
    ]
  },
  extract: {
    label: 'Extract From Micrographs',
    type: 'extract_micrographs_multi',
    inputs: [
      input('exposures', 'micrographs', { ...EXPOSURES, blob_picker_gpu: 'micrographs' }),
      input('particles', 'particles', {
        blob_picker_gpu: 'particles', select_2D: 'particles_selected', ...of(REFINEMENTS, 'particles')
      })
    ],
    params: [
      whole('boxPx', 'box_size_pix', 32, 1024, { required: true, even: true }),
      whole('fourierCropPx', 'bin_size_pix', 16, 1024, { even: true })
    ],
    gpus: true
  },
  class2d: {
    label: '2D Classification',
    type: 'class_2D_new',
    inputs: [input('particles', 'particles', { extract_micrographs_multi: 'particles', select_2D: 'particles_selected' })],
    params: [
      whole('classes', 'class2D_K', 2, 200, { standard: 50 }),
      number('maskDiameterA', 'class2D_window_inner_A', 20, 1000)
    ],
    gpus: true
  },
  // runs by itself with the classes named: cryoSPARC's own interactive page is not used
  select2d: {
    label: 'Select 2D Classes',
    type: 'select_2D',
    // both come from one 2D Classification: `classes` names it
    inputs: [
      input('particles', 'particles', { class_2D_new: 'particles' }, { sameAs: 'classes' }),
      input('classes', 'templates', { class_2D_new: 'class_averages' })
    ],
    params: [{ name: 'keep', param: 'selected_templates', kind: 'classes', required: true }],
    // queued without a lane: it runs on cryoSPARC's own machine
    noLane: true
  },
  abinit: {
    label: 'Ab-Initio Reconstruction',
    type: 'homo_abinit',
    inputs: [input('particles', 'particles', { select_2D: 'particles_selected', extract_micrographs_multi: 'particles' })],
    params: [],
    fixed: { abinit_K: 1, abinit_symmetry: 'C1' }
  },
  nu_refine: {
    label: 'Non-Uniform Refinement (O symmetry)',
    type: 'nonuniform_refine_new',
    inputs: [
      input('particles', 'particles', {
        homo_abinit: 'particles_class_0', select_2D: 'particles_selected', extract_micrographs_multi: 'particles',
        ...of(REFINEMENTS, 'particles'), ctf_refine_global: 'particles', ctf_refine_local: 'particles'
      }),
      input('volume', 'volume', { homo_abinit: 'volume_class_0', ...of(REFINEMENTS, 'volume') })
    ],
    params: [{ name: 'ctfRefine', param: ['refine_defocus_refine', 'refine_ctf_global_refine'], kind: 'yesno', standard: false }],
    fixed: { refine_symmetry: 'O' }
  },
  ctf_global: {
    label: 'Global CTF Refinement',
    type: 'ctf_refine_global',
    inputs: [
      input('particles', 'particles', of(REFINEMENTS, 'particles')),
      input('volume', 'volume', of(REFINEMENTS, 'volume'))
    ],
    params: []
  },
  ctf_local: {
    label: 'Local CTF Refinement',
    type: 'ctf_refine_local',
    inputs: [
      input('particles', 'particles', { ...of(REFINEMENTS, 'particles'), ctf_refine_global: 'particles' }),
      input('volume', 'volume', of(REFINEMENTS, 'volume'))
    ],
    params: []
  },
  local_resolution: {
    label: 'Local Resolution',
    type: 'local_resolution',
    inputs: [
      input('volume', 'volume', of(REFINEMENTS, 'volume')),
      input('mask', 'mask', { ...of(REFINEMENTS, 'mask'), volume_tools: 'mask' })
    ],
    params: []
  }
});

const JOB_UID = /^J\d{1,9}$/;
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);

// the list as the chat is told it
const offeredTypes = () => Object.entries(TYPES).map(([key, spec]) => ({
  type: key,
  label: spec.label,
  cryosparcType: spec.type,
  inputs: spec.inputs.map(i => ({
    key: i.key, from: Object.keys(i.from), ...(i.sameAs ? { optional: true, sameJobAs: i.sameAs } : {})
  })),
  params: spec.params.map(p => ({
    name: p.name,
    kind: p.kind,
    required: !!p.required,
    ...(p.min !== undefined ? { min: p.min, max: p.max } : {}),
    ...(p.even ? { even: true } : {}),
    ...(p.standard !== undefined ? { default: p.standard } : {}),
    ...(p.kind === 'classes' ? { note: 'class numbers of the 2D job, counted from 0' } : {})
  }))
}));

// one value as asked, or null with a problem said
function readValue(rule, value, say) {
  if (rule.kind === 'yesno') return typeof value === 'boolean' ? value : say(`${rule.name} must be true or false.`);
  if (rule.kind === 'classes') {
    const list = Array.isArray(value) ? value : null;
    if (!list || !list.length || list.length > 200 || !list.every(n => Number.isInteger(n) && n >= 0 && n < 200)) {
      return say(`${rule.name} must list the class numbers to keep (whole numbers from 0).`);
    }
    return [...new Set(list)].sort((a, b) => a - b);
  }
  const ok = typeof value === 'number' && Number.isFinite(value) && value >= rule.min && value <= rule.max &&
    (rule.kind !== 'whole' || Number.isInteger(value)) && (!rule.even || value % 2 === 0);
  const kind = rule.even ? 'an even whole number' : (rule.kind === 'whole' ? 'a whole number' : 'a number');
  return ok ? value : say(`${rule.name} must be ${kind} from ${rule.min} to ${rule.max}.`);
}

// What a request asks for, checked on its own: no cryoSPARC needed.
// { key, spec, values, sources: { inputKey: 'J12' }, title } or { problems }
function readRequest(body) {
  const problems = [];
  const say = text => { problems.push(text); return null; };
  const asked = isRecord(body) ? body : {};
  const key = String(asked.type || '');
  if (!Object.prototype.hasOwnProperty.call(TYPES, key)) return { problems: ['That job type is not one the AI chat may ask for.'] };
  const spec = TYPES[key];
  // a Select 2D may say why it keeps what it keeps: recorded, not sent to cryoSPARC
  const takes = ['type', 'inputs', 'params', 'title', ...(key === 'select2d' ? ['why'] : [])];
  for (const extra of Object.keys(asked).filter(k => !takes.includes(k))) {
    say(`"${extra.slice(0, 40)}" is not something a plan takes.`);
  }

  const given = isRecord(asked.inputs) ? asked.inputs : {};
  const names = spec.inputs.map(i => i.key);
  for (const extra of Object.keys(given).filter(k => !names.includes(k))) say(`${spec.label} takes no input "${extra.slice(0, 40)}".`);
  const sources = {};
  for (const one of spec.inputs) {
    const uid = given[one.key] === undefined && one.sameAs ? given[one.sameAs] : given[one.key];
    if (typeof uid !== 'string' || !JOB_UID.test(uid)) {
      if (!one.sameAs) say(`Name the finished job that gives the ${one.key} (like "J12").`);
    } else if (one.sameAs && given[one.sameAs] !== undefined && uid !== given[one.sameAs]) {
      say(`The ${one.key} and the ${one.sameAs} must come from the same job.`);
    } else sources[one.key] = uid;
  }

  const set = isRecord(asked.params) ? asked.params : {};
  const rules = spec.params.map(p => p.name);
  for (const extra of Object.keys(set).filter(k => !rules.includes(k))) say(`${spec.label} has no setting "${extra.slice(0, 40)}".`);
  const values = {};
  for (const rule of spec.params) {
    if (set[rule.name] === undefined || set[rule.name] === null) {
      if (rule.required) say(`Give ${rule.name}.`);
      else if (rule.standard !== undefined) values[rule.name] = rule.standard;
      continue;
    }
    const value = readValue(rule, set[rule.name], say);
    if (value !== null) values[rule.name] = value;
  }
  if (values.minDiameterA !== undefined && values.maxDiameterA !== undefined && !(values.minDiameterA < values.maxDiameterA)) {
    say('minDiameterA must be smaller than maxDiameterA.');
  }
  if (values.fourierCropPx !== undefined && values.boxPx !== undefined && values.fourierCropPx > values.boxPx) {
    say('fourierCropPx must not be larger than boxPx.');
  }
  let title = '';
  if (asked.title !== undefined && asked.title !== null && asked.title !== '') {
    if (typeof asked.title !== 'string' || asked.title.trim().length > TITLE_MAX || /\p{Cc}/u.test(asked.title)) {
      say('The title is not usable.');
    } else title = asked.title.trim();
  }
  let why = '';
  if (key === 'select2d' && asked.why !== undefined && asked.why !== null) {
    if (typeof asked.why !== 'string' || asked.why.trim().length > WHY_MAX || /[^\P{Cc}\n\r\t]/u.test(asked.why)) {
      say(`why must be text of at most ${WHY_MAX} characters.`);
    } else why = asked.why.trim();
  }
  return problems.length ? { problems } : { key, spec, values, sources, title, why };
}

// The connections of a request, from the workspace's jobs as cryoSPARC lists them.
// { connections: [{ key, slot, job, output, items }] } or { problems }
function connectionsOf(request, jobs) {
  const problems = [];
  const connections = [];
  for (const one of request.spec.inputs) {
    const uid = request.sources[one.key];
    const job = jobs.find(j => j.uid === uid && !j.deleted);
    if (!job) {
      problems.push(`${uid} is not a job of this workspace.`);
      continue;
    }
    if (job.status !== 'completed') {
      problems.push(`${uid} is not completed: it is ${job.status || 'in an unknown state'}.`);
      continue;
    }
    const output = Object.prototype.hasOwnProperty.call(one.from, job.type) ? one.from[job.type] : null;
    if (!output) {
      problems.push(`${uid} (${job.type}) cannot give the ${one.key} of ${request.spec.label}.`);
      continue;
    }
    // an ab-initio of several classes: which one is meant is not to be guessed
    if (job.type === 'homo_abinit' && Object.keys(job.items).some(name => /_class_[1-9]\d*$/.test(name))) {
      problems.push(`${uid} made several classes, so it is not clear which to use. Do this step in cryoSPARC.`);
      continue;
    }
    if (!(job.items[output] > 0)) {
      problems.push(`${uid} has nothing in "${output}".`);
      continue;
    }
    connections.push({ key: one.key, slot: one.slot, job: uid, output, items: job.items[output] });
  }
  const keep = request.values.keep;
  const classes = connections.find(c => c.slot === 'templates');
  if (keep && classes && keep.some(n => n >= classes.items)) {
    problems.push(`${classes.job} has ${classes.items} classes, numbered 0 to ${classes.items - 1}.`);
  }
  return problems.length ? { problems } : { connections };
}

// the settings cryoSPARC is sent: only the listed ones and the fixed ones
function paramsOf(request, gpus) {
  const params = { ...(request.spec.fixed || {}) };
  for (const rule of request.spec.params) {
    const value = request.values[rule.name];
    if (value === undefined) continue;
    for (const name of [].concat(rule.param)) params[name] = rule.kind === 'classes' ? value.join(',') : value;
  }
  if (request.spec.gpus) params.compute_num_gpus = Math.min(gpus, MAX_GPUS);
  return params;
}

module.exports = { TYPES, ACTIVE, MAX_AI_JOBS, offeredTypes, readRequest, connectionsOf, paramsOf };
