// The export form's values: what is filled in to begin with, what the person
// changed (only that is kept as a draft), and what is still missing. Pure
// functions; the server checks everything again (backend/export/plan.js).

const NUMBERS = {
  psize_A: 'Pixel size', accel_kv: 'Voltage', cs_mm: 'Spherical aberration (Cs)', total_dose_e_per_A2: 'Total dose'
};

// ---- particle picking: the box and Fourier crop that go with a diameter, worked
// out as the server does (backend/export/picking.js) ----

const BOX_PER_DIAMETER = 1.75;
const CROP_PIXEL_A = 2.4;
export const TUNE_WINDOWS = [[60, 100], [90, 150], [140, 220]];

function quickAtLeast(value) {
  const quick = n => [2, 3, 5, 7].reduce((left, prime) => {
    let rest = left;
    while (rest % prime === 0) rest /= prime;
    return rest;
  }, n) === 1;
  let n = Math.max(2, Math.ceil(value - 1e-9));
  if (n % 2) n += 1;
  while (!quick(n)) n += 2;
  return n;
}
export const boxFor = (maxDiameterA, pixelA) => Math.min(2048, Math.max(32, quickAtLeast(BOX_PER_DIAMETER * maxDiameterA / pixelA)));
export function cropFor(boxPx, pixelA) {
  const crop = Math.max(16, quickAtLeast(boxPx * pixelA / CROP_PIXEL_A));
  return crop < boxPx ? crop : null;
}

