// What the export's form is told about MFF's groups: each cryoSPARC project's
// group, which cryoSPARC users are members of which group, and the folders a new
// project could go in: the folders added on the cryoSPARC tab and those inside
// them, as they are now. The folder names the group (../cryosparc/groupLinks.js).
// Nothing is written anywhere.
const path = require('path');
const {
  namingRoots, rootOf, ownName, matchFolder, rowGroups, folderGroup, accountFinder
} = require('../cryosparc/groupLinks');

// how deep below an added folder places are looked for, how many folders are
// listed at most, how many at once, and for how long
const DEPTH = 3;
const MAX_LISTED = 200;
const MAX_PLACES = 500;
const AT_ONCE = 4;
const LOOK_MS = 25 * 1000;
// a folder holding one of these is a cryoSPARC project: nothing goes inside it
const JOB_FOLDER = /^J\d+$/;
// what cryoSPARC names a project's folder: also left out where it is not looked in
const PROJECT_NAME = /^CS-/;

const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

// The added folders and the folders below them that a new project could go in:
// not a project, and not inside one. Level by level, so that every added folder
// and what is directly in it comes before anything deeper. A folder that cannot
// be read is said, never passed over.
//   roots      the added folders that may be looked at
//   list(dir)  -> { ok, folders: [{ name, path }], truncated } or { ok: false,
//              reason, error } (coreApi.serverFolders.list)
//   projects   the folders of the projects cryoSPARC lists
// Resolves { places, children: { root: [places directly in it] }, problems:
// [{ path, why }] }.
async function placesUnder(roots, list, projects, { now = Date.now, log = console } = {}) {
  const taken = new Set(projects);
  const places = new Set(roots.filter(r => !taken.has(r)));
  const children = Object.fromEntries(roots.map(r => [r, []]));
  const problems = [];
  const said = (dir, why) => {
    problems.push({ path: dir, why });
    log.warn(`[cryoem] export folders: ${dir || 'the folder list'}: ${why}`);
  };
  const started = now();
  let listed = 0;
  let cut = '';
  const read = async dir => {
    try {
      const answer = await list(dir);
      if (answer && answer.ok) {
        if (answer.truncated) said(dir, 'It holds too many folders: not all of them are listed.');
        return answer.folders;
      }
      said(dir, (answer && (answer.error || answer.reason)) || 'It could not be read.');
    } catch (err) {
      said(dir, err.message || 'It could not be read.');
    }
    return null;
  };
  const readOne = each => read(each.dir);
  let level = list ? roots.map(dir => ({ dir, root: dir })) : [];
  for (let depth = 1; depth <= DEPTH && level.length; depth += 1) {
    const next = [];
    for (let at = 0; at < level.length && !cut; at += AT_ONCE) {
      if (listed >= MAX_LISTED) cut = 'There are too many folders to look into them all';
      else if (now() - started > LOOK_MS) cut = 'Looking through the folders took too long';
      if (cut) break;
      const batch = level.slice(at, at + Math.min(AT_ONCE, MAX_LISTED - listed));
      listed += batch.length;
      const answers = await Promise.all(batch.map(readOne));
      for (let i = 0; i < batch.length; i += 1) {
        const { dir, root } = batch[i];
        const found = answers[i];
        if (!found) continue;
        if (found.some(c => JOB_FOLDER.test(c.name))) {
          places.delete(dir);
          if (dir !== root) children[root] = children[root].filter(c => c !== dir);
          continue;
        }
        for (const child of found) {
          if (taken.has(child.path) || child.name.startsWith('.') || PROJECT_NAME.test(child.name)) continue;
          if (places.size >= MAX_PLACES) {
            cut = 'There are too many folders to offer them all';
            break;
          }
          places.add(child.path);
          if (dir === root) children[root].push(child.path);
          next.push({ dir: child.path, root });
        }
      }
    }
    if (cut) break;
    level = next;
  }
  if (cut) said('', `${cut}: some deeper ones are not listed. Use "Choose another folder" for those.`);
  // where projects are already, inside an added folder, is a place too
  for (const dir of projects) {
    const parent = path.posix.dirname(dir);
    if (rootOf(roots, parent) !== null && !taken.has(parent)) places.add(parent);
  }
  return { places: [...places].sort(natural), children, problems };
}

