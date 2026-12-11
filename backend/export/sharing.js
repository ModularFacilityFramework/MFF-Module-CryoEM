// Sharing a new project: not when it is made, but once the export's last job is
// finished (plan.js says when). What waits to be shared is in the database
// (cryoem_cs_export_shares, and the people in the export's request), so a
// restart loses nothing; runs.js looks every minute. If a job fails, is killed
// or is gone, MFF does not share by itself: a person can, with "Share now".
// Sharing only ever adds access, and a call whose answer was lost is never sent
// again by itself.
// A project that was there already is shared with nobody while an export runs in
// it (runs.js), and shared AGAIN here: with whoever had access when it began, or
// the list the person changed in the form (plan.js, sharePeopleOf). That is done
// when the last job is finished, or at once when a job fails or the export stops,
// fails or is closed: nobody is left without their access. While another export
// is still running in the same project, it waits for that one.
const { CryosparcError } = require('../cryosparc/client');
const { TESTED_VERSIONS } = require('./checks');
const { shareDue, shareMoment, STEPS, SHARE_CURATION_AT, sharePeopleOf, unsharedBy } = require('./plan');
const { mails, ADDRESS } = require('./mail');
const { accountFinder } = require('../cryosparc/groupLinks');
const { datesInText } = require('../utils/dates');

const LOST = 'It is not known whether cryoSPARC did it.';

// sharing is not to be done, for a reason that leaves nothing in doubt
class Refused extends Error {}
// not now, but it may be later
class Later extends Error {}

const accessOf = (project, userId) => {
  if (project.ownerId === userId) return 'owner';
  if (project.fullAccess.includes(userId)) return 'full';
  return project.readOnly.includes(userId) ? 'read' : '';
};

const peopleOf = sharePeopleOf;
const GONE_USER = 'not a cryoSPARC user any more';

