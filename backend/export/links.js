// What the export's form is told about MFF's groups: each cryoSPARC project's
// group, which cryoSPARC users are members of which group, and the folders a new
// project could go in. The folder under the cryoSPARC folder names the group
// (../cryosparc/groupLinks.js). Nothing is written anywhere.
const path = require('path');
const {
  groupsRoot, groupFolderOf, rowGroups, folderGroup, accountFinder, checkSharing
} = require('../cryosparc/groupLinks');

// how deep below the cryoSPARC folder places are looked for, and how many
// folders are listed at most
const DEPTH = 3;
const MAX_LISTED = 200;
const MAX_PLACES = 500;
// a folder holding one of these is a cryoSPARC project: nothing goes inside it
const JOB_FOLDER = /^J\d+$/;
// what cryoSPARC names a project's folder: also left out where it is not looked in
const PROJECT_NAME = /^CS-/;

const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

// The folders below the cryoSPARC folder that a new project could go in: not a
// project, and not inside one.
//   list(dir)  -> { ok, folders: [{ name, path }] } (coreApi.serverFolders.list)
//   projects   the folders of the projects cryoSPARC lists
async function placesUnder(root, list, projects) {
  const taken = new Set(projects);
  const places = new Set();
  let listed = 0;
  let level = [root];
  const read = async dir => {
    listed += 1;
    try {
      const answer = await list(dir);
      return answer && answer.ok ? answer.folders : null;
    } catch (err) {
      return null;
    }
  };
  for (let depth = 1; list && depth <= DEPTH && level.length; depth += 1) {
    const next = [];
    for (const dir of level) {
      if (listed >= MAX_LISTED) break;
      const children = await read(dir);
      if (!children) continue;
      if (children.some(c => JOB_FOLDER.test(c.name))) {
        places.delete(dir);
        continue;
      }
      for (const child of children) {
        if (taken.has(child.path) || child.name.startsWith('.') || PROJECT_NAME.test(child.name) ||
          places.size >= MAX_PLACES) continue;
        places.add(child.path);
        next.push(child.path);
      }
    }
    level = next;
  }
  // where projects are already is a place too, listed or not
  for (const dir of projects) {
    const parent = path.posix.dirname(dir);
    if (groupFolderOf(root, dir) !== null && !taken.has(parent)) places.add(parent);
  }
  return [...places].sort(natural);
}

// The lists of lookup.js with the groups added. No e-mail address stays in.
//   directory  coreDirectory()
//   hand       MFF's cryoSPARC folder rows with a group given by hand:
//              [{ path, groupId }]
//   list       coreApi.serverFolders.list, or null
async function withGroups(lists, { directory, hand = [], home, list = null }) {
  const root = groupsRoot(home);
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
      account: found ? found.user.username : '',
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
  const links = known ? rowGroups(rows, { root, groups, pis }) : new Map();

  const byLogin = new Map(lists.users.map(u => [u.login, u]));
  const projects = lists.projects.map(p => {
    const link = links.get(p.id) || { groupId: null, folder: groupFolderOf(root, p.dir) };
    const shared = [
      ...p.fullAccess.map(login => ({ login, level: 'full' })),
      ...p.readOnly.map(login => ({ login, level: 'read' }))
    ].map(s => ({
      ...s,
      name: (byLogin.get(s.login) || {}).name || '',
      emails: (byLogin.get(s.login) || {}).emails || [],
      unknown: !byLogin.has(s.login)
    }));
    const checked = known && link.groupId !== null ? checkSharing(shared, link.groupId, directory, find) : [];
    return {
      ...p,
      folder: link.folder,
      groupId: link.groupId,
      groupName: link.groupId === null ? '' : nameOf(link.groupId),
      outside: checked.filter(c => c.result !== 'member').map(c => c.login)
    };
  });

  const places = await placesUnder(root, list, lists.projects.map(p => p.dir));
  // what each folder directly under the cryoSPARC folder means
  const folderGroups = {};
  const names = new Set([
    ...places.map(p => p.slice(root.length + 1).split('/')[0]),
    ...rows.map(r => groupFolderOf(root, r.path)).filter(Boolean)
  ]);
  for (const name of [...names].sort(natural)) {
    const link = known ? folderGroup(root, `${root}/${name}`, { groups, pis, rows })
      : { groupId: null, several: [] };
    folderGroups[name] = {
      groupId: link.groupId,
      how: link.how || '',
      several: (link.several || []).map(nameOf)
    };
  }

  return {
    ...lists,
    users: people,
    projects,
    groups: groups.map(g => ({ id: Number(g.id), name: g.group_name })),
    root,
    places,
    folderGroups,
    groupsProblem: directory.problem
  };
}

module.exports = { withGroups, placesUnder };