// The folders that stand for a group each, to be offered first: an added folder
// itself, or, for one that is not any group's own but holds folders that name
// groups, every folder directly in it
function groupFolders(roots, { places, children }, { groups, pis }) {
  const names = name => !!name && matchFolder(name, groups, pis).groupId !== null;
  const out = [];
  for (const root of roots) {
    const inside = children[root] || [];
    const perGroup = !names(ownName(root)) && inside.some(dir => names(path.posix.basename(dir)));
    out.push(...(perGroup ? inside : [root]));
  }
  return [...new Set(out)].filter(dir => places.includes(dir)).sort(natural);
}

// The lists of lookup.js with the groups added. No e-mail address stays in.
//   directory  coreDirectory()
//   hand       MFF's cryoSPARC folder rows with a group given by hand:
//              [{ path, groupId }]
//   added      the folders added on the cryoSPARC tab: [{ path, away }], away
//              saying why one cannot be looked at now, or ''
//   list       coreApi.serverFolders.list, or null
async function withGroups(lists, { directory, hand = [], added = [], home, list = null, log = console }) {
  const roots = namingRoots(home, added.map(f => f.path));
  const { groups, pis, users } = directory;
  const known = !directory.problem;
  const nameOf = id => (groups.find(g => Number(g.id) === id) || {}).group_name || '';
  const find = accountFinder(users);

  const people = lists.users.map(person => {
    const found = known ? find(person) : null;
    const active = found && found.user.status !== 'inactive' ? found.user : null;
    const member = group => !!active && (Number(active.group_id) === Number(group.id) ||
      (pis[group.id] || []).some(p => Number(p.user_id) === Number(active.id)));
    return {
      id: person.id,
      login: person.login,
      name: person.name,
      groups: groups.filter(member).map(g => Number(g.id))
    };
  });

  // the projects' rows with those given a group by hand: they count for their
  // neighbours too
  const rows = lists.projects.map(p => {
    const set = hand.find(h => h.path === p.dir);
    return { id: p.id, path: p.dir, groupId: set ? set.groupId : null };
  });
  for (const h of hand) {
    if (!rows.some(r => r.path === h.path)) rows.push({ id: `hand:${h.path}`, path: h.path, groupId: h.groupId });
  }
  const links = known ? rowGroups(rows, { roots, groups, pis }) : new Map();

  const projects = lists.projects.map(p => {
    const link = links.get(p.id) || { groupId: null, folder: null };
    return { ...p, folder: link.folder, groupId: link.groupId, groupName: link.groupId === null ? '' : nameOf(link.groupId) };
  });

  const looked = added.filter(f => !f.away).map(f => f.path).sort(natural);
  const found = await placesUnder(looked, list, lists.projects.map(p => p.dir), { log });
  const problems = [
    ...added.filter(f => f.away).map(f => ({ path: f.path, why: `Not looked at: ${f.away}.` })),
    ...(list || !looked.length ? [] : [{ path: '', why: 'This MFF-core cannot list folders.' }]),
    ...found.problems
  ];
  // what each folder offered means for the group
  const folderGroups = {};
  for (const dir of found.places) {
    const link = known ? folderGroup(dir, { roots, groups, pis, rows }) : { groupId: null, several: [], folder: null };
    folderGroups[dir] = {
      groupId: link.groupId,
      how: link.how || '',
      name: link.folder || '',
      several: (link.several || []).map(nameOf)
    };
  }

  return {
    ...lists,
    users: people,
    projects,
    groups: groups.map(g => ({ id: Number(g.id), name: g.group_name })),
    addedFolders: added.map(f => f.path).sort(natural),
    places: found.places,
    groupFolders: groupFolders(looked, found, { groups: known ? groups : [], pis }),
    folderGroups,
    folderProblems: problems,
    groupsProblem: directory.problem
  };
}

module.exports = { withGroups, placesUnder };