//   isRunning  (exportId) => whether that export is being made at this moment
function createSharing({
  store, mail, listUsers = null, now = Date.now, log = console, unknownWaitMs, curationAt = SHARE_CURATION_AT,
  isRunning = () => false
}) {
  const active = new Set();

  // one that says it is being shared, but is not: MFF was restarted
  const settle = share => (share && share.state === 'sharing' && !active.has(share.exportId)
    ? { ...share, state: 'held', why: 'unknown', detail: `MFF was restarted while sharing. ${LOST}` }
    : share);

  // seconds before "Share now" may follow a call whose answer was lost
  const waitLeft = share => (share && share.state === 'held' && share.why === 'unknown'
    ? Math.max(0, Math.ceil((share.updatedAt + unknownWaitMs - now()) / 1000)) : 0);

  const tell = (row, why, share = null) => mail.tell(row, `not shared ${now()}`,
    mails.notShared(row, why, shareDue((row.progress || {}).jobs || [], curationAt).due, share));

  // the MFF account of each cryoSPARC user, for the e-mail: found now, while
  // cryoSPARC's addresses are at hand. An address is kept only for a person who
  // has NO MFF account (the e-mail goes to it): `accountOf(wanted)` is the account
  // or null, `.addressOf(wanted)` the address cryoSPARC holds, or ''
  async function accountsOf(cryosparcUsers) {
    let find = () => null;
    try {
      if (listUsers) find = accountFinder(await listUsers());
    } catch (err) {
      log.error(`[cryoem] listUsers: ${err.message}`);
    }
    const accountOf = wanted => {
      const user = cryosparcUsers.find(u => u.id === wanted.userId);
      const found = find({ login: wanted.login, emails: user ? user.emails : [] });
      return found ? Number(found.user.id) : null;
    };
    accountOf.addressOf = wanted => {
      const user = cryosparcUsers.find(u => u.id === wanted.userId);
      const plain = ((user && user.emails) || []).map(e => String(e).trim()).find(e => ADDRESS.test(e));
      return plain || '';
    };
    return accountOf;
  }

  // what has to hold before anything is shared, looked at afresh each time
  async function ready({ client, config, row }) {
    const progress = row.progress || {};
    if (!progress.project) throw new Refused('This export made no project.');
    const version = await client.version();
    if (!TESTED_VERSIONS.includes(version)) {
      throw new Later(`cryoSPARC reports version ${version}. The export was worked out on ${TESTED_VERSIONS.join(', ')} only.`);
    }
    await client.signIn();
    const me = await client.me();
    if (!me.admin || me.id !== progress.ownerId) {
      throw new Refused(`MFF is signed in to cryoSPARC as "${me.name}", not as the account that made the project.`);
    }
    if (config.exportAccount && me.name !== config.exportAccount) {
      throw new Refused(`MFF is signed in to cryoSPARC as "${me.name}", but exports are to belong to "${config.exportAccount}".`);
    }
    const all = peopleOf(row);
    const users = await client.users();
    const missing = all.filter(s => !users.some(u => u.id === s.userId && u.login === s.login));
    // giving access back leaves nobody else out for one who is gone
    if (missing.length && !unsharedBy(row)) throw new Refused(`Not a cryoSPARC user any more: ${missing.map(s => s.login).join(', ')}.`);
    const people = all.filter(s => !missing.includes(s));
    if (people.some(s => s.level === 'read') && !(await client.hasReadOnlySharing())) {
      throw new Refused('This cryoSPARC cannot share read-only at the moment. MFF does not give full access instead.');
    }
    return { me, people, missing, users, project: progress.project };
  }

  // only ever adds. A person who has more than was asked keeps it, and is named
  async function give({ client, row, results, wrote }, { me, people, missing = [], users, project: made }) {
    const uid = made.uid;
    const accountOf = await accountsOf(users);
    const read = async () => {
      const project = await client.project(uid);
      if (!project || project.id !== made.id) throw new Refused(`cryoSPARC no longer has the project ${uid}.`);
      if (project.ownerId !== me.id) throw new Refused(`cryoSPARC says ${uid} belongs to someone other than "${me.name}".`);
      return project;
    };
    for (const wanted of people) {
      const project = await read();
      if (project.unusable) throw new Later(`Nothing can be changed in ${uid} now: ${project.unusable}.`);
      const has = accessOf(project, wanted.userId);
      const before = results.findIndex(r => r.login === wanted.login);
      let result = 'added';
      if (has === 'owner') result = 'owns it';
      else if (has === wanted.level) {
        // an earlier try may have been the one that added it
        result = before >= 0 && results[before].result === 'added' ? 'added' : 'had it already';
      } else if (has === 'full') result = 'had full access already, which was left as it is';
      else {
        wrote.open = true;
        await (wanted.level === 'full' ? client.addFullAccess(uid, wanted.userId) : client.addReadOnly(uid, wanted.userId));
        wrote.open = false;
        const after = await read();
        const got = accessOf(after, wanted.userId);
        if (got !== wanted.level) {
          throw new Refused(`After sharing, cryoSPARC lists ${wanted.login} with ${got ? `${got} access` : 'no access'}, ` +
            `not ${wanted.level === 'read' ? 'read-only' : 'full'}. Look at the project's sharing in cryoSPARC.`);
        }
      }
      const account = accountOf(wanted);
      const entry = {
        login: wanted.login, name: wanted.name, level: wanted.level, result, mffUser: account,
        // no MFF account: the e-mail goes to the address cryoSPARC holds
        ...(account ? {} : { email: accountOf.addressOf(wanted) })
      };
      if (before >= 0) results[before] = entry;
      else results.push(entry);
      await store().moveShare(row.id, 'sharing', { results });
    }
    for (const gone of missing) {
      if (!results.some(r => r.login === gone.login)) {
        results.push({ login: gone.login, name: gone.name, level: gone.level, result: GONE_USER, mffUser: null, email: gone.email || '' });
      }
    }
  }

  // shares now. `share` is the row as it is; `by` the person who asked, or null.
  // Resolves false if somebody else is at it
  async function attempt({ client, config, row, share, by = null }) {
    if (active.has(row.id)) return false;
    active.add(row.id);
    try {
      // the stored state: one cut short by a restart still says "sharing". By
      // itself MFF takes only one that waits; a person, one that was held
      const stored = (await store().shareOf(row.id) || {}).state;
      if (!(by ? ['held', 'sharing'] : ['pending']).includes(stored)) return false;
      if (!(await store().moveShare(row.id, stored, { state: 'sharing', updatedAt: now() }))) return false;
      let results = [];
      const wrote = { open: false };
      try {
        results = [...share.results];
        const facts = await ready({ client, config, row });
        await give({ client, row, results, wrote }, facts);
        await store().moveShare(row.id, 'sharing', {
          state: 'shared', why: '', detail: '', results, sharedBy: by ? by.id : null,
          sharedByName: by ? String(by.name || by.username || '').slice(0, 200) : '', sharedAt: now(), updatedAt: now()
        });
        const who = results.map(r => `${r.login} (${r.level}): ${r.result}`).join(', ') || 'nobody';
        log.log(`[cryoem] export ${row.id}: ${unsharedBy(row) ? 'shared again' : 'shared'} ` +
          `${by ? `by user ${by.id}` : 'by MFF'}, with ${who}`);
      } catch (err) {
        // a refusal says nothing was done; anything else during a write is open
        const open = wrote.open && err.refused !== true;
        const known = err instanceof Refused || err instanceof Later || err instanceof CryosparcError;
        if (!known) log.error(`[cryoem] export ${row.id} sharing: ${err.stack || err.message}`);
        let detail = known ? datesInText(err.message) : 'Sharing failed on the server.';
        if (open) detail += ` ${LOST}`;
        // nothing is in doubt and it may pass: it is tried again by itself, but
        // not one that a person was asked to decide
        const again = !open && !by && (err instanceof Later ||
          (err instanceof CryosparcError && err.refused !== true));
        let why = '';
        if (!again) {
          if (open) why = 'unknown';
          else why = by && share.why && share.why !== 'unknown' ? share.why : 'refused';
        }
        await store().moveShare(row.id, 'sharing', {
          state: again ? 'pending' : 'held', why, detail, results, updatedAt: now()
        });
        // one that is put off for the same reason every minute is written down once
        if (!again || detail !== share.detail) log.log(`[cryoem] export ${row.id}: sharing ${again ? 'put off' : 'held'}`);
        if (!again && !by) await tell(row, detail, { state: 'held', results });
      }
      return true;
    } finally {
      active.delete(row.id);
    }
  }

  const hold = (exportId, why, detail) => store().moveShare(exportId, 'pending',
    { state: 'held', why, detail, updatedAt: now() });

  // one that waits, with its jobs' states just read: share it if it is time, or
  // hand it to a person. `row` is the export, as it is now
  async function consider({ client, config, row, share }) {
    if (share.state === 'sharing') {
      if (!active.has(row.id)) {
        const cut = settle(share);
        // the time of the last call stays: the wait counts from it
        await store().moveShare(row.id, 'sharing', { state: cut.state, why: cut.why, detail: cut.detail });
        await tell(row, cut.detail);
      }
      return;
    }
    if (share.state !== 'pending') return;
    const jobs = (row.progress || {}).jobs || [];
    const when = shareDue(jobs, curationAt);
    if (unsharedBy(row)) {
      // given back once the jobs are finished, or at once when it will not get there
      const settings = row.request.settings || {};
      if (row.status === 'created' && !when.due && !when.failed && settings.queue) return;
      const other = await runningAlongside(row);
      if (other) {
        const detail = `Export ${other} is running in the same project: shared again once that one ends.`;
        if (share.detail !== detail) {
          await store().moveShare(row.id, 'pending', { detail, updatedAt: now() });
          log.log(`[cryoem] export ${row.id}: ${detail}`);
        }
        return;
      }
      await attempt({ client, config, row, share });
      return;
    }
    if (when.failed) {
      const { key, uid, status } = when.failed;
      const label = (STEPS.find(s => s.key === key) || {}).label || key;
      const ended = { failed: 'has failed', killed: 'was killed', gone: 'is not in cryoSPARC any more' }[status];
      const detail = `${uid} (${label}) ${ended}, so MFF has not shared the project.`;
      // of a failed job of a finished export, the person has just been told
      if (await hold(row.id, status === 'gone' ? 'gone' : 'failed', detail) &&
        (status === 'gone' || row.status !== 'created')) await tell(row, detail);
    } else if (when.due && row.status === 'created') {
      await attempt({ client, config, row, share });
    }
  }

  // whether its own jobs are still to run: an export into the same project waits for it
  const stillRunning = other => {
    if (isRunning(other.id)) return true;
    if (other.status !== 'created' || (other.progress || {}).projectGone) return false;
    const when = shareDue((other.progress || {}).jobs || [], curationAt);
    return !when.due && !when.failed && !!(other.request.settings || {}).queue;
  };

  // another export running in the same project, with the project still kept from
  // its people: its number, or 0. Each shares again only when the other is done, so
  // nobody gets access back while one of them runs
  async function runningAlongside(row) {
    const project = (row.progress || {}).project;
    if (!project) return 0;
    const shares = await store().shares();
    const other = (await store().all()).find(o => o.id !== row.id && unsharedBy(o) &&
      ((o.progress || {}).project || {}).id === project.id &&
      ['pending', 'sharing'].includes((shares.get(o.id) || {}).state) && stillRunning(o));
    return other ? other.id : 0;
  }

  // An export into a project that was there already gives the access back now,
  // when the export stopped, failed or was closed: unless another export is running
  // in that project (then the timer does it later). Never throws
  async function giveBack({ client, config, row }) {
    try {
      const share = await store().shareOf(row.id);
      if (!share || share.state !== 'pending' || await runningAlongside(row)) return;
      await attempt({ client, config, row, share });
    } catch (err) {
      log.error(`[cryoem] export ${row.id} sharing again: ${err.stack || err.message}`);
    }
  }

  return {
    attempt, consider, settle, waitLeft, hold, peopleOf, giveBack,
    moment: jobs => shareMoment(jobs, curationAt),
    curationAt,
    isActive: id => active.has(id)
  };
}

