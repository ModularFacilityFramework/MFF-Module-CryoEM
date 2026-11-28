// The TemControl page's routes: they relay to Nucleo's instrument API (see
// ../utils/nucleo.js). Path: this page <-> these routes <-> Nucleo <-> TemControl.
//
// These routes can drive a microscope, so access is core's page access
// ("temcontrol" in module.manifest.json "pages"; developers and administrators
// only until an admin grants it at Setup -> Preferences -> Access), enforced
// here on every call. Calls made by another module on a user's behalf, and
// background calls, are refused: core's requirePage lets the first through
// without a page grant.
//
// Nucleo's 401 and 403 are never passed on as such: to the browser, 401 means
// that the user's own sign-in has expired.
const express = require('express');
const { randomUUID } = require('crypto');
const { NucleoError, readSettings, callNucleo } = require('../utils/nucleo');
const { LEASE_TTL_S, senderName, readLease, isMine, leaseView } = require('../utils/temcontrolLease');

const PAGE = 'temcontrol';
const MAX_WAIT_S = 20;
const STREAM_LIMIT = 500;
// how much history a page opens with, counting the state snapshots in between
const TAIL_ENTRIES = 1000;

function directUserOnly(req, res, next) {
  if (req.delegatedFrom || !req.user || req.user.backgroundBy) {
    return res.status(403).json({ error: 'TemControl can only be used by a signed-in user.', code: 'direct_user_only' });
  }
  return next();
}

function toCount(value) {
  return typeof value === 'string' && /^\d{1,15}$/.test(value) ? Number(value) : null;
}

