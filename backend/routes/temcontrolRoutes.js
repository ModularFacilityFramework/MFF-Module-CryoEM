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

// Who sent a command, for Nucleo's log: it takes at most 128 printable ASCII
// characters. A name that has to be changed to fit also carries the user's id.
function onBehalfOf(user) {
  const name = String(user.username || '');
  const plain = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]/g, '?');
  if (plain && plain === name && plain.length <= 128) return plain;
  const id = ` (user ${user.id})`;
  return `${plain.slice(0, 128 - id.length)}${id}`.trim();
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

  // For the connection light. Always 200 when the user may ask: `link` says
  // how far the connection gets ("ok" = Nucleo answered).
  router.get('/temcontrol/status', guard, async (req, res) => {
    let settings = null;
    try {
      settings = readSettings(coreApi);
      const status = await callNucleo(settings, 'GET', '', { timeoutMs: 5000 });
      return res.json({ link: 'ok', instrument: settings.instrument, status });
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
    const user = onBehalfOf(req.user);
    const requestId = `cryoem-${randomUUID()}`;
    let instrument = '';
    try {
      const settings = readSettings(coreApi);
      instrument = settings.instrument;
      const accepted = await callNucleo(settings, 'POST', '/commands', {
        body: { request_id: requestId, command: command.trim(), args: args || {}, queue_if_offline: false, on_behalf_of: user }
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
