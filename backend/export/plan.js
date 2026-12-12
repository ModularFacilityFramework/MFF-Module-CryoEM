// What an export is to make, worked out from the form: the checking of every
// value a person sent, the jobs with their settings, and what their states
// add up to. Pure functions: nothing here talks to cryoSPARC.
const { extensionOf } = require('./pattern');
const { MAX_GPUS } = require('./gpuLimit');
const picking = require('./picking');

// the jobs in order; each takes its input from the one before
const STEPS = [
  { key: 'import', type: 'import_movies', label: 'Import Movies', input: null, from: null },
  { key: 'motion', type: 'patch_motion_correction_multi', label: 'Patch Motion Correction', input: 'movies', from: 'imported_movies' },
  { key: 'ctf', type: 'patch_ctf_estimation_multi', label: 'Patch CTF Estimation', input: 'exposures', from: 'micrographs' },
  { key: 'curate', type: 'curate_exposures_v2', label: 'Curate Exposures', input: 'exposures', from: 'exposures' },
  // after curation, both with cryoSPARC's own settings and with nobody to
  // answer: the Denoiser trains its own model, the Junk Detector has bundled
  // weights. The Denoiser takes the accepted exposures; the Junk Detector takes
  // the Denoiser's exposures, or the accepted ones where there is no Denoiser
  { key: 'denoise', type: 'denoise_train', label: 'Micrograph Denoiser', input: 'exposures', from: 'exposures_accepted' },
  { key: 'junk', type: 'junk_detector_v1', label: 'Micrograph Junk Detector', input: 'exposures', from: 'exposures_accepted' }
];
// particle picking and extraction, after those; and, where the diameter is tuned
// first, the tries: a subset of the micrographs, then per window a pick, an
// extraction and a 2D classification (jobPlan)
const PICK = { key: 'pick', type: 'blob_picker_gpu', label: 'Blob Picker' };
const EXTRACT = { key: 'extract', type: 'extract_micrographs_multi', label: 'Extract From Micrographs' };
const SUBSET = { key: 'subset', type: 'exposure_sets', label: 'Exposure Sets Tool' };
const TRIES = [
  { key: 'trypick', type: PICK.type, label: PICK.label },
  { key: 'tryext', type: EXTRACT.type, label: EXTRACT.label },
  { key: 'trycls', type: 'class_2D_new', label: '2D Classification' }
];

// a job's name by its key
function labelOf(key) {
  const found = [...STEPS, PICK, EXTRACT, SUBSET].find(s => s.key === key);
  if (found) return found.label;
  const one = /^(trypick|tryext|trycls)([1-9])$/.exec(String(key));
  return one ? `${TRIES.find(t => t.key === one[1]).label}, try ${one[2]}` : key;
}

// whether an export's diameter is still to be chosen by its tries
const tunePending = row => {
  const pick = (((row || {}).request || {}).settings || {}).pick;
  return !!(pick && pick.on && pick.tune) && !Number.isInteger((((row || {}).progress || {}).tune || {}).chosen);
};

// the jobs made only once the tries have chosen
const laterKeys = settings => (settings.pick && settings.pick.on && settings.pick.tune
  ? [PICK.key, ...(settings.extract && settings.extract.on ? [EXTRACT.key] : [])] : []);

