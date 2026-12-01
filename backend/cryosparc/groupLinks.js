// Which MFF group a cryoSPARC project belongs to, and whether the people it is
// shared with are in that group. cryoSPARC projects are kept in folders of their
// research group, so the folder a project is in names its group. The folders
// read for names ("roots") are those added on the cryoSPARC tab, and the one that
// holds a folder per group. Pure functions: the caller reads core's groups, PIs
// and users, and the added folders.
const path = require('path');

// the folder that holds one folder per group, from the home folder
const GROUPS_ROOT = ['data', 'groups', 'cryosparc'];
const groupsRoot = home => path.posix.join(home, ...GROUPS_ROOT);

// words a group's name may have besides the name its folder carries
const FILLER = ['group', 'lab', 'labs', 'laboratory', 'team', 'the', 'dr', 'prof', 'professor'];

const plain = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const squeeze = value => plain(value).replace(/[^a-z0-9]/g, '');
const words = value => plain(value).split(/[^a-z0-9]+/).filter(w => w && !FILLER.includes(w));

// the folders whose folder names name groups
const namingRoots = (home, added = []) => [...new Set([groupsRoot(home), ...added])];

// the deepest of the roots that holds a folder, or is it; or null
const rootOf = (roots, dir) => roots.filter(r => dir === r || dir.startsWith(`${r}/`))
  .sort((a, b) => b.length - a.length)[0] || null;

// the first folder below the root on the way to a folder, or '' for the root
const topBelow = (root, dir) => (dir === root ? '' : dir.slice(root.length + 1).split('/')[0]);

// names that say what a folder holds, not whose it is
const GENERIC = ['cryosparc', 'cryosparcprojects', 'projects'];
const NEVER = ['home', 'data', 'local'];

// what the folder that cryoSPARC projects are kept in is called
const HOLDS_PROJECTS = ['cryosparc', 'cryosparcprojects'];

// The name a root goes by: its own, or, while it is only called "cryosparc",
// that of the folder above (<disc>/<lab>/cryosparc is <lab>'s). '' if none says
function ownName(root) {
  const parts = String(root).split('/').filter(Boolean);
  while (parts.length && GENERIC.includes(squeeze(parts[parts.length - 1]))) parts.pop();
  const name = parts.length > 1 ? parts[parts.length - 1] : '';
  return NEVER.includes(squeeze(name)) ? '' : name;
}

// the ways a folder's name can name a group, the surest first
const WAYS = [
  // the group's own name
  ['name', (folder, group) => squeeze(group.group_name) === folder],
  // the group's name without words such as "lab", or one word of it
  ['name', (folder, group) => {
    const own = words(group.group_name);
    return own.join('') === folder || own.includes(folder);
  }],
  // the last name of one of its PIs
  ['pi', (folder, group, pis) => (pis[group.id] || []).some(p => squeeze(p.last_name) === folder)]
];

// The group a folder's name names: { groupId, how } with how 'name' or 'pi';
// { groupId: null, several: [ids] } when it could be more than one; else
// { groupId: null }. Groups in use are tried first, in every way: an archived
// one names a folder only when no group in use does.
//   groups  coreApi.listGroups()      pis  coreApi.listGroupPis()
function matchFolder(name, groups, pis = {}) {
  const folder = squeeze(name);
  if (!folder) return { groupId: null };
  for (const set of [groups.filter(g => !g.archived_at), groups.filter(g => g.archived_at)]) {
    for (const [how, fits] of WAYS) {
      const found = set.filter(g => fits(folder, g, pis));
      if (found.length === 1) return { groupId: Number(found[0].id), how };
      if (found.length > 1) return { groupId: null, several: found.map(g => Number(g.id)) };
    }
  }
  return { groupId: null };
}

// For each row ({ id, path, groupId: the group given by hand or null }), what
// its group is. A row is in the unit of the first folder below its root on the
// way to it, or, with none between them, in the root's own. In this order:
//   1. that first folder's name names a group ('name' | 'pi');
//   2. the row's own group, given by hand ('hand');
//   3. every row of the unit given a group by hand has the same ('neighbours');
//   4. the root's own name names a group ('above').
// A choice by hand changes nothing in 1; it counts over 4. Each result:
//   folder    the folder the group is taken from, or the one that names none,
//             or null outside the roots
//   unit      the unit's path, or null
//   groupId   the group, or null
//   several   the groups the name could mean
//   handGroupId  what was given by hand, also when the folder says otherwise
function rowGroups(rows, { roots, groups, pis = {} }) {
  const where = new Map(rows.map(r => {
    const dir = typeof r.path === 'string' ? path.posix.dirname(r.path) : '';
    const root = rootOf(roots, dir);
    if (root === null) return [r.id, { root: null, top: '', unit: null }];
    const top = topBelow(root, dir);
    return [r.id, { root, top, unit: top ? `${root}/${top}` : root }];
  }));
  const byHand = new Map();
  for (const r of rows) {
    const { unit } = where.get(r.id);
    if (unit === null || r.groupId === null) continue;
    if (!byHand.has(unit)) byHand.set(unit, new Set());
    byHand.get(unit).add(r.groupId);
  }
  const matches = new Map();
  const match = name => {
    if (!matches.has(name)) matches.set(name, matchFolder(name, groups, pis));
    return matches.get(name);
  };
  return new Map(rows.map(r => {
    const { root, top, unit } = where.get(r.id);
    const own = root === null ? '' : ownName(root);
    const first = top ? match(top) : { groupId: null };
    const above = own ? match(own) : { groupId: null };
    const several = first.several || (top ? [] : above.several || []);
    const base = { unit, several, handGroupId: r.groupId };
    const named = top || own || null;
    if (first.groupId !== null) return [r.id, { ...base, folder: top, groupId: first.groupId, how: first.how }];
    if (r.groupId !== null) return [r.id, { ...base, folder: named, groupId: r.groupId, how: 'hand' }];
    const others = unit === null ? null : byHand.get(unit);
    if (others && others.size === 1) {
      return [r.id, { ...base, folder: path.posix.basename(unit), groupId: [...others][0], how: 'neighbours' }];
    }
    if (above.groupId !== null) {
      return [r.id, { ...base, several: [], folder: own, groupId: above.groupId, how: 'above' }];
    }
    return [r.id, { ...base, folder: named, groupId: null, how: '' }];
  }));
}

