// Every cryoSPARC project, classified for a person to check before anything is
// made of it: the datasets its import jobs used, its folder on the cryoSPARC
// tab, who has access, a proposed owner, and which MFF account each cryoSPARC
// user is. Nothing here changes anything, and nothing is decided: a match that
// is not exact is a proposal. Pure: it reads nothing itself.
//
// A dataset is found by the folder named right after the year in the import's
// path (.../<year>/<sample folder>/...), because data has moved between discs
// and the full path mostly no longer exists. Where no dataset has that name, the
// closest name with the same date at its end is proposed.
const path = require('path').posix;

const YEAR = /^\d{4}$/;
// "..._270226": the date a sample folder's name ends with
const DATE_END = /_(\d{6})$/;
// at most this many edits apart for a proposal: the names are short
const MAX_EDITS = 6;
const MAX_CHOICES = 5;

const plain = value => String(value || '').trim().toLowerCase();
// a name as it is compared: no spaces, small letters
const squashed = value => plain(value).replace(/\s+/g, '');

// the folder right after the first year in a path, or ''
function sampleFolderOf(value) {
  const parts = String(value || '').split('/').filter(Boolean);
  const at = parts.findIndex(p => YEAR.test(p));
  if (at < 0 || at + 1 >= parts.length) return '';
  const name = parts[at + 1];
  // a wildcard is not a folder's name
  return /[*?[]/.test(name) ? '' : name;
}

const dateOf = name => {
  const found = DATE_END.exec(squashed(name));
  return found ? found[1] : '';
};

// edits that turn one text into the other
function distance(a, b) {
  if (a === b) return 0;
  let before = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const now = [i];
    for (let j = 1; j <= b.length; j += 1) {
      now[j] = Math.min(before[j] + 1, now[j - 1] + 1, before[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    before = now;
  }
  return before[b.length];
}

// The datasets by the names they can be found under: the name recorded for each,
// and the folder after the year in its path
function datasetIndex(datasets) {
  const names = new Map();
  const add = (name, d) => {
    if (!name) return;
    if (!names.has(name)) names.set(name, []);
    if (!names.get(name).includes(d)) names.get(name).push(d);
  };
  for (const d of datasets) {
    if (d.loose) continue;
    add(d.name, d);
    add(sampleFolderOf(d.path), d);
    add(path.basename(String(d.path || '')), d);
  }
  return names;
}

const datasetShown = d => ({ id: d.id, name: d.name, path: d.path });

// What one import's folder name matches:
//   { match: 'exact' | 'proposal' | 'unclassified', dataset, choices, why }
function matchFolder(name, index) {
  if (!name) return { match: 'unclassified', dataset: null, choices: [], why: 'The path has no folder after a year.' };
  const exact = index.get(name) || [];
  if (exact.length === 1) return { match: 'exact', dataset: datasetShown(exact[0]), choices: [], why: '' };
  if (exact.length > 1) {
    return {
      match: 'proposal', dataset: null, choices: exact.slice(0, MAX_CHOICES).map(datasetShown),
      why: `${exact.length} datasets have this name.`
    };
  }
  const date = dateOf(name);
  const wanted = squashed(name);
  // the same name but for spaces and capitals, else the nearest with the same date
  const scored = [...index].filter(([other]) => squashed(other) === wanted || (date && dateOf(other) === date))
    .map(([other, list]) => ({ other, list, edits: distance(squashed(other), wanted) }))
    .filter(s => s.edits <= MAX_EDITS)
    .sort((a, b) => a.edits - b.edits || a.other.localeCompare(b.other));
  if (!scored.length) {
    return {
      match: 'unclassified', dataset: null, choices: [],
      why: date ? 'No dataset has this name or a close one with the same date.' : 'No dataset has this name.'
    };
  }
  const best = scored.filter(s => s.edits === scored[0].edits);
  const found = [...new Set(best.flatMap(s => s.list))];
  if (found.length === 1) {
    return {
      match: 'proposal', dataset: datasetShown(found[0]), choices: [],
      why: `The closest name: ${scored[0].edits} letter(s) apart.`
    };
  }
  return {
    match: 'proposal', dataset: null, choices: found.slice(0, MAX_CHOICES).map(datasetShown),
    why: `${found.length} names are equally close.`
  };
}

// The MFF account a cryoSPARC user is: the same user name, else the same e-mail
// address. { id, username, name, how } or null
function accountOf(csUser, accounts) {
  const login = plain(csUser.login);
  const byName = login && accounts.find(a => plain(a.username) === login);
  const mails = (csUser.emails || []).map(plain).filter(Boolean);
  const found = byName || accounts.find(a => a.email && mails.includes(plain(a.email)));
  if (!found) return null;
  return {
    id: found.id,
    username: found.username,
    name: [found.first_name, found.last_name].filter(Boolean).join(' ') || found.username,
    how: byName ? 'user name' : 'e-mail',
    ...(found.status && found.status !== 'active' ? { inactive: true } : {})
  };
}

const LEVEL_ORDER = { owner: 0, full: 1, read: 2 };

// Every project, classified.
//   projects  the export client's project records (all states)
//   imports   [{ project, uid, workspaces, type, path }] import jobs
//   users     cryoSPARC's users [{ id, login, name, emails }]
//   selfId    the cryoSPARC account MFF signs in with
//   datasets  the Raw data tab's datasets [{ id, name, path, loose }]
//   folders   the cryoSPARC tab's folders [{ id, path }]
//   accounts  core's listUsers()
function classify({ projects, imports, users, selfId, datasets, folders, accounts }) {
  const index = datasetIndex(datasets);
  const userOf = new Map(users.map(u => [u.id, u]));
  const mff = new Map(users.map(u => [u.id, accountOf(u, accounts)]));
  const folderAt = new Map(folders.map(f => [f.path, f]));
  const importsOf = new Map();
  for (const job of imports) {
    if (!importsOf.has(job.project)) importsOf.set(job.project, []);
    importsOf.get(job.project).push(job);
  }

  const person = (id, level) => {
    const user = userOf.get(id);
    return {
      csId: id,
      login: user ? user.login : '',
      name: user ? user.name : '',
      level,
      signIn: id === selfId,
      ...(user ? {} : { unknown: true }),
      mff: mff.get(id) || null
    };
  };

  const rows = projects.filter(p => p.removed !== 'deleted').map(p => {
    const levels = new Map();
    if (p.ownerId) levels.set(p.ownerId, 'owner');
    for (const id of p.fullAccess) if (!levels.has(id)) levels.set(id, 'full');
    for (const id of p.readOnly) if (!levels.has(id)) levels.set(id, 'read');
    const people = [...levels].map(([id, level]) => person(id, level))
      .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.login || a.csId).localeCompare(b.login || b.csId));
    const others = people.filter(x => !x.signIn);
    const jobs = (importsOf.get(p.uid) || []).map(job => {
      const folderName = sampleFolderOf(job.path);
      const found = job.path ? matchFolder(folderName, index)
        : { match: 'unclassified', dataset: null, choices: [], why: 'The job names no path.' };
      return { job: job.uid, workspaces: job.workspaces, type: job.type, path: job.path, folderName, ...found };
    }).sort((a, b) => Number(a.job.slice(1)) - Number(b.job.slice(1)));
    const used = new Map();
    for (const j of jobs) {
      for (const d of j.dataset ? [j.dataset] : j.choices) {
        const kind = j.dataset && j.match === 'exact' ? 'exact' : 'proposal';
        const known = used.get(d.id);
        if (!known || (known.match === 'proposal' && kind === 'exact')) used.set(d.id, { ...d, match: kind });
      }
    }
    let classification = 'unclassified';
    if (jobs.length && jobs.every(j => j.match === 'exact')) classification = 'classified';
    else if (jobs.some(j => j.match !== 'unclassified')) classification = 'proposal';
    const folder = folderAt.get(p.dir) || null;
    return {
      uid: p.uid,
      title: p.title,
      dir: p.dir,
      state: p.removed || (p.archived ? 'archived' : 'attached'),
      createdAt: p.createdAt || '',
      folder: folder ? { id: folder.id, path: folder.path } : null,
      imports: jobs,
      datasets: [...used.values()],
      classification,
      people,
      proposedOwner: others.length === 1 ? others[0] : null,
      ownerWhy: others.length === 1 ? '' : (others.length ? `To decide: ${others.length} people have access.`
        : 'To decide: nobody but MFF\'s own account has access.')
    };
  }).sort((a, b) => Number(a.uid.slice(1)) - Number(b.uid.slice(1)));

  const accountsShown = users.map(u => ({ csId: u.id, login: u.login, name: u.name, signIn: u.id === selfId, mff: mff.get(u.id) || null }))
    .sort((a, b) => a.login.localeCompare(b.login));
  return { projects: rows, accounts: accountsShown };
}

// Who sees what: everything, or only projects the person has access to
//   viewer  { all: true } or { csId } ('' when the person is no cryoSPARC user)
function visibleTo(result, viewer) {
  if (viewer.all) return result;
  const projects = viewer.csId ? result.projects.filter(p => p.people.some(x => x.csId === viewer.csId)) : [];
  const seen = new Set(projects.flatMap(p => p.people.map(x => x.csId)));
  return { projects, accounts: result.accounts.filter(a => seen.has(a.csId)) };
}

// An MFF account as shown, by its id; one no longer in MFF is still shown by its id
function accountById(id, accounts, how) {
  const found = accounts.find(a => Number(a.id) === Number(id));
  if (!found) return { id, username: '', name: `account ${id}`, how, missing: true };
  return {
    id: found.id,
    username: found.username,
    name: [found.first_name, found.last_name].filter(Boolean).join(' ') || found.username,
    how,
    ...(found.status && found.status !== 'active' ? { inactive: true } : {})
  };
}

// The corrections made by hand put over what classify() found. What was found
// stays next to them: autoMff, autoDatasets, autoOwner.
//   fixes     { projects: Map uid -> row, accounts: Map csId -> row } (./fixes.js)
//   datasets  the Raw data tab's datasets; accounts  core's listUsers()
function applyFixes(result, fixes, { datasets, accounts }) {
  const datasetAt = new Map(datasets.map(d => [Number(d.id), d]));
  const withAccount = x => {
    const fix = fixes.accounts.get(x.csId);
    if (!fix) return { ...x, autoMff: x.mff, mffFix: null };
    return {
      ...x,
      autoMff: x.mff,
      mff: fix.mffUserId === null ? null : accountById(fix.mffUserId, accounts, 'set by hand'),
      mffFix: { none: fix.mffUserId === null, updatedAt: fix.updatedAt, updatedByName: fix.updatedByName }
    };
  };
  const projects = result.projects.map(p => {
    const fix = fixes.projects.get(p.uid) || null;
    const people = p.people.map(withAccount);
    const proposedOwner = p.proposedOwner ? people.find(x => x.csId === p.proposedOwner.csId) : null;
    const autoOwner = proposedOwner && proposedOwner.mff ? { ...proposedOwner.mff, how: 'proposed' } : null;
    const fixedDatasets = fix && fix.datasetIds !== null;
    const fixedOwner = fix && fix.ownerUserId !== null;
    return {
      ...p,
      people,
      proposedOwner,
      autoDatasets: p.datasets,
      datasets: fixedDatasets
        ? fix.datasetIds.map(id => {
          const d = datasetAt.get(Number(id));
          return d ? { id: d.id, name: d.name, path: d.path, match: 'set by hand' }
            : { id, name: `dataset ${id}`, path: '', match: 'set by hand', missing: true };
        })
        : p.datasets,
      autoOwner,
      owner: fixedOwner ? accountById(fix.ownerUserId, accounts, 'set by hand') : autoOwner,
      validated: fix && fix.validatedAt ? { at: fix.validatedAt, byName: fix.validatedByName } : null,
      mffProject: fix && fix.projectName
        ? { name: fix.projectName, at: fix.projectNameAt, byName: fix.projectNameByName, projectId: fix.mffProjectId || null } : null,
      fix: fix ? { datasets: !!fixedDatasets, owner: !!fixedOwner, updatedAt: fix.updatedAt, updatedByName: fix.updatedByName } : null
    };
  });
  return { projects, accounts: result.accounts.map(withAccount) };
}

module.exports = { classify, visibleTo, applyFixes, sampleFolderOf, matchFolder, datasetIndex, accountOf, distance };
