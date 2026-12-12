// The export as the window would send it untouched, for an export the AI chat
// asks for: whatever the AI leaves out is taken from here, so that its export is
// the person's. This mirrors frontend/exportForm.js and what RawdataExport.js
// chooses by itself; change them together. Pure functions.

const lastPart = value => String(value || '').split('/').filter(Boolean).pop() || '';
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const under = (file, root) => !root || file.startsWith(`${root}/`);
const isRecord = value => !!value && typeof value === 'object' && !Array.isArray(value);

const datasetName = dataset => (dataset.loose ? '(loose files)' : String(dataset.name || ''));

// the project that is this dataset's already: one an earlier export of it used,
// else the only one named like the dataset, by title or by folder
function projectOfDataset(lists, name, exports) {
  if (!lists) return null;
  for (const made of exports || []) {
    const found = made.projectUid && lists.projects.find(p => p.uid === made.projectUid);
    if (found) return found;
  }
  const named = lists.projects.filter(p => sameName(p.title.trim(), name) || sameName(lastPart(p.dir), name));
  return named.length === 1 ? named[0] : null;
}

// the folder proposed for a new project
function suggestedParent(lists, name, exports) {
  const named = ((lists && lists.places) || []).filter(place => sameName(lastPart(place), name));
  if (named.length === 1) return named[0];
  const before = (exports || []).find(made => made.parent);
  return before ? before.parent : '';
}

const GAIN_KINDS = [
  (g, eer) => eer && /\.gain$/i.test(g.name),
  g => /_gain\.tiff?$/i.test(g.name),
  g => /\.gain$/i.test(g.name),
  g => /\.mrcs?$/i.test(g.name),
  g => /\.dm4$/i.test(g.name),
  () => true
];
const isEstimatedGain = g => /(^|\/)gain\/estimated\//i.test(g.path || '');

// the gain chosen beforehand; null when the records hold none
function pickGain(gains, { candidate, candidates = [], eer = false } = {}) {
  if (!gains.length) return null;
  const own = candidate ? candidate.sampleRoot : '';
  const others = candidate ? candidates.map(c => c.sampleRoot).filter(root => root && root !== own) : [];
  const place = g => {
    if (own && under(g.path, own)) return 0;
    return others.some(root => under(g.path, root)) ? 2 : 1;
  };
  const kind = g => GAIN_KINDS.findIndex(fits => fits(g, eer));
  const questions = [
    g => (isEstimatedGain(g) ? 1 : 0),
    place,
    g => (/(^|\/)secondary$/i.test(g.folder) ? 1 : 0),
    kind,
    g => (/(^|\/)gain$/i.test(g.folder) ? 0 : 1),
    g => (g.size === null || g.size === undefined ? Number.MAX_SAFE_INTEGER : g.size)
  ];
  return [...gains].sort((a, b) => {
    for (const ask of questions) {
      const by = ask(a) - ask(b);
      if (by) return by;
    }
    return b.name.localeCompare(a.name, 'en', { numeric: true });
  })[0].path;
}

const valueOf = (values, key) => {
  const found = (values || []).find(v => v.key === key);
  return found ? found.value : '';
};

function defaultsOf({ name, values, lanes, projectId = '', earlier = null }) {
  return {
    mode: 'new',
    projectTitle: name,
    projectId,
    workspaceTitle: name,
    import: {
      psize_A: valueOf(values, 'psize_A'),
      accel_kv: valueOf(values, 'accel_kv'),
      cs_mm: valueOf(values, 'cs_mm'),
      total_dose_e_per_A2: valueOf(values, 'total_dose_e_per_A2'),
      gainref_flip_x: false,
      gainref_flip_y: false,
      gainref_rotate_num: '0',
      phase_plate_data: valueOf(values, 'phase_plate') === 'used',
      defect: !!valueOf(values, 'defect_path'),
      eer_num_fractions: valueOf(values, 'eer_num_fractions'),
      eer_upsamp_factor: valueOf(values, 'eer_upsamp_factor')
    },
    motion: { on: true, trial: '' },
    ctf: { on: true, amp_contrast: '0.1', trial: '' },
    curate: { on: true, ctf_fit_max: '7' },
    denoise: { on: true },
    junk: { on: true },
    pick: {
      on: !!earlier,
      minDiameterA: earlier ? String(earlier.minDiameterA) : '',
      maxDiameterA: earlier ? String(earlier.maxDiameterA) : '',
      elliptical: false
    },
    extract: { on: true, boxPx: null, fourierCropPx: null },
    queue: true,
    lane: (lanes && lanes[0]) || '',
    share: [],
    notify: { users: [], emails: [], off: [] }
  };
}