// Curate Exposures' one limit, "lowest,highest" in Å: an exposure whose CTF fit
// resolution is a larger number (worse) than the highest is left out. With it
// the job runs without a person. cryoSPARC's other limits are left empty, so
// that nothing else leaves data out
const CTF_FIT = 'auto_threshold_ctf_fit_to_A';
// The cut-off is ALWAYS sent (the user's rule: Curate Exposures runs by itself, a
// person is never waited for). Left empty, this is used
const DEFAULT_CTF_FIT_MAX = 7;
const OTHER_LIMITS = ['auto_threshold_df_avg', 'auto_threshold_ice_thickness_rel', 'auto_threshold_motion_total_pix'];
// WHEN a new project is shared, where Curate Exposures is the last job. This is
// the one setting for it:
//   'completed'  once it is completed (it always runs by itself: there is always a cut-off)
//   'waiting'    as soon as it waits for that person (or is completed)
// Any other last job must be completed.
const SHARE_CURATION_AT = 'completed';
const MAX_SHARES = 30;
const LEVELS = ['read', 'full'];
// who is e-mailed when an export ends, besides whoever asked: MFF people and
// plain addresses (core takes at most 20 addresses of people with no account)
const MAX_NOTIFY_PEOPLE = 50;
const MAX_NOTIFY_ADDRESSES = 10;
const MAX_NOTIFY_OFF = 2000;
const ADDRESS = /^[^\s@<>,;"]{1,64}@[^\s@<>,;"]{1,190}\.[^\s@<>,;"]{2,60}$/;

// the first plain address of a cryoSPARC user's, or ''
const firstAddress = emails => (Array.isArray(emails) ? emails : []).map(e => String(e).trim()).find(e => ADDRESS.test(e)) || '';

// who the project of an export is to be shared with when it is shared: for a new
// project, the people chosen; for one that was there already, those who had access
// when the export began (progress.unshare), or the list the person changed
//   [{ userId, login, name, level, email }]
function sharePeopleOf(row) {
  const settings = ((row && row.request) || {}).settings || {};
  if (settings.mode !== 'existing') return settings.share || [];
  if (settings.shareChanged) return settings.share || [];
  return (((row.progress || {}).unshare || {}).snapshot) || [];
}

// an export whose project was there already, and was shared with nobody while it ran
const unsharedBy = row => (((row || {}).request || {}).settings || {}).mode === 'existing' &&
  !!((row.progress || {}).unshare);

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max &&
  !/\p{Cc}/u.test(value);

// a number typed as text or sent as a number, within limits; null if neither
function numberIn(value, min, max, { whole = false } = {}) {
  const text = String(value === undefined || value === null ? '' : value).trim().replace(',', '.');
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(text)) return null;
  const n = Number(text);
  return n >= min && n <= max && (!whole || Number.isInteger(n)) ? n : null;
}

