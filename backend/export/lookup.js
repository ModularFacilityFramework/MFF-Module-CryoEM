// What the export's form offers from cryoSPARC: who MFF is signed in as, the
// lanes, the projects an export may go into (that account's own, attached ones),
// the people a project can be shared with, and whether read-only sharing is
// there. Reads only. Kept for a minute.
const { CryosparcError } = require('../cryosparc/client');
const { createWriter } = require('./client');
const { TESTED_VERSIONS } = require('./checks');

const KEEP_MS = 60 * 1000;

function createLookup({ clientFor = createWriter, now = Date.now } = {}) {
  let kept = null;

  async function ask(config) {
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
    const loginOf = id => (users.find(u => u.id === id) || { login: 'someone else' }).login;
    // an export goes only into a project that this account owns
    const projects = (await client.projectsOf(me.id)).filter(p => p.ownerId === me.id && !p.unusable).map(p => ({
      id: p.id,
      uid: p.uid,
      title: p.title,
      dir: p.dir,
      fullAccess: p.fullAccess.filter(id => id !== me.id).map(loginOf),
      readOnly: p.readOnly.map(loginOf)
    }));
    return {
      problem: '',
      me: { id: me.id, name: me.name },
      lanes,
      projects,
      users: users.filter(u => u.id !== me.id),
      readOnly: await client.hasReadOnlySharing()
    };
  }

  // { problem } or the lists. `fresh`: ask again whatever is kept
  return async function lookUp(config, { fresh = false } = {}) {
    if (!config.connection) return { problem: config.connectionProblem };
    const key = JSON.stringify([config.connection, config.exportAccount]);
    if (!fresh && kept && kept.key === key && now() - kept.at < KEEP_MS) return kept.answer;
    let answer;
    try {
      answer = await ask(config);
    } catch (err) {
      if (!(err instanceof CryosparcError)) throw err;
      return { problem: err.message };
    }
    if (!answer.problem) kept = { key, at: now(), answer };
    return answer;
  };
}

module.exports = { createLookup };