const PARTS = ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk', 'pick', 'extract'];

// the defaults with what was asked over them, a part field by field
function merged(defaults, asked) {
  const mine = isRecord(asked) ? asked : {};
  const form = { ...defaults, ...mine };
  for (const part of PARTS) form[part] = { ...defaults[part], ...(isRecord(mine[part]) ? mine[part] : {}) };
  form.notify = { ...defaults.notify, ...(isRecord(mine.notify) ? mine.notify : {}) };
  return form;
}

// The body of an export request: `asked` (candidate, gain, parent, form; each
// may be left out) completed as the window would. { body } or { status, error }.
// body.gain stays null where the window would ask the person to choose.
//   parts  { optionsFor, valuesFor, listsFor, earlierDiameters, datasetOf }
async function completed(parts, req, id, asked) {
  const given = isRecord(asked) ? asked : {};
  const options = await parts.optionsFor(req, id);
  if (options.status !== 200) return { status: options.status, error: options.json.error };
  const answer = options.json;
  if (answer.blocked) return { status: 409, error: answer.blocked };
  const candidates = answer.candidates || [];
  const candidate = candidates.find(c => c.key === (given.candidate || answer.suggested)) || null;
  const lists = await parts.listsFor(req.user, false);
  if (lists.problem) return { status: 409, error: lists.problem };
  const name = datasetName(answer.dataset);
  const exports = answer.exports || [];
  const recorded = answer.gains || [];
  const eer = !!candidate && /\.eer$/i.test(candidate.pattern);
  const picked = pickGain(recorded, { candidate, candidates, eer });

  let gain = typeof given.gain === 'string' ? given.gain : picked;
  let values = [];
  if (candidate) {
    let read = await parts.valuesFor(id, { candidate: candidate.key, gain: gain || '' });
    // EPU's own XML says which file is the gain
    const named = read.status === 200 && recorded.some(g => g.path === read.json.gainNamed) ? read.json.gainNamed : '';
    if (typeof given.gain !== 'string' && named && named !== gain) {
      gain = named;
      read = await parts.valuesFor(id, { candidate: candidate.key, gain });
    }
    if (read.status === 200) values = read.json.values;
  }

  const own = projectOfDataset(lists, name, exports);
  const askedForm = isRecord(given.form) ? given.form : {};
  const listed = lists.projects.find(p => p.id === askedForm.projectId);
  const destination = askedForm.mode === 'existing' ? (listed || own) : own;
  const dataset = await parts.datasetOf(id);
  const earlier = dataset ? await parts.earlierDiameters(dataset, destination ? destination.uid : '') : { found: null };

  const form = merged(defaultsOf({
    name, values, lanes: lists.lanes, projectId: own ? own.id : '', earlier: earlier.found || null
  }), askedForm);
  form.share = Array.isArray(askedForm.share) ? askedForm.share : [];
  form.shareChanged = askedForm.shareChanged === true;
  const parent = typeof given.parent === 'string' ? given.parent : suggestedParent(lists, name, exports);
  return {
    body: {
      candidate: candidate ? candidate.key : (given.candidate || ''),
      gain,
      parent: form.mode === 'existing' ? '' : parent,
      form
    }
  };
}

module.exports = { completed, defaultsOf, pickGain, projectOfDataset, suggestedParent, datasetName, merged };