//   body     what the form sent
//   facts    { eer, frames (or null), gain ('' for none), defect ('' for none),
//              gpu: what readGpuLimit() answered (gpuLimit.js), or null }
//   offered  { lanes: [..], projects: [{ id, uid, title }], users: [{ id, login, name }], ownerId, readOnly,
//              accounts: the MFF users (core's listUsers) }
// Returns { settings } or { problems: [..] }
function readSettings(body, facts, offered) {
  const problems = [];
  const say = text => { problems.push(text); return null; };
  const form = body && typeof body === 'object' ? body : {};
  const part = name => (form[name] && typeof form[name] === 'object' ? form[name] : {});
  const need = (value, min, max, name, how) => {
    const n = numberIn(value, min, max, how);
    return n === null ? say(`${name} must be a${how && how.whole ? ' whole' : ''} number from ${min} to ${max}.`) : n;
  };
  const flag = value => value === true;
  const title = (value, name) => (isText(value, 200) ? value.trim() : say(`Give the ${name} (at most 200 characters).`));

  const settings = { mode: form.mode === 'existing' ? 'existing' : 'new' };
  if (settings.mode === 'new') settings.projectTitle = title(form.projectTitle, 'new project a title');
  else {
    const chosen = offered.projects.find(p => p.id === form.projectId);
    if (!chosen) say('Choose the project. The list may have changed.');
    else settings.project = { id: chosen.id, uid: chosen.uid, title: chosen.title };
  }
  settings.workspaceTitle = title(form.workspaceTitle, 'workspace a title');

  const given = part('import');
  const imported = {
    psize_A: need(given.psize_A, 0.05, 20, 'Pixel size'),
    accel_kv: need(given.accel_kv, 40, 300, 'Voltage'),
    cs_mm: need(given.cs_mm, 0, 20, 'Spherical aberration'),
    total_dose_e_per_A2: need(given.total_dose_e_per_A2, 0.1, 1000, 'Total dose'),
    gainref_flip_x: !!facts.gain && flag(given.gainref_flip_x),
    gainref_flip_y: !!facts.gain && flag(given.gainref_flip_y),
    gainref_rotate_num: facts.gain ? need(given.gainref_rotate_num, 0, 3, 'Gain rotations', { whole: true }) : 0,
    phase_plate_data: flag(given.phase_plate_data),
    defect: !!facts.defect && flag(given.defect)
  };
  if (facts.eer) {
    imported.eer_num_fractions = need(given.eer_num_fractions, 1, 2000, 'EER fractions', { whole: true });
    imported.eer_upsamp_factor = [1, 2, 4].includes(Number(given.eer_upsamp_factor)) ? Number(given.eer_upsamp_factor)
      : say('EER upsampling must be 1, 2 or 4.');
    if (imported.eer_num_fractions && facts.frames && imported.eer_num_fractions > facts.frames) {
      say(`The movie has ${facts.frames} frames: there cannot be more fractions than that.`);
    }
  }
  settings.import = imported;

  // how many GPUs is not the form's to say: the person's limit (gpuLimit.js)
  const gpu = facts.gpu || {};
  const gpus = Number.isInteger(gpu.gpus) && gpu.gpus > 0 ? Math.min(gpu.gpus, MAX_GPUS) : null;
  // a job turned off turns off those after it
  let on = true;
  const processing = name => {
    on = on && flag(part(name).on);
    return on;
  };
  const trial = (value, name) => (String(value === undefined || value === null ? '' : value).trim() === '' ? null
    : need(value, 1, 1000000, `${name}: movies to process`, { whole: true }));
  settings.motion = processing('motion')
    ? { on: true, gpus, trial: trial(part('motion').trial, 'Motion correction') }
    : { on: false };
  // CTF runs only after motion correction, which has said so already
  if (settings.motion.on && !gpus) say(gpu.problem || 'Your GPU limit is not known.');
  settings.ctf = processing('ctf')
    ? { on: true, gpus,
      amp_contrast: need(part('ctf').amp_contrast, 0.01, 1, 'Amplitude contrast'), trial: trial(part('ctf').trial, 'CTF') }
    : { on: false };
  if (processing('curate')) {
    const typed = part('curate').ctf_fit_max;
    const none = String(typed === undefined || typed === null ? '' : typed).trim() === '';
    settings.curate = { on: true, ctfFitMax: none ? DEFAULT_CTF_FIT_MAX : need(typed, 1, 1000, 'CTF fit resolution cut-off') };
  } else settings.curate = { on: false };
  // they follow curation, each on its own
  settings.denoise = { on: settings.curate.on && flag(part('denoise').on) };
  settings.junk = { on: settings.curate.on && flag(part('junk').on) };

  settings.queue = flag(form.queue);
  readPicking();
  settings.lane = offered.lanes.includes(form.lane) ? form.lane : say('Choose the cluster lane.');

  // A project that is there already is shared with nobody while the export runs,
  // and then again with whoever had access (runs.js). Only a list the person
  // changed is sent: that list is used instead
  const existing = settings.mode === 'existing';
  if (existing) settings.shareChanged = form.shareChanged === true;
  const shares = Array.isArray(form.share) && (!existing || settings.shareChanged) ? form.share : [];
  if (shares.length > MAX_SHARES) say(`Share with at most ${MAX_SHARES} people.`);
  const seen = new Set();
  settings.share = [];
  for (const share of shares.slice(0, MAX_SHARES)) {
    const user = offered.users.find(u => u.id === (share && share.userId));
    if (!user) say('Someone chosen for sharing is not a cryoSPARC user. Choose again.');
    else if (!LEVELS.includes(share.level)) say(`Say how ${user.login} is to have access.`);
    else if (user.id === offered.ownerId) say(`${user.login} owns the project already.`);
    else if (!seen.has(user.id)) {
      seen.add(user.id);
      settings.share.push({ userId: user.id, login: user.login, name: user.name, level: share.level, email: firstAddress(user.emails) });
    }
  }
  if (settings.share.some(s => s.level === 'read') && !offered.readOnly) {
    say('cryoSPARC cannot share read-only at the moment.');
  }
  settings.notify = readNotify(form.notify, offered.accounts || [], say);

  return problems.length ? { problems } : { settings };

  // Picking follows curation; extraction follows picking. A box or crop left
  // empty is worked out from the largest diameter and the pixel size
  function readPicking() {
    const asked = part('pick');
    const on = settings.curate.on && flag(asked.on);
    if (!on) {
      settings.pick = { on: false };
      settings.extract = { on: false };
      return;
    }
    const extract = part('extract');
    const tune = part('tune');
    const extracting = flag(extract.on);
    const blankValue = v => v === undefined || v === null || String(v).trim() === '';
    const window = (given, name) => {
      const min = need(given.minDiameterA, 20, 1000, `${name}smallest diameter`);
      const max = need(given.maxDiameterA, 20, 1000, `${name}largest diameter`);
      if (min !== null && max !== null && !(min < max)) say(`${name}The smallest diameter must be below the largest.`);
      return { minDiameterA: min, maxDiameterA: max };
    };
    settings.pick = { on: true, elliptical: flag(asked.elliptical) };
    if (flag(tune.on)) {
      if (!settings.queue) say('To tune the diameter the jobs must be queued.');
      const given = (Array.isArray(tune.windows) && tune.windows.length ? tune.windows
        : picking.TUNE_WINDOWS.map(([a, b]) => ({ minDiameterA: a, maxDiameterA: b })))
        .filter(w => w && !(blankValue(w.minDiameterA) && blankValue(w.maxDiameterA)));
      if (given.length < 2 || given.length > 3) say('Tuning tries two or three diameter windows.');
      settings.pick.tune = {
        micrographs: need(blankValue(tune.micrographs) ? picking.TUNE_MICROGRAPHS : tune.micrographs, 20, 5000,
          'Micrographs to tune on', { whole: true }),
        windows: given.slice(0, 3).map((w, i) => window(w, `Window ${i + 1}: `))
      };
      settings.extract = extracting ? { on: true, gpus } : { on: false, gpus };
      return;
    }
    Object.assign(settings.pick, window(asked, ''));
    if (!extracting) {
      settings.extract = { on: false };
      return;
    }
    const maxD = settings.pick.maxDiameterA;
    const pixel = imported.psize_A && picking.micrographPixel(imported.psize_A, facts.eer ? imported.eer_upsamp_factor : 1);
    if (!maxD || !pixel) return;
    const boxPx = blankValue(extract.boxPx) ? picking.boxFor(maxD, pixel)
      : need(extract.boxPx, picking.MIN_BOX, picking.MAX_BOX, 'Box size', { whole: true });
    if (boxPx === null) return;
    if (boxPx % 2) say('The box size must be even.');
    if (boxPx * pixel < maxD) say('The box is smaller than the largest particle.');
    const cropPx = blankValue(extract.fourierCropPx) ? picking.cropFor(boxPx, pixel)
      : need(extract.fourierCropPx, picking.MIN_CROP, boxPx, 'Fourier crop', { whole: true });
    if (cropPx !== null && cropPx % 2) say('The Fourier crop must be even.');
    settings.extract = { on: true, gpus, boxPx, cropPx: cropPx === boxPx ? null : cropPx };
  }
}

