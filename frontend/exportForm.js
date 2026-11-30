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
export function defaultsOf({ names, values, lanes }) {
  return {
    mode: 'new',
    projectTitle: names.project,
    projectId: '',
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
    motion: { on: true, gpus: '4', trial: '' },
    ctf: { on: true, gpus: '4', amp_contrast: '0.1', trial: '' },
    curate: { on: true, thresholds: {} },
    queue: true,
    lane: (lanes && lanes[0]) || '',
    share: []
  };
}

const PARTS = ['import', 'motion', 'ctf', 'curate'];

// the form as shown: the defaults with the person's changes over them. A saved
// choice of something no longer offered falls back without a word
//   offered  { lanes, projects, users } from cryoSPARC, or null while unread
export function formOf(defaults, changes, offered) {
  const mine = changes || {};
  const form = { ...defaults, ...mine };
  for (const part of PARTS) form[part] = { ...defaults[part], ...(mine[part] || {}) };
  form.share = Array.isArray(mine.share) ? mine.share : [];
  if (offered) {
    if (!offered.lanes.includes(form.lane)) form.lane = defaults.lane;
    if (!offered.projects.some(p => p.id === form.projectId)) form.projectId = '';
    form.share = form.share.filter(s => offered.users.some(u => u.id === s.userId));
  }
  return form;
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

// the suggested titles. `day` is the dataset's date, already day month year
export function namesOf({ dataset, sample, day }) {
  return {
    project: [dataset, sample === dataset ? '' : sample].filter(Boolean).join(' '),
    workspace: [sample || dataset, day].filter(Boolean).join(' ')
  };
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
export function missingIn(form, { eer, gain, confirmed, parent, readOnly = true }) {
  const missing = [];
  if (form.mode === 'new' && blank(form.projectTitle)) missing.push('Give the new project a title.');
  if (form.mode === 'new' && blank(parent)) missing.push('Choose the folder for the new project.');
  if (!readOnly && form.share.some(s => s.level === 'read')) {
    missing.push('This cryoSPARC cannot share read-only at the moment: change or remove read-only sharing.');
  }
  if (form.mode === 'existing' && !form.projectId) missing.push('Choose the project.');
  if (blank(form.workspaceTitle)) missing.push('Give the workspace a title.');
  for (const [key, label] of Object.entries(NUMBERS)) {
    if (blank(form.import[key])) missing.push(`Fill in: ${label}.`);
  }
  if (eer && (blank(form.import.eer_num_fractions) || blank(form.import.eer_upsamp_factor))) {
    missing.push('Fill in the EER fractions and upsampling.');
  }
  if (!form.lane) missing.push('Choose the cluster lane.');
  for (const [key, label] of Object.entries(CONFIRM)) {
    if (!confirmed.includes(key)) missing.push(`Tick "${label}".`);
  }
  if (!confirmed.includes('gain')) missing.push(`Tick "${confirmGain(gain)}".`);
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
export function summaryOf(form, { project, parent, gain, pattern, account, users }) {
  const on = jobsOn(form);
  const jobs = ['Import Movies', on.motion && 'Patch Motion Correction', on.ctf && 'Patch CTF Estimation',
    on.curate && 'Curate Exposures'].filter(Boolean);
  const people = form.share.map(s => {
    const user = users.find(u => u.id === s.userId);
    return `${user ? user.login : '?'} (${s.level === 'full' ? 'full access' : 'read-only'})`;
  });
  const imported = form.import;
  return [
    form.mode === 'new' ? `A new project "${form.projectTitle}" in ${parent}`
      : `In the project ${project ? `${project.uid} "${project.title}"` : ''}`,
    `A new workspace "${form.workspaceTitle}"`,
    `Jobs: ${jobs.join(', ')}`,
    `Movies: ${pattern}`,
    `Gain reference: ${gain || 'none (already gain-corrected)'}`,
    `Pixel size ${imported.psize_A} Å, ${imported.accel_kv} kV, Cs ${imported.cs_mm} mm, total dose ` +
      `${imported.total_dose_e_per_A2} e⁻/Å²`,
    form.queue ? `Queued at once on the lane ${form.lane}` : 'Built, not queued',
    `Owner: ${form.mode === 'new' ? account : `${account} (it owns the project already)`}`,
    people.length ? `Shared with ${people.join(', ')}` : 'Shared with nobody else'
  ];
}