// Gives one cryoSPARC user access to a project that is there already, from the
// export screen: now, and only ever adding. The project must be one MFF's own
// account owns. { project, result } where result says what was done
//   client  the signed-in-able cryoSPARC client (signIn() is done here)
async function shareProjectNow({ client, config, uid, userId, level }) {
  const refuse = (text, status = 409) => Object.assign(new Refused(text), { status });
  if (!['read', 'full'].includes(level)) throw refuse('Say how the person is to have access.', 400);
  const version = await client.version();
  if (!TESTED_VERSIONS.includes(version)) {
    throw refuse(`cryoSPARC reports version ${version}. Sharing was worked out on ${TESTED_VERSIONS.join(', ')} only.`);
  }
  await client.signIn();
  const me = await client.me();
  if (!me.admin || !me.id) throw refuse(`MFF is signed in to cryoSPARC as "${me.name}", which is not a cryoSPARC administrator.`);
  if (config.exportAccount && me.name !== config.exportAccount) {
    throw refuse(`MFF is signed in to cryoSPARC as "${me.name}", but exports are to belong to "${config.exportAccount}".`);
  }
  const project = await client.project(uid);
  if (!project) throw refuse(`cryoSPARC has no project ${uid}.`, 404);
  if (project.ownerId !== me.id) throw refuse(`${uid} does not belong to the account MFF signs in with, so MFF cannot share it.`);
  if (project.unusable) throw refuse(`Nothing can be changed in ${uid} now: ${project.unusable}.`);
  const user = (await client.users()).find(u => u.id === userId);
  if (!user) throw refuse('That person is not a cryoSPARC user.', 404);
  if (user.id === me.id) throw refuse(`${user.login} owns the project already.`);
  if (level === 'read' && !(await client.hasReadOnlySharing())) {
    throw refuse('This cryoSPARC cannot share read-only at the moment. MFF does not give full access instead.');
  }
  const has = accessOf(project, user.id);
  if (has === level || has === 'full') {
    return { result: has === level ? 'had it already' : 'had full access already, which was left as it is', login: user.login };
  }
  await (level === 'full' ? client.addFullAccess(uid, user.id) : client.addReadOnly(uid, user.id));
  const after = await client.project(uid);
  const got = after ? accessOf(after, user.id) : '';
  if (got !== level) {
    throw refuse(`After sharing, cryoSPARC lists ${user.login} with ${got ? `${got} access` : 'no access'}, ` +
      `not ${level === 'read' ? 'read-only' : 'full'}. Look at the project's sharing in cryoSPARC.`);
  }
  return { result: 'added', login: user.login };
}

module.exports = { createSharing, shareProjectNow, LOST };
