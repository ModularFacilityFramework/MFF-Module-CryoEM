// The export form's values: what is filled in to begin with, what the person
// changed (only that is kept as a draft), and what is still missing. Pure
// functions; the server checks everything again (backend/export/plan.js).

// shown with a box to tick before an export can start
export const CONFIRM = {
  psize_A: 'I have checked the pixel size',
  total_dose_e_per_A2: 'I have checked the total dose'
};
export const confirmGain = gain => (gain ? 'I have checked the gain reference, its flips and rotation'
  : 'The movies are already gain-corrected');

const NUMBERS = {
  psize_A: 'Pixel size', accel_kv: 'Voltage', cs_mm: 'Spherical aberration (Cs)', total_dose_e_per_A2: 'Total dose'
};

const valueOf = (values, key) => {
  const found = (values || []).find(v => v.key === key);
  return found ? found.value : '';
};

//   names    { project, workspace } suggested titles
//   values   what was read from the files, or []
//   projectId  the project that is already this dataset's, or ''
//   share      who is proposed for sharing (proposedShare)
export function defaultsOf({ names, values, lanes, projectId = '', share = [] }) {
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
    curate: { on: true, thresholds: {} },
    queue: true,
    lane: (lanes && lanes[0]) || '',
    share
  };
}

const PARTS = ['import', 'motion', 'ctf', 'curate'];