const positive = value => {
  const n = Number(String(value === undefined || value === null ? '' : value).trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
};

// the extraction as it will be: what is typed, else what is worked out from the
// largest diameter and the pixel of the micrographs. null where unknown
//   { pixelA, boxPx, cropPx, finalPixelA }
export function extractionOf(form, eer) {
  const psize = positive(form.import.psize_A);
  const pixelA = psize && psize / (eer ? positive(form.import.eer_upsamp_factor) || 1 : 1);
  const typed = form.extract || {};
  const maxD = positive((form.pick || {}).maxDiameterA);
  const boxPx = positive(typed.boxPx) || (maxD && pixelA ? boxFor(maxD, pixelA) : null);
  const cropPx = positive(typed.fourierCropPx) || (boxPx && pixelA ? cropFor(boxPx, pixelA) : null);
  return { pixelA, boxPx, cropPx, finalPixelA: boxPx && pixelA ? pixelA * boxPx / (cropPx || boxPx) : null };
}

const valueOf = (values, key) => {
  const found = (values || []).find(v => v.key === key);
  return found ? found.value : '';
};

//   names    { project, workspace } suggested titles
//   values   what was read from the files, or []
//   projectId  the project that is already this dataset's, or ''
//   earlier    the diameters earlier processing of the sample picked with, or null
export function defaultsOf({ names, values, lanes, projectId = '', earlier = null }) {
  return {
    mode: 'new',
    projectTitle: names.project,
    projectId,
    workspaceTitle: names.workspace,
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
    // picking is on of itself only where earlier processing gives a diameter
    pick: {
      on: !!earlier,
      minDiameterA: earlier ? String(earlier.minDiameterA) : '',
      maxDiameterA: earlier ? String(earlier.maxDiameterA) : '',
      elliptical: false
    },
    tune: {
      on: false,
      micrographs: '300',
      windows: TUNE_WINDOWS.map(([a, b]) => ({ minDiameterA: String(a), maxDiameterA: String(b) }))
    },
    // null: not typed, so shown as worked out
    extract: { on: true, boxPx: null, fourierCropPx: null },
    queue: true,
    lane: (lanes && lanes[0]) || '',
    // nobody, until the person picks
    share: [],
    // who is e-mailed when the export ends, besides whoever asked; `off`: the
    // rows unticked in the list of who gets it
    notify: { users: [], emails: [], off: [] }
  };
}

const PARTS = ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk', 'pick', 'tune', 'extract'];

// the form as shown: the defaults with the person's changes over them. A saved
// choice of something no longer offered falls back without a word. Only a list
// the person picked is kept: one saved while MFF still proposed people is not.
// For a project that is there already the list is who has access now, until the
// person changes it for that project (shareFor): then `shareChanged`, and the
// export gives access back to that list instead
//   offered  { lanes, projects, users } from cryoSPARC, or null while unread
export function formOf(defaults, changes, offered) {
  const mine = changes || {};
  const form = { ...defaults, ...mine };
  delete form.shareFor;
  delete form.sharePicked;
  for (const part of PARTS) form[part] = { ...defaults[part], ...(mine[part] || {}) };
  if (!Array.isArray(form.tune.windows) || form.tune.windows.length !== TUNE_WINDOWS.length) form.tune.windows = defaults.tune.windows;
  const picked = mine.sharePicked === true && Array.isArray(mine.share);
  form.share = picked && !mine.shareFor ? mine.share : [];
  form.shareChanged = false;
  const told = mine.notify && typeof mine.notify === 'object' ? mine.notify : {};
  form.notify = {
    users: (Array.isArray(told.users) ? told.users : []).filter(Number.isInteger),
    emails: (Array.isArray(told.emails) ? told.emails : []).filter(e => typeof e === 'string'),
    off: (Array.isArray(told.off) ? told.off : []).filter(k => typeof k === 'string')
  };
  if (offered) {
    if (!offered.lanes.includes(form.lane)) form.lane = defaults.lane;
    if (!offered.projects.some(p => p.id === form.projectId)) form.projectId = defaults.projectId;
  }
  if (form.mode === 'existing') {
    form.shareChanged = picked && !!mine.shareFor && mine.shareFor === form.projectId;
    const project = offered ? offered.projects.find(p => p.id === form.projectId) : null;
    form.share = form.shareChanged ? mine.share
      : ((project && project.shared) || []).map(({ userId, login, name, level }) => ({ userId, login, name, level }));
  }
  if (offered) form.share = form.share.filter(s => offered.users.some(u => u.id === s.userId));
  return form;
}

const lastPart = value => String(value || '').split('/').filter(Boolean).pop() || '';
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

// the group a folder for a new project belongs to, as the server worked it out
// for it, or for the nearest folder above it that is offered:
// { groupId, how, several, name }, or null for a folder under none of them
export function folderMeaning(lists, folder) {
  const known = (lists && lists.folderGroups) || {};
  let at = folder || '';
  while (at.length > 1) {
    if (Object.prototype.hasOwnProperty.call(known, at)) return known[at];
    at = at.slice(0, at.lastIndexOf('/'));
  }
  return null;
}

// the group an export goes to: the chosen project's, or the new project's folder's
export function targetGroup(lists, { mode, projectId }, parent) {
  if (!lists) return null;
  if (mode === 'existing') {
    const project = lists.projects.find(p => p.id === projectId);
    return (project && project.groupId) || null;
  }
  const meaning = folderMeaning(lists, parent);
  return (meaning && meaning.groupId) || null;
}

// the project that is this dataset's already: one an earlier export of it used,
// else the only one named like the dataset, by title or by folder
export function projectOfDataset(lists, name, exports) {
  if (!lists) return null;
  for (const made of exports || []) {
    const found = made.projectUid && lists.projects.find(p => p.uid === made.projectUid);
    if (found) return found;
  }
  const named = lists.projects.filter(p => sameName(p.title.trim(), name) || sameName(lastPart(p.dir), name));
  return named.length === 1 ? named[0] : null;
}

// the folder proposed for a new project: the only folder named like the dataset,
// else the folder the last new project of this dataset went in, else ''
export function suggestedParent(lists, name, exports) {
  const named = ((lists && lists.places) || []).filter(place => sameName(lastPart(place), name));
  if (named.length === 1) return named[0];
  const before = (exports || []).find(made => made.parent);
  return before ? before.parent : '';
}

// which of the gain files a person would choose first, as a number per question,
// the first question counting most; smaller is better
const GAIN_KINDS = [
  (g, eer) => eer && /\.gain$/i.test(g.name),
  g => /_gain\.tiff?$/i.test(g.name),
  g => /\.gain$/i.test(g.name),
  g => /\.mrcs?$/i.test(g.name),
  g => /\.dm4$/i.test(g.name),
  () => true
];
const under = (file, root) => !root || file.startsWith(`${root}/`);

// CREMP's estimate (RELION), kept in collect/gain/estimated/: a gain worked out
// from the images, not one the microscope supplied
export const ESTIMATED_LABEL = 'estimated by RELION';
export const isEstimatedGain = g => /(^|\/)gain\/estimated\//i.test(typeof g === 'string' ? g : g.path || '');

// The gain to choose beforehand, so that the box is filled in whenever the
// records hold any gain file; null when they hold none.
//   candidate  the movies chosen        candidates  all the movie patterns
export function pickGain(gains, { candidate, candidates = [], eer = false } = {}) {
  if (!gains.length) return null;
  const own = candidate ? candidate.sampleRoot : '';
  // with no movies chosen there is no other sample yet
  const others = candidate ? candidates.map(c => c.sampleRoot).filter(root => root && root !== own) : [];
  const place = g => {
    if (own && under(g.path, own)) return 0;
    return others.some(root => under(g.path, root)) ? 2 : 1;
  };
  const kind = g => GAIN_KINDS.findIndex(fits => fits(g, eer));
  const questions = [
    // an estimated gain only when no supplied gain exists
    g => (isEstimatedGain(g) ? 1 : 0),
    place,
    g => (/(^|\/)secondary$/i.test(g.folder) ? 1 : 0),
    kind,
    g => (/(^|\/)gain$/i.test(g.folder) ? 0 : 1),
    // of one kind, the smaller: a super-resolution gain is four times the size
    g => (g.size === null || g.size === undefined ? Number.MAX_SAFE_INTEGER : g.size)
  ];
  const best = [...gains].sort((a, b) => {
    for (const ask of questions) {
      const by = ask(a) - ask(b);
      if (by) return by;
    }
    // the later name: EPU's names carry the time
    return b.name.localeCompare(a.name, 'en', { numeric: true });
  })[0];
  return best.path;
}

// the suggested titles: both are the raw data folder's own name, as it is.
// Nothing is added to it, no date: the name mostly holds one already
export function namesOf({ dataset }) {
  return { project: dataset, workspace: dataset };
}

// the changes with one more, in the form itself or in one of its parts
export function changed(changes, key, value, part = null) {
  const mine = changes || {};
  if (!part) return { ...mine, [key]: value };
  return { ...mine, [part]: { ...(mine[part] || {}), [key]: value } };
}

// what other movies would make wrong: the acquisition values go back to what is read
export function withoutAcquisition(changes) {
  if (!changes) return null;
  const rest = { ...changes };
  delete rest.import;
  delete rest.projectTitle;
  delete rest.workspaceTitle;
  return rest;
}

// a job that is off turns off those after it
export function jobsOn(form) {
  const motion = !!form.motion.on;
  const ctf = motion && !!form.ctf.on;
  const curate = ctf && !!form.curate.on;
  const pick = curate && !!(form.pick || {}).on;
  return {
    motion, ctf, curate, denoise: curate && !!form.denoise.on, junk: curate && !!form.junk.on,
    pick, tune: pick && !!(form.tune || {}).on, extract: pick && !!(form.extract || {}).on
  };
}

const blank = value => String(value === undefined || value === null ? '' : value).trim() === '';

// what the form itself still lacks, as short sentences
//   parent     the folder chosen for a new project
//   readOnly   false when cryoSPARC cannot share read-only at the moment
//   movies     false while none are chosen: what is read from them is not asked for yet
//   gpu        the server's { gpus } or { problem }: the person's GPU limit
export function missingIn(form, { eer, parent, readOnly = true, movies = true, gpu = null }) {
  const missing = [];
  if (jobsOn(form).motion && gpu && gpu.problem) missing.push(gpu.problem);
  if (form.mode === 'new' && blank(form.projectTitle)) missing.push('Give the new project a title.');
  if (form.mode === 'new' && blank(parent)) missing.push('Choose the folder for the new project.');
  if ((form.mode === 'new' || form.shareChanged) && !readOnly && form.share.some(s => s.level === 'read')) {
    missing.push('cryoSPARC cannot share read-only: change or remove read-only sharing.');
  }
  if (form.mode === 'existing' && !form.projectId) missing.push('Choose the project.');
  if (blank(form.workspaceTitle)) missing.push('Give the workspace a title.');
  for (const [key, label] of Object.entries(NUMBERS)) {
    if (movies && blank(form.import[key])) missing.push(`Fill in: ${label}.`);
  }
  if (eer && (blank(form.import.eer_num_fractions) || blank(form.import.eer_upsamp_factor))) {
    missing.push('Fill in the EER fractions and upsampling.');
  }
  if (!form.lane) missing.push('Choose the cluster lane.');
  missing.push(...pickingMissing(form));
  return missing;
}

function pickingMissing(form) {
  const on = jobsOn(form);
  if (!on.pick) return [];
  const window = w => {
    const min = positive(w.minDiameterA);
    const max = positive(w.maxDiameterA);
    return !!min && !!max && min < max;
  };
  if (on.tune) {
    const used = form.tune.windows.filter(w => !(blank(w.minDiameterA) && blank(w.maxDiameterA)));
    const missing = [];
    if (!form.queue) missing.push('To tune the diameter, queue the jobs at once.');
    if (used.length < 2 || !used.every(window)) missing.push('Give two or three diameter windows, each smallest below largest.');
    return missing;
  }
  return window(form.pick) ? [] : ['Give the smallest and largest particle diameter, or tune them.'];
}

// ---- where the work goes, and who has access to it ----

// "Name (login)", or the login alone
export const personOf = person => (person.name && person.name !== person.login ? `${person.name} (${person.login})` : person.login);

export const ACCESS_WORDS = { read: 'Read-only', full: 'Full access' };

// the project the export goes into: the one chosen among those that are there, or
// null for a new project
export function destinationOf(lists, form) {
  if (!lists || form.mode !== 'existing') return null;
  return lists.projects.find(p => p.id === form.projectId) || null;
}

// the people the project is to be shared with when the export ends: for one that
// is there already, who has access now unless the list was changed; for a new
// project, those chosen. { userId, login, name, level, mffUserId }
//   list  the list as just changed, before the form has it; else the form's
export function accessList(lists, form, project, list = null) {
  if (!lists) return [];
  const mffOf = id => (lists.users.find(u => u.id === id) || {}).mffUserId || null;
  let people = list || form.share;
  if (!list && project && !form.shareChanged) people = project.shared;
  return people.map(s => ({ ...s, mffUserId: mffOf(s.userId) }));
}

// the entries of core's sharing panel. A cryoSPARC user MFF has no account for
// is listed too, under a made-up id; they cannot be chosen from the panel
export function grantsOf(list) {
  return list.map(s => ({
    type: 'user', id: s.mffUserId || `cryosparc:${s.userId}`, label: personOf(s), level: s.level
  }));
}

// the cryoSPARC user of an MFF person, or null
export const cryosparcUserOf = (lists, mffUserId) =>
  (lists ? lists.users.find(u => u.mffUserId === Number(mffUserId)) : null) || null;

// how many MFF people could still be given access: they have a cryoSPARC user
// that is not on the list already
export function canStillBeShared(lists, list) {
  if (!lists) return 0;
  return lists.users.filter(u => u.mffUserId && !list.some(s => s.userId === u.id)).length;
}