// The group folder that holds each project folder, worked out from the paths
// alone: nothing is looked at on any disc. In the first folder called
// "cryosparc" on the way to a project:
//   - if that folder holds a folder per group (it is the one at groupsRoot, or
//     it is named for no group itself and folders in it are named for groups),
//     the group folder is the one directly in it;
//   - else it is one group's own (<...>/<group>/cryosparc).
// The project must be below the group folder.
//   projects  the project folders' paths
// Returns { folders: [{ path, root }] without doubles, root being the
// "cryosparc" folder it was found by; none: [the projects with no such folder] }
function projectGroupFolders(home, projects, { groups, pis = {} }) {
  const names = name => !!name && matchFolder(name, groups, pis).groupId !== null;
  const found = [];
  const none = [];
  for (const dir of new Set(projects)) {
    if (typeof dir !== 'string' || !dir.startsWith(`${home}/`)) continue;
    const parts = dir.split('/');
    const at = parts.findIndex((part, i) => i > 1 && i < parts.length - 1 && HOLDS_PROJECTS.includes(squeeze(part)));
    if (at < 0) none.push(dir);
    else found.push({ dir, root: parts.slice(0, at + 1).join('/'), below: parts.slice(at + 1) });
  }
  const perGroup = new Set([
    groupsRoot(home),
    ...found.filter(f => !names(ownName(f.root)) && names(f.below[0])).map(f => f.root)
  ]);
  const folders = new Map();
  for (const { dir, root, below } of found) {
    if (!perGroup.has(root)) folders.set(root, root);
    else if (below.length > 1) folders.set(`${root}/${below[0]}`, root);
    else none.push(dir);
  }
  return { folders: [...folders].map(([folder, root]) => ({ path: folder, root })), none: none.sort() };
}

// the group of a folder a new project would go in, the same way
function folderGroup(dir, { roots, groups, pis = {}, rows = [] }) {
  const probe = { id: 'probe', path: `${dir}/a-new-project`, groupId: null };
  return rowGroups([...rows.filter(r => r.id !== 'probe'), probe], { roots, groups, pis }).get('probe');
}

// Finds the MFF account of a cryoSPARC user: the same user name first, else an
// e-mail address both have. Never a guess from names; two that fit are none.
function accountFinder(users) {
  const real = users.filter(u => !u.registration_pending);
  const index = key => {
    const map = new Map();
    for (const user of real) {
      const value = plain(user[key]).trim();
      if (!value) continue;
      map.set(value, map.has(value) ? null : user);
    }
    return map;
  };
  const byName = index('username');
  const byMail = index('email');
  return person => {
    const named = byName.get(plain(person.login).trim());
    if (named) return { user: named, by: 'username' };
    const found = [...new Set((person.emails || []).map(e => byMail.get(plain(e).trim())).filter(Boolean))];
    return found.length === 1 ? { user: found[0], by: 'email' } : null;
  };
}

// whether an MFF user is in a group: it is their group, or they are one of its PIs
const inGroup = (user, groupId, pis) => Number(user.group_id) === groupId ||
  (pis[groupId] || []).some(p => Number(p.user_id) === Number(user.id));

const fullName = user => [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username;

// What is to be said of each cryoSPARC user a project is shared with.
//   shared  [{ login, name, emails, level }], MFF's own account left out
//   groupId the project's group, or null
// Each comes back without e-mail addresses, with `result`:
//   'member'       in the project's group
//   'not_member'   an MFF account that is not in it
//   'no_account'   no MFF account could be matched
//   'no_group'     there is no group to check against
function checkSharing(shared, groupId, { users, groups, pis = {} }, find = accountFinder(users)) {
  const nameOf = id => (groups.find(g => Number(g.id) === Number(id)) || {}).group_name || '';
  return shared.map(person => {
    const found = person.unknown ? null : find(person);
    const out = {
      login: person.login,
      name: person.name,
      level: person.level,
      // cryoSPARC gave no user for the entry
      unknown: !!person.unknown,
      account: found ? `${fullName(found.user)} (${found.user.username})` : '',
      matchedBy: found ? found.by : '',
      theirGroup: found && found.user.group_id !== null && found.user.group_id !== undefined
        ? nameOf(found.user.group_id) : '',
      inactive: !!found && found.user.status === 'inactive'
    };
    let result = 'no_group';
    if (!found) result = 'no_account';
    else if (groupId !== null) result = inGroup(found.user, groupId, pis) ? 'member' : 'not_member';
    return { ...out, result };
  });
}

// the cryoSPARC users who are members of a group in MFF: who an export proposes
// to share with. Disabled MFF accounts are left out
//   people  cryoSPARC's users [{ id, login, name, emails }]
function groupMembers(people, groupId, { users, pis = {} }, find = accountFinder(users)) {
  if (groupId === null) return [];
  return people.filter(person => {
    const found = find(person);
    return !!found && found.user.status !== 'inactive' && inGroup(found.user, groupId, pis);
  });
}

module.exports = {
  groupsRoot, namingRoots, rootOf, ownName, matchFolder, rowGroups, projectGroupFolders, folderGroup, accountFinder,
  checkSharing, groupMembers
};
