// Which MFF group a cryoSPARC project belongs to, and whether the people it is
// shared with are in that group. cryoSPARC projects are kept in one folder per
// research group, so the folder a project is in names its group. Pure functions:
// the caller reads core's groups, PIs and users.
const path = require('path');

// the folder that holds one folder per group, from the home folder
const GROUPS_ROOT = ['data', 'groups', 'cryosparc'];
const groupsRoot = home => path.posix.join(home, ...GROUPS_ROOT);

// words a group's name may have besides the name its folder carries
const FILLER = ['group', 'lab', 'labs', 'laboratory', 'team', 'the', 'dr', 'prof', 'professor'];

const plain = value => String(value || '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const squeeze = value => plain(value).replace(/[^a-z0-9]/g, '');
const words = value => plain(value).split(/[^a-z0-9]+/).filter(w => w && !FILLER.includes(w));

// The group folder a project folder is in: the first folder below the root, or
// null. The project must be below that folder, not be it.
function groupFolderOf(root, dir) {
  if (typeof dir !== 'string' || !dir.startsWith(`${root}/`)) return null;
  const parts = dir.slice(root.length + 1).split('/').filter(Boolean);
  return parts.length > 1 ? parts[0] : null;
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
// its group is and where that comes from:
//   folder    the group folder's name, or null outside the root
//   groupId   the group, or null
//   how       'name' | 'pi' (the folder names it), 'hand' (given by hand),
//             'neighbours' (every hand-given project in the same folder has it),
//             or ''
//   several   the groups the folder's name could mean
//   handGroupId  what was given by hand, also when the folder says otherwise
function rowGroups(rows, { root, groups, pis = {} }) {
  const folders = new Map(rows.map(r => [r.id, groupFolderOf(root, r.path)]));
  const byHand = new Map();
  for (const r of rows) {
    const folder = folders.get(r.id);
    if (folder === null || r.groupId === null) continue;
    if (!byHand.has(folder)) byHand.set(folder, new Set());
    byHand.get(folder).add(r.groupId);
  }
  const matches = new Map();
  const match = folder => {
    if (!matches.has(folder)) matches.set(folder, matchFolder(folder, groups, pis));
    return matches.get(folder);
  };
  return new Map(rows.map(r => {
    const folder = folders.get(r.id);
    const found = folder === null ? { groupId: null } : match(folder);
    const base = { folder, several: found.several || [], handGroupId: r.groupId };
    if (found.groupId !== null) return [r.id, { ...base, groupId: found.groupId, how: found.how }];
    if (r.groupId !== null) return [r.id, { ...base, groupId: r.groupId, how: 'hand' }];
    const others = folder === null ? null : byHand.get(folder);
    if (others && others.size === 1) return [r.id, { ...base, groupId: [...others][0], how: 'neighbours' }];
    return [r.id, { ...base, groupId: null, how: '' }];
  }));
}

// the group of a folder a new project would go in (the group folder itself, or
// anything below it), the same way
function folderGroup(root, dir, { groups, pis = {}, rows = [] }) {
  const probe = { id: 'probe', path: `${dir}/a-new-project`, groupId: null };
  return rowGroups([...rows.filter(r => r.id !== 'probe'), probe], { root, groups, pis }).get('probe');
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
  groupsRoot, groupFolderOf, matchFolder, rowGroups, folderGroup, accountFinder, checkSharing, groupMembers
};