// who is e-mailed when the export ends: { users: [{ id, name }], emails: [] }.
// A person is any active MFF account with an e-mail address, whatever its
// account_type; an address, a plain one
function readNotify(given, accounts, say) {
  const data = given && typeof given === 'object' ? given : {};
  const wanted = Array.isArray(data.users) ? data.users : [];
  const typed = Array.isArray(data.emails) ? data.emails : [];
  if (wanted.length > MAX_NOTIFY_PEOPLE) say(`E-mail at most ${MAX_NOTIFY_PEOPLE} people when the export ends.`);
  if (typed.length > MAX_NOTIFY_ADDRESSES) say(`E-mail at most ${MAX_NOTIFY_ADDRESSES} addresses when the export ends.`);
  const users = [];
  for (const id of wanted.slice(0, MAX_NOTIFY_PEOPLE)) {
    const account = accounts.find(a => Number(a.id) === Number(id));
    const active = account && !account.registration_pending && account.status !== 'inactive';
    const email = active && typeof account.email === 'string' ? account.email.trim() : '';
    if (!active) say('Someone chosen to be e-mailed is not an active MFF account any more. Choose again.');
    else if (!ADDRESS.test(email)) {
      const name = [account.first_name, account.last_name].filter(Boolean).join(' ') || account.username;
      say(`${name} has no e-mail address in MFF, so cannot be e-mailed.`);
    } else if (!users.some(u => u.id === Number(account.id))) {
      users.push({ id: Number(account.id), name: [account.first_name, account.last_name].filter(Boolean).join(' ') || account.username });
    }
  }
  const emails = [];
  for (const text of typed.slice(0, MAX_NOTIFY_ADDRESSES)) {
    const address = typeof text === 'string' ? text.trim() : '';
    if (!ADDRESS.test(address)) say(`"${String(text).slice(0, 80)}" is not an e-mail address.`);
    else if (!emails.some(e => e.toLowerCase() === address.toLowerCase())) emails.push(address);
  }
  // the rows unticked in the list of who gets the e-mail (mail.js, offOf)
  const off = [...new Set((Array.isArray(data.off) ? data.off : [])
    .filter(k => typeof k === 'string' && k.length > 0 && k.length <= 254).map(k => k.toLowerCase()))].slice(0, MAX_NOTIFY_OFF);
  return { users, emails, off };
}