// the form as shown: the defaults with the person's changes over them. A saved
// choice of something no longer offered falls back without a word. Who the work
// is shared with was chosen for one group: for another, the proposal is back
//   offered  { lanes, projects, users } from cryoSPARC, or null while unread
//   group    the group the work goes to, or null
export function formOf(defaults, changes, offered, group = null) {
  const mine = changes || {};
  const form = { ...defaults, ...mine };
  delete form.shareFor;
  for (const part of PARTS) form[part] = { ...defaults[part], ...(mine[part] || {}) };
  const kept = Array.isArray(mine.share) && (mine.shareFor || 0) === (group || 0);
  form.share = kept ? mine.share : defaults.share;
  if (offered) {
    if (!offered.lanes.includes(form.lane)) form.lane = defaults.lane;
    if (!offered.projects.some(p => p.id === form.projectId)) form.projectId = defaults.projectId;
    form.share = form.share.filter(s => offered.users.some(u => u.id === s.userId));
  }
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

// who is proposed for sharing a new project: the cryoSPARC users who are
// members of its group in MFF, read-only. None where cryoSPARC cannot share
// read-only: full access is never proposed
export function proposedShare(lists, group) {
  if (!lists || !group || !lists.readOnly) return [];
  return lists.users.filter(u => (u.groups || []).includes(group)).map(u => ({ userId: u.id, level: 'read' }));
}

// when MFF shares a new project: once the last of the jobs chosen is finished
//   curationAt  the server's setting for Curate Exposures: 'completed' or 'waiting'
export function shareMoment(form, curationAt) {
  const on = jobsOn(form);
  if (on.curate) return curationAt === 'waiting' ? 'when Curate Exposures waits for a person' : 'when Curate Exposures is completed';
  return `when ${(on.ctf && 'Patch CTF Estimation') || (on.motion && 'Patch Motion Correction') || 'Import Movies'} is completed`;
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
  { fits: (g, eer) => eer && /\.gain$/i.test(g.name), why: 'the .gain file of an EER camera' },
  { fits: g => /_gain\.tiff?$/i.test(g.name), why: 'the gain EPU saved beside a movie' },
  { fits: g => /\.gain$/i.test(g.name), why: 'a .gain file' },
  { fits: g => /\.mrcs?$/i.test(g.name), why: 'an MRC gain' },
  { fits: g => /\.dm4$/i.test(g.name), why: 'a DM4 gain' },
  { fits: () => true, why: 'an image named or kept as a gain' }
];
const under = (file, root) => !root || file.startsWith(`${root}/`);

// The gain to choose beforehand, so that the box is filled in whenever the
// records hold any gain file: { path, note }, path null when they hold none.
//   candidate  the movies chosen        candidates  all the movie patterns
export function pickGain(gains, { candidate, candidates = [], eer = false } = {}) {
  if (!gains.length) return { path: null, note: '' };
  const own = candidate ? candidate.sampleRoot : '';
  // with no movies chosen there is no other sample yet
  const others = candidate ? candidates.map(c => c.sampleRoot).filter(root => root && root !== own) : [];
  const place = g => {
    if (own && under(g.path, own)) return 0;
    return others.some(root => under(g.path, root)) ? 2 : 1;
  };
  const kind = g => GAIN_KINDS.findIndex(k => k.fits(g, eer));
  const questions = [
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
  const note = [];
  if (gains.length > 1) {
    note.push(`${gains.length} gain files are recorded. MFF filled in ${GAIN_KINDS[kind(best)].why}.`);
  }
  if (place(best) === 2) note.push('It is in another sample\'s folder: check that it belongs to these movies.');
  if (gains.some(g => /_gain\.tiff?$/i.test(g.name)) && gains.some(g => /\.mrcs?$/i.test(g.name))) {
    note.push('The gain saved beside a movie (…_gain.tiff) and a gain .mrc do not take the same Y flip.');
  }
  return { path: best.path, note: note.join(' ') };
}

// what a person must tick, each with what the tick is about: once any of that
// changes, the tick is gone
export function tickedFor(form, { candidate, gain }) {
  const given = form.import;
  return {
    psize_A: JSON.stringify([candidate, given.psize_A]),
    total_dose_e_per_A2: JSON.stringify([candidate, given.total_dose_e_per_A2]),
    gain: JSON.stringify([candidate, gain, given.gainref_flip_x, given.gainref_flip_y, given.gainref_rotate_num])
  };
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
  return { motion, ctf, curate: ctf && !!form.curate.on };
}

const blank = value => String(value === undefined || value === null ? '' : value).trim() === '';

// what the form itself still lacks, as short sentences
//   parent     the folder chosen for a new project
//   readOnly   false when cryoSPARC cannot share read-only at the moment
//   movies     false while none are chosen: what is read from them is not asked for yet
//   gain       the gain file, '' for none, null while not chosen
//   gpu        the server's { gpus } or { problem }: the person's GPU limit
export function missingIn(form, { eer, gain, confirmed, parent, readOnly = true, movies = true, gpu = null }) {
  const missing = [];
  if (jobsOn(form).motion && gpu && gpu.problem) missing.push(gpu.problem);
  if (form.mode === 'new' && blank(form.projectTitle)) missing.push('Give the new project a title.');
  if (form.mode === 'new' && blank(parent)) missing.push('Choose the folder for the new project.');
  if (form.mode === 'new' && !readOnly && form.share.some(s => s.level === 'read')) {
    missing.push('This cryoSPARC cannot share read-only at the moment: change or remove read-only sharing.');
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
  if (!movies) return missing;
  for (const [key, label] of Object.entries(CONFIRM)) {
    if (!confirmed.includes(key)) missing.push(`Tick "${label}".`);
  }
  if (gain !== null && !confirmed.includes('gain')) missing.push(`Tick "${confirmGain(gain)}".`);
  return missing;
}

// why an export cannot start from this check, or ''
const NEEDED = ['version', 'account', 'lane', 'match', 'headers', 'browse'];
export function checkProblem(check, { stale, newProject, now }) {
  if (!check) return 'Run the check.';
  if (check.finishedAt === null) return 'Wait for the check to finish.';
  if (stale) return 'The choices have changed since the check: run it again.';
  if (newProject && !check.input.parent) return 'The check was run without a folder for the new project: run it again.';
  const needed = newProject ? [...NEEDED, 'parent'] : NEEDED;
  if (needed.some(key => !check.steps.some(s => s.key === key && (s.status === 'ok' || s.status === 'warn')))) {
    return 'The check did not pass. Put right what failed, then run it again.';
  }
  if (now - check.finishedAt > 60 * 60 * 1000) return 'The check is more than an hour old: run it again.';
  return '';
}

// what an export will make, in lines, for the last question before it starts
//   group    { id, name } of the group the work goes to, or null
export function summaryOf(form, { project, parent, gain, pattern, account, users, group = null, curationAt, gpu = null }) {
  const on = jobsOn(form);
  const jobs = ['Import Movies', on.motion && 'Patch Motion Correction', on.ctf && 'Patch CTF Estimation',
    on.curate && 'Curate Exposures'].filter(Boolean);
  // only a new project is shared: one that is there already is left as it is
  const share = form.mode === 'new' ? form.share : [];
  const people = share.map(s => {
    const user = users.find(u => u.id === s.userId);
    return `${user ? user.login : '?'} (${s.level === 'full' ? 'full access' : 'read-only'})`;
  });
  const imported = form.import;
  const outside = group ? share.map(s => users.find(u => u.id === s.userId))
    .filter(u => u && !(u.groups || []).includes(group.id)).map(u => u.login) : [];
  return [
    form.mode === 'new' ? `A new project "${form.projectTitle}" in ${parent}`
      : `In the project ${project ? `${project.uid} "${project.title}"` : ''}`,
    `A new workspace "${form.workspaceTitle}"`,
    `Jobs: ${jobs.join(', ')}`,
    ...(on.motion && gpu && gpu.gpus ? [`GPUs: ${gpu.gpus} for each GPU job`] : []),
    `Movies: ${pattern}`,
    `Gain reference: ${gain || 'none (already gain-corrected)'}`,
    `Pixel size ${imported.psize_A} Å, ${imported.accel_kv} kV, Cs ${imported.cs_mm} mm, total dose ` +
      `${imported.total_dose_e_per_A2} e⁻/Å²`,
    form.queue ? `Queued at once on the lane ${form.lane}` : 'Built, not queued',
    `Owner: ${form.mode === 'new' ? account : `${account} (it owns the project already)`}`,
    ...(form.mode === 'new' ? [
      people.length ? `Shared with ${people.join(', ')}, not now but ${shareMoment(form, curationAt)}. If a job fails or ` +
        'is killed, MFF does not share it' : 'Shared with nobody else'
    ] : ['Sharing: nothing changes. The project keeps the sharing it has']),
    ...(outside.length ? [`Not in the group ${group.name} in MFF: ${outside.join(', ')}`] : [])
  ];
}