function sendError(res, err) {
  if (!(err instanceof NucleoError)) {
    console.error(`[cryoem] temcontrol: ${err.stack || err.message}`);
    return res.status(500).json({ error: 'The TemControl request failed on the server.', code: 'server_error' });
  }
  let status = 502;
  if (err.kind === 'not_configured') status = 503;
  if (err.kind === 'rejected') status = err.status;
  return res.status(status).json({ error: err.message, code: err.code || err.kind });
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const pageAccess = coreApi.requirePage
    ? coreApi.requirePage(PAGE)
    : (req, res) => res.status(403).json({ error: 'This MFF-core is too old for the TemControl page.' });
  const guard = [coreApi.authenticateToken, pageAccess, directUserOnly];

  // Taking, renewing and releasing control happen one at a time, so two users
  // cannot both pass the "is it free?" check.
  let queue = Promise.resolve();
  function oneAtATime(task) {
    const done = queue.then(task);
    queue = done.catch(() => {});
    return done;
  }
  // the leases taken through this server, to end one when its user signs out
  const taken = new Map();

  const releaseLease = (settings, id, holder) =>
    callNucleo(settings, 'POST', `/lease/${encodeURIComponent(id)}/release`, { body: { on_behalf_of: holder } });
  // Nucleo's own "no": 404 when a lease has ended, 409 and 403 when it is not
  // (or no longer) this user's to have
  const turnedDown = err => err instanceof NucleoError && [403, 404, 409].includes(err.status);

  if (coreApi.onUserSignOut) {
    coreApi.onUserSignOut(({ userId }) => oneAtATime(async () => {
      const lease = taken.get(userId);
      if (!lease) return;
      taken.delete(userId);
      try {
        await releaseLease(lease.settings, lease.id, lease.holder);
        console.log(`[cryoem] temcontrol: control of ${lease.settings.instrument} released at the sign-out of user ${userId}`);
      } catch (err) {
        // it may have ended already; otherwise it runs out by itself
        console.warn(`[cryoem] temcontrol: releasing control at the sign-out of user ${userId}: ${err.message}`);
      }
    }));
  }

  const refusal = (res, state, user) => {
    const view = leaseView(state, user);
    if (view.local.taken) {
      return res.status(409).json({ error: 'Local operator has control.', code: 'local_control', lease: view });
    }
    if (view.remote && !view.remote.mine) {
      return res.status(409).json({ error: `${view.remote.holder} has control.`, code: 'lease_held', lease: view });
    }
    return res.status(409).json({ error: 'Your control has ended.', code: 'lease_ended', lease: view });
  };
  const noLeases = res => res.status(404).json({ error: 'This Nucleo has no control lease.', code: 'no_leases' });

  // One of take, renew, release: `act` is given Nucleo's lease state.
  const leaseRoute = (name, act) => [`/temcontrol/lease${name}`, guard, (req, res) => oneAtATime(async () => {
    try {
      const settings = readSettings(coreApi);
      const state = await readLease(settings);
      if (!state) return noLeases(res);
      return await act(req, res, settings, state);
    } catch (err) {
      console.warn(`[cryoem] temcontrol: lease${name || ' take'} by ${senderName(req.user)} failed: ${err.message}`);
      return sendError(res, err);
    }
  })];

  // Take control. Asking again while holding it renews it.
  router.post(...leaseRoute('', async (req, res, settings, state) => {
    if (state.local && state.local.taken) return refusal(res, state, req.user);
    if (state.remote && !isMine(state, req.user)) return refusal(res, state, req.user);
    const user = senderName(req.user);
    let denied = null;
    try {
      await callNucleo(settings, 'POST', '/lease', { body: { ttl_s: LEASE_TTL_S, on_behalf_of: user } });
    } catch (err) {
      if (!turnedDown(err)) throw err;
      denied = err;
    }
    const now = await readLease(settings);
    if (!isMine(now, req.user)) {
      // somebody got in between; a refusal for any other reason is passed on
      const explained = now && ((now.local && now.local.taken) || now.remote);
      if (denied && !explained) throw denied;
      return refusal(res, now || {}, req.user);
    }
    if (denied) throw denied;
    taken.set(req.user.id, { id: now.remote.id, holder: user, settings });
    if (!state.remote) console.log(`[cryoem] temcontrol: ${user} took control of ${settings.instrument}`);
    return res.json({ lease: leaseView(now, req.user) });
  }));

  // Keep control. It never takes a new lease.
  router.post(...leaseRoute('/renew', async (req, res, settings, state) => {
    if (!isMine(state, req.user)) return refusal(res, state, req.user);
    const user = senderName(req.user);
    try {
      await callNucleo(settings, 'POST', `/lease/${encodeURIComponent(state.remote.id)}/renew`, {
        body: { ttl_s: LEASE_TTL_S, on_behalf_of: user }
      });
    } catch (err) {
      if (!turnedDown(err)) throw err;
      const now = (await readLease(settings)) || {};
      if (isMine(now, req.user)) throw err;
      return refusal(res, now, req.user); // it ended in between
    }
    taken.set(req.user.id, { id: state.remote.id, holder: user, settings });
    return res.json({ lease: leaseView(await readLease(settings), req.user) });
  }));

  // Give control up. Without a lease of the user's own there is nothing to do.
  router.post(...leaseRoute('/release', async (req, res, settings, state) => {
    taken.delete(req.user.id);
    if (!isMine(state, req.user)) return res.json({ released: false, lease: leaseView(state, req.user) });
    try {
      await releaseLease(settings, state.remote.id, senderName(req.user));
    } catch (err) {
      if (!(err instanceof NucleoError && err.status === 404)) throw err; // had ended
    }
    console.log(`[cryoem] temcontrol: ${senderName(req.user)} released control of ${settings.instrument}`);
    return res.json({ released: true, lease: leaseView(await readLease(settings), req.user) });
  }));

  // For the connection light. Always 200 when the user may ask: `link` says
  // how far the connection gets ("ok" = Nucleo answered).
  router.get('/temcontrol/status', guard, async (req, res) => {
    let settings = null;
    try {
      settings = readSettings(coreApi);
      const status = await callNucleo(settings, 'GET', '', { timeoutMs: 5000 });
      // who has control; the light still works if this cannot be read
      const { lease: held, ...rest } = status;
      let lease = null;
      let leaseError = '';
      try {
        // Nucleo's status carries it; otherwise it is asked for on its own
        lease = leaseView(held || await readLease(settings), req.user);
      } catch (err) {
        if (!(err instanceof NucleoError)) throw err;
        leaseError = err.message;
      }
      return res.json({ link: 'ok', instrument: settings.instrument, status: rest, lease, ...(leaseError ? { leaseError } : {}) });
    } catch (err) {
      if (!(err instanceof NucleoError)) return sendError(res, err);
      return res.json({ link: err.kind, instrument: settings && settings.instrument, message: err.message, status: null });
    }
  });

  // Replies and events, by long-poll. Without `after`: the latest entries, at
  // once. With it: what came after that sequence number, waiting up to `wait` s.
  router.get('/temcontrol/stream', guard, async (req, res) => {
    const abandoned = new AbortController();
    res.on('close', () => abandoned.abort());
    try {
      const settings = readSettings(coreApi);
      let after = toCount(req.query.after);
      let wait = Math.min(toCount(req.query.wait) || 0, MAX_WAIT_S);
      if (after === null) {
        const status = await callNucleo(settings, 'GET', '', { timeoutMs: 5000, signal: abandoned.signal });
        after = Math.max(0, (Number(status.last_seq) || 0) - TAIL_ENTRIES);
        wait = 0;
      }
      const stream = await callNucleo(settings, 'GET', `/stream?after=${after}&wait=${wait}&limit=${STREAM_LIMIT}`, {
        timeoutMs: (wait + 10) * 1000,
        signal: abandoned.signal
      });
      return res.json({ ...stream, instrument: settings.instrument, after });
    } catch (err) {
      if (abandoned.signal.aborted) return undefined; // nobody is listening
      return sendError(res, err);
    }
  });

  // Sends one command, once. When there is no clear answer the user is told that
  // the outcome is unknown; nothing is sent again by itself. Nothing is queued
  // for an offline instrument.
  router.post('/temcontrol/commands', guard, async (req, res) => {
    const { command, args } = req.body || {};
    if (typeof command !== 'string' || !command.trim() || command.length > 128) {
      return res.status(400).json({ error: 'Give the name of a command.', code: 'bad_request' });
    }
    if (args !== undefined && (args === null || typeof args !== 'object' || Array.isArray(args))) {
      return res.status(400).json({ error: 'The arguments must be a JSON object.', code: 'bad_request' });
    }
    const user = senderName(req.user);
    const requestId = `cryoem-${randomUUID()}`;
    let instrument = '';
    let settings = null;
    let lease = null;
    try {
      settings = readSettings(coreApi);
      instrument = settings.instrument;
      lease = await readLease(settings);
    } catch (err) {
      console.warn(`[cryoem] temcontrol: ${user} sending ${JSON.stringify(command.trim())} to ${instrument || '?'}: not sent, ${err.message}`);
      return sendError(res, err); // the command itself has not left
    }
    try {
      const accepted = await callNucleo(settings, 'POST', '/commands', {
        body: {
          request_id: requestId, command: command.trim(), args: args || {}, queue_if_offline: false, on_behalf_of: user,
          // only ever the sender's own lease; Nucleo refuses a control command without one
          ...(isMine(lease, req.user) ? { lease_id: lease.remote.id } : {})
        }
      });
      console.log(`[cryoem] temcontrol: ${user} sent ${JSON.stringify(command.trim())} to ${instrument}: ${accepted.id} (${requestId})`);
      return res.status(202).json({ command: accepted, request_id: requestId });
    } catch (err) {
      console.warn(`[cryoem] temcontrol: ${user} sending ${JSON.stringify(command.trim())} to ${instrument || '?'} failed: ${err.message} (${requestId})`);
      if (err instanceof NucleoError && err.sent === null) {
        return res.status(502).json({
          error: `${err.message} It is not known whether the command reached the instrument: check the list below before sending it again.`,
          code: 'outcome_unknown',
          request_id: requestId
        });
      }
      return sendError(res, err);
    }
  });

  return router;
};