// the settings of each job that is to be made: [{ key, type, label, inputs:
// [{ slot, of, output }], params, unset }]. `of` is the key of the job that feeds
// an input. `unset` names settings that must be left at nothing: a project's own
// defaults could otherwise fill them in
//   files   { pattern, gain, defect } as full paths, '' for none
//   chosen  the window the tries chose, where the diameter is tuned: without it
//           the final pick and extraction are not part of the plan yet
function jobPlan(settings, files, chosen = null) {
  const imported = settings.import;
  const params = {
    blob_paths: files.pattern,
    psize_A: imported.psize_A,
    accel_kv: imported.accel_kv,
    cs_mm: imported.cs_mm,
    total_dose_e_per_A2: imported.total_dose_e_per_A2,
    gainref_flip_x: imported.gainref_flip_x,
    gainref_flip_y: imported.gainref_flip_y,
    gainref_rotate_num: imported.gainref_rotate_num,
    phase_plate_data: imported.phase_plate_data,
    skip_header_check: true
  };
  const unset = [];
  if (files.gain) params.gainref_path = files.gain;
  else unset.push('gainref_path');
  if (imported.defect && files.defect) params.defect_path = files.defect;
  else unset.push('defect_path');
  if (extensionOf(files.pattern) === 'eer') {
    params.eer_num_fractions = imported.eer_num_fractions;
    params.eer_upsamp_factor = imported.eer_upsamp_factor;
  }
  const jobs = [{ ...STEPS[0], params, unset }];
  const trialled = (values, trial) => (trial ? { params: { ...values, random_num: trial }, unset: [] }
    : { params: values, unset: ['random_num'] });
  if (settings.motion.on) jobs.push({ ...STEPS[1], ...trialled({ compute_num_gpus: settings.motion.gpus }, settings.motion.trial) });
  if (settings.ctf.on) {
    jobs.push({ ...STEPS[2],
      ...trialled({ compute_num_gpus: settings.ctf.gpus, amp_contrast: settings.ctf.amp_contrast }, settings.ctf.trial) });
  }
  if (settings.curate.on) {
    // an export recorded before the cut-off was always there has none: it gets the default too
    const cut = settings.curate.ctfFitMax || DEFAULT_CTF_FIT_MAX;
    jobs.push({ ...STEPS[3], params: { [CTF_FIT]: `0,${cut}` }, unset: OTHER_LIMITS });
  }
  const step = key => STEPS.find(s => s.key === key);
  // exports made before the Denoiser and Junk Detector (0.1.77) hold neither
  const denoise = !!(settings.denoise && settings.denoise.on);
  const junk = !!(settings.junk && settings.junk.on);
  if (denoise) jobs.push({ ...step('denoise'), params: {}, unset: [] });
  if (junk) {
    jobs.push({ ...step('junk'), from: denoise ? 'exposures' : 'exposures_accepted', params: {}, unset: [] });
  }
  // each of these takes its one input from the one before
  const chain = jobs.map(({ input, from, ...job }, i) => ({
    ...job, inputs: input ? [{ slot: input, of: jobs[i - 1].key, output: from }] : []
  }));
  if (!(settings.pick && settings.pick.on && settings.curate.on)) return chain;
  return [...chain, ...pickingJobs(settings, { denoise, junk }, chosen)];
}

