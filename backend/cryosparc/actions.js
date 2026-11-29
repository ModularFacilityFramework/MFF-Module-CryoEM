// The actions on cryoSPARC projects, each by cryoSPARC's own call. cryoSPARC
// protects little here, so this file does:
//   - an action works only if the configuration switches it on (or on the one
//     folder named for testing), and only on the cryoSPARC version tested;
//   - everything is checked again just before sending, and a check that cannot
//     be made counts as failed;
//   - the request is written down before it is sent, and never sent twice;
//   - "accepted" is not "done": the record is watched until it tells, and an
//     answer that cannot be had ends as "outcome unknown".
// MFF never removes or moves a folder, touches cs.lock or writes to cryoSPARC's
// database.
const { randomUUID } = require('crypto');
const { recordState, normaliseRecord } = require('./inventory');

const TESTED_VERSION = '5.1.2';
const TICKET_MS = 5 * 60 * 1000;
const WATCH_EVERY_MS = 5000;
// cryoSPARC's flags are both briefly off just after it accepts a detach
const SETTLE_MS = 90 * 1000;
const SETTLE_LOOKS = 3;
const LOCK_WAIT_MS = 60 * 1000;
const GIVE_UP_MS = 60 * 60 * 1000;
// how much less often an old unknown outcome is looked at
const SLOWER = 12;
// holding every other action back
const UNDER_WAY = ['sending', 'running'];

const AUTODUMP = 'cryoSPARC reports a failed save of the project\'s data, which stops a detach.';

const sameVersion = value => String(value || '').trim().replace(/^v/i, '') === TESTED_VERSION;

const KINDS = {
  detach: {
    label: 'Detach',
    // the states a row must be in for the button to work
    states: ['attached'],
    wrongState: 'Only an attached project can be detached.',
    countsQueued: false,
    confirm: () => null,
    rowProblem: row => (row.autodumpFailed ? AUTODUMP : ''),
    check: record => (record.autodump_failed ? [AUTODUMP] : []),
    send: (client, uid) => client.detach(uid),
    async judge({ action, record, elapsed, looks, lockAt }) {
      if (!record) return { status: 'unknown', detail: 'cryoSPARC has no record of it any more. Check in cryoSPARC.' };
      if (record.detached && !record.detaching) {
        const lock = await lockAt(action.path);
        if (lock.checked && !lock.hasLock) return { status: 'done', detail: 'Detached.' };
        if (elapsed < LOCK_WAIT_MS) return null;
        return {
          status: 'done',
          detail: lock.checked
            ? 'Detached, but the lock file is still in the folder (cryoSPARC only warns about this).'
            : 'Detached. The folder could not be looked at to see that the lock file is gone.'
        };
      }
      if (!record.detached && !record.detaching) {
        if (elapsed < SETTLE_MS || looks < SETTLE_LOOKS) return null;
        // an unanswered request may still be on its way: a person decides then
        return action.status === 'running'
          ? { status: 'failed', detail: 'cryoSPARC did not detach it: the project is neither detaching nor detached.' }
          : { status: 'unknown', detail: 'cryoSPARC shows no detach. Check in cryoSPARC, then mark this as checked.' };
      }
      return null;
    }
  }
};

