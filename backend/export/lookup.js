// What the export's form offers from cryoSPARC: who MFF is signed in as, the
// lanes, the projects an export may go into (that account's own, attached ones),
// the people a project can be shared with, and whether read-only sharing is
// there. Reads only. Kept for a minute.
const { CryosparcError } = require('../cryosparc/client');
const { createWriter } = require('./client');
const { TESTED_VERSIONS } = require('./checks');

const KEEP_MS = 60 * 1000;
// the projects of earlier exports that are looked at one by one
const MAX_WATCHED = 30;

function createLookup({ clientFor = createWriter, now = Date.now } = {}) {
  let kept = null;

  async function ask(config, watch) {
    const client = clientFor(config.connection);
    const version = await client.version();
    if (!TESTED_VERSIONS.includes(version)) {
      return {
        problem: `cryoSPARC reports version ${version}. The export was worked out on ${TESTED_VERSIONS.join(', ')} ` +
          'only, so MFF did not sign in.'
      };
    }
    await client.signIn();
    const me = await client.me();
    if (!me.admin || !me.id) return { problem: `MFF is signed in as "${me.name}", which is not a cryoSPARC administrator.` };
    if (config.exportAccount && me.name !== config.exportAccount) {
      return { problem: `MFF is signed in as "${me.name}", but exports are to belong to "${config.exportAccount}".` };
    }
    const lanes = [...new Set((await client.targets()).filter(t => t.cluster && t.asCreator).map(t => t.lane))];
    const users = await client.users();
    // an export goes only into a project that this account owns
    const userOf = id => users.find(u => u.id === id) || { id, login: '', name: '' };
    const projects = (await client.projectsOf(me.id)).filter(p => p.ownerId === me.id && !p.unusable).map(p => ({
      id: p.id,
      uid: p.uid,
      title: p.title,
      dir: p.dir,
      // who has access now, as cryoSPARC says (the owner, MFF's own account, is not listed)
      shared: [
        ...p.fullAccess.filter(id => id !== me.id).map(id => ({ userId: id, login: userOf(id).login, name: userOf(id).name, level: 'full' })),
        ...p.readOnly.filter(id => id !== me.id && !p.fullAccess.includes(id))
          .map(id => ({ userId: id, login: userOf(id).login, name: userOf(id).name, level: 'read' }))
      ]
    }));
    // projects an export made that are not among those listed now: what cryoSPARC says of each
    const listed = new Set(projects.map(p => p.uid));
    const others = [];
    for (const uid of [...new Set(watch)].filter(u => !listed.has(u)).slice(0, MAX_WATCHED)) {
      const found = await client.project(uid);
      if (!found) others.push({ uid, title: '', dir: '', state: 'deleted' });
      else {
        const state = found.removed || (found.ownerId !== me.id ? 'owned by someone else'
          : (found.unusable ? found.unusable.replace(/^it is /, '') : 'not offered'));
        others.push({ uid: found.uid, title: found.title, dir: found.dir, state });
      }
    }
    return {
      problem: '',
      me: { id: me.id, name: me.name },
      lanes,
      projects,
      others,
      users: users.filter(u => u.id !== me.id),
      readOnly: await client.hasReadOnlySharing()
    };
  }

  // { problem } or the lists. `fresh`: ask again whatever is kept. `watch`: the
  // uids of projects earlier exports made; those not listed come back in `others`
  // with what cryoSPARC says of them
  return async function lookUp(config, { fresh = false, watch = [] } = {}) {
    if (!config.connection) return { problem: config.connectionProblem };
    const key = JSON.stringify([config.connection, config.exportAccount]);
    if (!fresh && kept && kept.key === key && now() - kept.at < KEEP_MS) return kept.answer;
    let answer;
    try {
      answer = await ask(config, watch);
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      return { problem: err.message };
    }
    if (!answer.problem) kept = { key, at: now(), answer };
    return answer;
  };
}

const NOT_FOUND = 'Your username could not be found on cryoSPARC';

// An export and its cryoSPARC jobs belong to the person who asks for them, and
// cryoSPARC runs a job as whoever made it. MFF can make them only as the account
// it signs in with, so the person must be that account: '' if they are, else why
// nothing can be made for them. A person is the cryoSPARC user of their own user
// name; with no user of that name, of their e-mail address
//   user         req.user            lists  what lookUp() answered
//   signInEmail  the address MFF signs in to cryoSPARC with
function ownerProblem(user, lists, signInEmail) {
  const plain = value => String(value || '').trim().toLowerCase();
  const named = plain(user && user.username);
  const mail = plain(user && user.email);
  const others = lists.users;
  const notSignedIn = `MFF has no cryoSPARC sign-in for ${user && user.username}, so it cannot make jobs as you.`;
  if (named && named === plain(lists.me.name)) return '';
  if (named && others.some(u => plain(u.login) === named)) return notSignedIn;
  if (mail && mail === plain(signInEmail)) return '';
  if (mail && others.some(u => (u.emails || []).some(e => plain(e) === mail))) return notSignedIn;
  return NOT_FOUND;
}

// The cryoSPARC user a person is, found as ownerProblem does: by user name, else
// by e-mail address. { id, signedIn } where signedIn says it is the account MFF
// itself signs in with (whose jobs are those MFF made for everybody); id '' if none
function cryosparcUserOf(user, lists, signInEmail) {
  const plain = value => String(value || '').trim().toLowerCase();
  const named = plain(user && user.username);
  const mail = plain(user && user.email);
  if (named && named === plain(lists.me.name)) return { id: lists.me.id, signedIn: true };
  const byName = named && lists.users.find(u => plain(u.login) === named);
  if (byName) return { id: byName.id, signedIn: false };
  if (mail && mail === plain(signInEmail)) return { id: lists.me.id, signedIn: true };
  const byMail = mail && lists.users.find(u => (u.emails || []).some(e => plain(e) === mail));
  return { id: byMail ? byMail.id : '', signedIn: false };
}

module.exports = { createLookup, ownerProblem, cryosparcUserOf, NOT_FOUND };