function pickingJobs(settings, { denoise, junk }, chosen) {
  const { pick, extract } = settings;
  // picked on the denoised micrographs where there are any, with the junk mask
  const micrographs = junk ? { of: 'junk', output: 'exposures' }
    : (denoise ? { of: 'denoise', output: 'exposures' } : { of: 'curate', output: 'exposures_accepted' });
  const pixel = picking.micrographPixel(settings.import.psize_A,
    settings.import.eer_upsamp_factor || 1);
  const pickJob = (step, window, from) => ({
    ...step,
    inputs: [{ slot: 'micrographs', ...from }],
    params: {
      diameter: window.minDiameterA, diameter_max: window.maxDiameterA, use_ellipse: !!pick.elliptical,
      use_denoised: denoise, use_junk_masks: junk
    },
    unset: []
  });
  // extraction is from the motion-corrected micrographs the picker passes on
  const extractJob = (step, from, boxPx, cropPx) => ({
    ...step,
    inputs: [{ slot: 'micrographs', of: from, output: 'micrographs' }, { slot: 'particles', of: from, output: 'particles' }],
    params: { box_size_pix: boxPx, ...(cropPx ? { bin_size_pix: cropPx } : {}), compute_num_gpus: extract.gpus },
    unset: cropPx ? [] : ['bin_size_pix']
  });
  const sized = window => {
    const boxPx = picking.boxFor(window.maxDiameterA, pixel);
    return [boxPx, picking.cropFor(boxPx, pixel)];
  };
  if (!pick.tune) {
    const jobs = [pickJob(PICK, pick, micrographs)];
    if (extract.on) jobs.push(extractJob(EXTRACT, PICK.key, extract.boxPx, extract.cropPx));
    return jobs;
  }
  const jobs = [{
    ...SUBSET,
    inputs: [{ slot: 'exposures_A', ...micrographs }],
    params: { set_operation: 'split', set_split_num: 1, set_split_size: pick.tune.micrographs, set_split_random: true },
    unset: []
  }];
  pick.tune.windows.forEach((window, i) => {
    const [a, b, c] = TRIES.map(t => ({ ...t, key: `${t.key}${i + 1}`, label: labelOf(`${t.key}${i + 1}`) }));
    jobs.push(pickJob(a, window, { of: SUBSET.key, output: 'split_0' }));
    jobs.push(extractJob(b, a.key, ...sized(window)));
    jobs.push({
      ...c, inputs: [{ slot: 'particles', of: b.key, output: 'particles' }],
      params: { class2D_K: picking.TUNE_CLASSES, compute_num_gpus: extract.gpus }, unset: []
    });
  });
  if (Number.isInteger(chosen) && pick.tune.windows[chosen]) {
    const window = pick.tune.windows[chosen];
    jobs.push(pickJob(PICK, window, micrographs));
    if (extract.on) jobs.push(extractJob(EXTRACT, PICK.key, ...sized(window)));
  }
  return jobs;
}

const same = (wanted, got) => (typeof wanted === 'number'
  ? typeof got === 'number' && Math.abs(got - wanted) <= 1e-9 * Math.max(1, Math.abs(wanted)) : got === wanted);