function createActions({ config, client, store, service, now = Date.now, notify = null, log = console, every = WATCH_EVERY_MS }) {
  const tickets = new Map();
  // action id -> looks in a row that showed nothing happening
  const quietLooks = new Map();
  let timer = null;
  let watching = null;
  let resumed = null;
  let queue = Promise.resolve();
  function oneAtATime(task) {
    const done = queue.then(task);
    queue = done.catch(() => {});
    return done;
  }

  // switched on for all, or for exactly the one folder kept for testing
  const switchedOn = (kind, path) => config.switchedOn.includes(kind) || (!!config.testPath && path === config.testPath);

  // What the buttons of one row show, from what is already known. The server
  // checks everything again when one is used.
  function buttons(row, { version, unresolved, recordsError }) {
    const result = {};
    for (const [kind, spec] of Object.entries(KINDS)) {
      let why = '';
      if (!client) why = 'cryoSPARC is not connected.';
      else if (!spec.states.includes(row.state)) why = spec.wrongState;
      else if (spec.rowProblem && spec.rowProblem(row)) why = spec.rowProblem(row);
      else if (!switchedOn(kind, row.path)) why = 'Switched off until it has been tested and switched on.';
      else if (recordsError) why = 'cryoSPARC\'s records could not be read.';
      else if (!version) why = 'cryoSPARC\'s version cannot be read, so actions are off.';
      else if (!sameVersion(version)) why = `cryoSPARC is version ${version}; the actions are built for ${TESTED_VERSION}, so they are off.`;
      else if (unresolved.some(a => UNDER_WAY.includes(a.status))) why = 'Another cryoSPARC action is under way.';
      else if (unresolved.some(a => a.path === row.path || a.projectUid === row.uid)) {
        why = 'An earlier action here has an unknown outcome: check it first.';
      }
      result[kind] = { label: spec.label, enabled: !why, why };
    }
    return result;
  }

  // Every check, made afresh. Returns { problems, row, record, target }.
  async function check(kind, rowId) {
    const spec = KINDS[kind];
    const stop = problem => ({ problems: [problem] });
    if (!client) return stop('cryoSPARC is not connected.');
    try {
      await service.refreshAfter();
    } catch (err) {
      return stop(`The records and folders could not be read again: ${err.message}`);
    }
    const snapshot = service.snapshot();
    const row = snapshot && snapshot.rows.find(r => r.id === rowId);
    if (!row) return stop('That folder is not listed any more.');
    if (!switchedOn(kind, row.path)) return stop(`${spec.label} is switched off for this folder.`);
    if (snapshot.recordsError) return stop(snapshot.recordsError);
    if (!spec.states.includes(row.state)) return stop(`${spec.wrongState} ${row.notes.join(' ')}`.trim());
    if (!row.record || !row.uid) return stop('cryoSPARC has no record for this folder.');

    const problems = [];
    try {
      const version = await client.version();
      if (!sameVersion(version)) problems.push(`cryoSPARC is version ${version}; the actions are built for ${TESTED_VERSION}.`);
    } catch (err) {
      problems.push(`cryoSPARC's version could not be read: ${err.message}`);
    }

    let record = null;
    try {
      record = await client.project(row.uid);
      if (!record || String(record._id) !== row.record.id) problems.push(`cryoSPARC's record of ${row.uid} has changed.`);
      else {
        const fresh = normaliseRecord(record);
        if (fresh.dir !== row.record.dir || fresh.title !== row.record.title ||
            recordState(fresh) !== recordState(row.record)) {
          problems.push(`cryoSPARC's record of ${row.uid} has changed.`);
        }
      }
    } catch (err) {
      problems.push(`The record of ${row.uid} could not be read again: ${err.message}`);
    }

    // "attached" already means: folder there, lock and project.json matching
    if (row.state === 'attached' && (!snapshot.instanceUid || row.lock !== 'this')) {
      problems.push('It could not be confirmed that the folder is locked by this cryoSPARC.');
    }

    try {
      problems.push(...await client.activity(row.uid, { countQueued: spec.countsQueued }));
    } catch (err) {
      problems.push(`It could not be checked that the project is idle: ${err.message}`);
    }

    const unresolved = await store.unresolvedActions();
    if (unresolved.some(a => UNDER_WAY.includes(a.status))) problems.push('Another cryoSPARC action is under way.');
    else if (unresolved.some(a => a.path === row.path || a.projectUid === row.uid)) {
      problems.push('An earlier action on this project has an unknown outcome: check it first.');
    }

    if (!problems.length && record) problems.push(...spec.check(record, row));
    const target = row.record && {
      recordId: row.record.id, uid: row.uid, path: row.path, title: row.title, state: row.state
    };
    return { problems, row, record, target };
  }

  // The checks and what the confirmation shows; a ticket if all is well.
  async function prepare(user, rowId, kind) {
    if (!KINDS[kind]) return { problems: ['Unknown action.'] };
    await resume();
    const result = await check(kind, rowId);
    if (result.problems.length) return { problems: result.problems };
    for (const [id, t] of tickets) if (t.expiresAt < now()) tickets.delete(id);
    const id = randomUUID();
    const type = KINDS[kind].confirm(result.target);
    const ticket = { userId: user.id, rowId, kind, target: result.target, type, expiresAt: now() + TICKET_MS };
    tickets.set(id, ticket);
    return {
      ticket: id, kind, label: KINDS[kind].label, type, expiresAt: ticket.expiresAt, now: now(),
      target: result.target, figures: await service.figures(rowId)
    };
  }

  async function finish(action, outcome) {
    const changed = outcome.status !== action.status || outcome.detail !== action.detail;
    if (!changed) return;
    const final = outcome.status !== 'unknown' && !UNDER_WAY.includes(outcome.status);
    await store.updateAction(action.id, { ...outcome, finishedAt: final ? now() : null });
    log.info(`[cryoem] cryosparc: ${action.kind} of ${action.projectUid} (${action.path}) asked by user ${action.userId}: ${outcome.status}. ${outcome.detail}`);
    if (outcome.status !== action.status && !UNDER_WAY.includes(outcome.status) && notify) {
      const label = KINDS[action.kind] ? KINDS[action.kind].label : action.kind;
      const words = { done: 'finished', failed: 'failed', unknown: 'has an unknown outcome' }[outcome.status] || outcome.status;
      try {
        await notify(action.userId, {
          title: `cryoSPARC: ${label.toLowerCase()} of ${action.projectUid} ${words}`,
          message: outcome.detail,
          link: '/dashboard?tab=cryoem'
        });
      } catch (err) {
        log.warn(`[cryoem] cryosparc: the notification could not be sent: ${err.message}`);
      }
    }
    // the page should show what cryoSPARC says now
    if (final) service.refresh({ force: true }).catch(() => {});
  }

  async function watchOne(action) {
    const spec = KINDS[action.kind];
    if (!spec) return;
    const elapsed = now() - (action.sentAt || action.requestedAt);
    let outcome = null;
    try {
      const record = await client.project(action.projectUid);
      const quiet = (quietLooks.get(action.id) || 0) + 1;
      quietLooks.set(action.id, quiet);
      if (record && String(record._id) !== action.recordId) {
        outcome = { status: 'unknown', detail: `${action.projectUid} now names another record. Check in cryoSPARC.` };
      } else {
        outcome = await spec.judge({
          action, record, elapsed, looks: quiet, lockAt: service.lockAt, client, service, now
        });
      }
    } catch (err) {
      quietLooks.delete(action.id);
      log.warn(`[cryoem] cryosparc: watching ${action.kind} of ${action.projectUid}: ${err.message}`);
    }
    if (!outcome && action.status === 'running' && elapsed > GIVE_UP_MS) {
      outcome = { status: 'unknown', detail: 'It has not finished after an hour. Check in cryoSPARC.' };
    }
    if (outcome) await finish(action, outcome);
  }

  function schedule(slow = false) {
    if (every === null) return;
    if (timer) {
      if (slow || !timer.slow) return;
      clearTimeout(timer.handle);
    }
    const handle = setTimeout(() => {
      timer = null;
      watch().catch(err => {
        log.error(`[cryoem] cryosparc: watching actions failed: ${err.message}`);
        schedule();
      });
    }, slow ? every * SLOWER : every);
    if (handle.unref) handle.unref();
    timer = { handle, slow };
  }

  // One look at everything unresolved. "unknown" is looked at too: it may yet
  // show as done.
  function watch() {
    if (watching) return watching;
    watching = (async () => {
      const open = (await store.unresolvedActions()).filter(a => a.status !== 'sending');
      if (client) for (const action of open) await watchOne(action);
      const left = await store.unresolvedActions();
      if (left.length) {
        schedule(left.every(a => a.status === 'unknown' && now() - a.requestedAt > GIVE_UP_MS));
      }
    })().finally(() => { watching = null; });
    return watching;
  }

  // after a restart: what was being sent may or may not have arrived. Nothing is
  // sent again.
  async function restart() {
    for (const action of await store.unresolvedActions()) {
      if (action.status === 'sending') {
        await store.updateAction(action.id, {
          status: 'unknown', detail: 'The server restarted while sending this. It was not sent again.', finishedAt: null
        });
      }
    }
    await watch();
  }

  function resume() {
    if (!resumed) {
      resumed = restart().catch(err => {
        resumed = null;
        throw err;
      });
    }
    return resumed;
  }

  async function execute(user, ticketId, typed) {
    await resume();
    const ticket = tickets.get(ticketId);
    if (!ticket || ticket.userId !== user.id) return { problems: ['This confirmation is not valid any more. Start again.'] };
    if (ticket.expiresAt < now()) {
      tickets.delete(ticketId);
      return { problems: ['This confirmation has expired. Start again.'] };
    }
    if (ticket.type !== null && typed !== ticket.type) return { problems: [`Type ${ticket.type} exactly to confirm.`], retype: true };
    // one use, whatever happens next
    tickets.delete(ticketId);
    return oneAtATime(async () => {
      const spec = KINDS[ticket.kind];
      const result = await check(ticket.kind, ticket.rowId);
      if (!result.problems.length && JSON.stringify(result.target) !== JSON.stringify(ticket.target)) {
        result.problems.push('The project has changed since you confirmed. Start again.');
      }
      const base = {
        kind: ticket.kind,
        recordId: ticket.target.recordId,
        projectUid: ticket.target.uid,
        path: ticket.target.path,
        title: ticket.target.title,
        userId: user.id,
        userName: user.username || '',
        requestedAt: now(),
        before: result.row ? await service.figures(ticket.rowId) : null
      };
      if (result.problems.length) {
        await store.addAction({ ...base, status: 'refused', detail: result.problems.join(' ') });
        return { problems: result.problems };
      }
      // written down first: if this fails, nothing is sent
      const id = await store.addAction({ ...base, status: 'sending', detail: '' });
      let outcome;
      try {
        await spec.send(client, ticket.target.uid);
        outcome = { status: 'running', detail: 'cryoSPARC accepted it.', sentAt: now() };
      } catch (err) {
        // a clear "no" means nothing started; anything else leaves it open
        outcome = err.refused
          ? { status: 'failed', detail: `cryoSPARC refused it: ${err.message}`, finishedAt: now() }
          : { status: 'unknown', detail: `No clear answer: it may or may not have started, and it was not sent again. ${err.message}`, sentAt: now() };
      }
      await store.updateAction(id, outcome);
      log.info(`[cryoem] cryosparc: user ${user.id} asked to ${ticket.kind} ${ticket.target.uid} (${ticket.target.path}): ${outcome.status}`);
      schedule();
      service.refresh({ force: true }).catch(() => {});
      return { action: { id, status: outcome.status, detail: outcome.detail } };
    });
  }

  // a manager has looked in cryoSPARC: the project's buttons work again
  async function markChecked(user, actionId) {
    const action = (await store.unresolvedActions()).find(a => a.id === actionId);
    if (!action || action.status !== 'unknown') return false;
    await store.updateAction(actionId, { status: 'checked', resolvedBy: user.id, resolvedAt: now() });
    log.info(`[cryoem] cryosparc: user ${user.id} marked action ${actionId} as checked`);
    return true;
  }

  return { buttons, prepare, execute, watch, resume, markChecked };
}

module.exports = { createActions, KINDS, TESTED_VERSION, sameVersion };
