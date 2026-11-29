// The module's client for Nucleo's instrument API (the C++ service that
// relays commands to TemControl). Only the backend talks to Nucleo; the browser
// never does.
//
// Settings (module config, from core's one .env through getModuleConfig()):
//   MODULE_CRYOEM_NUCLEO_URL         e.g. http://127.0.0.1:8741 (no default)
//   MODULE_CRYOEM_NUCLEO_INSTRUMENT  the instrument's name in Nucleo. Without it
//                                    the simulator is used, so that nothing
//                                    reaches a real microscope by default.
//
// Every call carries a fresh MUNGE credential ("munge -n"): Nucleo accepts each
// one once. It identifies the Unix user the MFF backend runs as.
const { execFile } = require('child_process');

const DEFAULT_INSTRUMENT = 'temcontrol-sim';
const REQUEST_TIMEOUT_MS = 10000;

// Errors that mean no connection was made, so Nucleo never saw the request.
const NOT_CONNECTED = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT'];

// kind: not_configured, munge_failed, unreachable, no_answer, refused (Nucleo
// refused our identity), rejected (Nucleo refused the request), server_error,
// bad_answer. `sent` is false when Nucleo certainly did not act on the request,
// and null when that is not known.
class NucleoError extends Error {
  constructor(kind, message, { status, code, sent = false } = {}) {
    super(message);
    this.name = 'NucleoError';
    this.kind = kind;
    this.status = status;
    this.code = code;
    this.sent = sent;
  }
}

function readSettings(coreApi) {
  const config = coreApi.getModuleConfig();
  const instrument = String(config.NUCLEO_INSTRUMENT || DEFAULT_INSTRUMENT).trim();
  const raw = String(config.NUCLEO_URL || '').trim();
  if (!raw) {
    throw new NucleoError('not_configured', 'Nucleo is not set up: MODULE_CRYOEM_NUCLEO_URL is not set in App_backend/.env.');
  }
  let url;
  try {
    url = new URL(raw);
  } catch (e) {
    url = null;
  }
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new NucleoError('not_configured', 'Nucleo is not set up: MODULE_CRYOEM_NUCLEO_URL in App_backend/.env is not an http(s) address.');
  }
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(instrument) || /^\.+$/.test(instrument)) {
    throw new NucleoError('not_configured', 'Nucleo is not set up: MODULE_CRYOEM_NUCLEO_INSTRUMENT in App_backend/.env is not a valid instrument name.');
  }
  return { base: url.origin + url.pathname.replace(/\/+$/, ''), instrument };
}

function mungeCredential() {
  return new Promise((resolve, reject) => {
    execFile('munge', ['-n'], { timeout: 5000 }, (err, stdout) => {
      const credential = String(stdout || '').trim();
      if (err || !credential.startsWith('MUNGE:')) {
        reject(new NucleoError('munge_failed', `No MUNGE credential could be made on the server${err ? `: ${err.code || err.message}` : '.'}`));
        return;
      }
      resolve(credential);
    });
  });
}

// One request under /api/v1/instruments/<instrument>. It is never retried here.
// `signal` cancels it (used when the browser stops waiting for the stream).
async function callNucleo(settings, method, path, { body, timeoutMs = REQUEST_TIMEOUT_MS, signal } = {}) {
  const credential = await mungeCredential();
  const signals = [AbortSignal.timeout(timeoutMs), signal].filter(Boolean);
  const url = `${settings.base}/api/v1/instruments/${encodeURIComponent(settings.instrument)}${path}`;

  let response;
  let text;
  try {
    response = await fetch(url, {
      method,
      headers: {
        Authorization: `Munge ${credential}`,
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error', // the credential goes to the configured address only
      signal: AbortSignal.any(signals)
    });
    text = await response.text();
  } catch (err) {
    const causeCode = err.cause && err.cause.code;
    if (!response && NOT_CONNECTED.includes(causeCode)) {
      throw new NucleoError('unreachable', `Nucleo cannot be reached (${causeCode}).`);
    }
    const why = err.name === 'TimeoutError' ? 'no answer in time' : (causeCode || err.message);
    throw new NucleoError('no_answer', `Nucleo gave no answer (${why}).`, { sent: null });
  }

  let data = null;
  try {
    data = JSON.parse(text);
  } catch (e) {
    data = null;
  }

  if (!response.ok) {
    const error = (data && data.error) || {};
    const message = error.message || `HTTP ${response.status}`;
    const info = { status: response.status, code: error.code };
    if (response.status === 401 || response.status === 403) {
      throw new NucleoError('refused', `Nucleo refused the MFF server: ${message}`, info);
    }
    if (response.status < 500) throw new NucleoError('rejected', message, info);
    throw new NucleoError('server_error', `Nucleo failed: ${message}`, { ...info, sent: null });
  }
  if (!data || typeof data !== 'object') {
    throw new NucleoError('bad_answer', 'Nucleo sent an answer that could not be read.', { status: response.status, sent: null });
  }
  return data;
}

module.exports = { NucleoError, readSettings, callNucleo };