// how a job as cryoSPARC holds it differs from the plan, as sentences
function differences(planned, job) {
  const found = [];
  if (job.type !== planned.type) found.push(`it is a ${job.type} job`);
  if (job.buildErrors.length) found.push(`cryoSPARC reports: ${job.buildErrors.join('; ')}`);
  for (const [name, value] of Object.entries(planned.params)) {
    if (!same(value, job.params[name])) {
      found.push(`${name} is ${JSON.stringify(job.params[name] === undefined ? null : job.params[name])}, not ${JSON.stringify(value)}`);
    }
  }
  for (const name of planned.unset) {
    const got = job.params[name];
    if (got !== undefined && got !== null && got !== '') found.push(`${name} is ${JSON.stringify(got)}, but was to be left empty`);
  }
  return found;
}

// one line, and nothing about a person in it
const markerOf = (id, step) => `mff-export:${id} step:${step}`;
const hasMarker = (description, id, step) => String(description || '').split(/\r?\n/)
  .some(line => line.trim() === markerOf(id, step));

const two = n => String(n).padStart(2, '0');
const dayOf = ms => {
  const date = new Date(ms);
  return `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
};

// what is written into a new project, workspace or job
const descriptionOf = ({ marker, step, datasetPath, at }) =>
  `Raw data: ${datasetPath}\nExported from MFF on ${dayOf(at)}.\n${markerOf(marker, step)}`;

const jobTitle = (settings, step) => `${step.label}: ${settings.workspaceTitle}`.slice(0, 200);

// What the jobs of an export add up to.
//   jobs  [{ key, status }] in order; status is cryoSPARC's, or 'gone'
// state: built, queued, running, waiting (for a person), done, failed, gone (all
// of them), partial (some are gone, the others are live)
function stateOf(jobs) {
  if (!jobs.length) return { state: '', job: '' };
  const first = statuses => jobs.find(j => statuses.includes(j.status));
  const answer = (state, job) => ({ state, job: job ? job.key : '' });
  if (jobs.every(j => j.status === 'gone')) return answer('gone', jobs[0]);
  if (first(['gone'])) return answer('partial', first(['gone']));
  if (first(['failed', 'killed'])) return answer('failed', first(['failed', 'killed']));
  if (jobs.every(j => j.status === 'completed')) return answer('done');
  if (first(['waiting'])) return answer('waiting', first(['waiting']));
  if (first(['running', 'started', 'launched'])) return answer('running', first(['running', 'started', 'launched']));
  if (first(['queued'])) return answer('queued', first(['queued']));
  return answer('built', first(['building']));
}

// What the jobs say about sharing a new project: { due } once it is time, or
// { failed: job } when a job's end means MFF is not to share by itself.
//   jobs  [{ key, uid, status }], every job that was asked for, in order
function shareDue(jobs, curationAt = SHARE_CURATION_AT) {
  const failed = jobs.find(j => ['failed', 'killed', 'gone'].includes(j.status));
  if (failed) return { due: false, failed };
  if (!jobs.length || jobs.some(j => !j.uid)) return { due: false };
  const last = jobs[jobs.length - 1];
  const reached = last.status === 'completed' ||
    (curationAt === 'waiting' && last.key === 'curate' && last.status === 'waiting');
  return { due: reached && jobs.slice(0, -1).every(j => j.status === 'completed') };
}

// that moment in words
function shareMoment(jobs, curationAt = SHARE_CURATION_AT) {
  const key = jobs.length ? jobs[jobs.length - 1].key : null;
  const last = key ? { key, label: labelOf(key) } : null;
  if (!last) return 'when the last job is completed';
  return last.key === 'curate' && curationAt === 'waiting' ? `when ${last.label} waits for a person`
    : `when ${last.label} is completed`;
}

// nothing further is expected to change by itself
const settled = state => ['done', 'gone', 'built'].includes(state);

module.exports = {
  STEPS, readSettings, jobPlan, differences, markerOf, hasMarker, descriptionOf, jobTitle,
  stateOf, settled, dayOf, numberIn, shareDue, shareMoment, SHARE_CURATION_AT, readNotify, MAX_NOTIFY_PEOPLE, MAX_NOTIFY_ADDRESSES,
  sharePeopleOf, unsharedBy, firstAddress, ADDRESS, labelOf, tunePending, laterKeys
};
