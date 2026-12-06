// Settings of the cryoSPARC page, from the module's configuration
// (MODULE_CRYOEM_CRYOSPARC_* in core's one .env, read through
// coreApi.getModuleConfig()): the cryoSPARC account and which actions are
// switched on. Hosts and account details live only there, never in this code.
// Which folders MFF works in is not a setting: see ../folders/folders.js.
const os = require('os');
const { cleanPath } = require('./paths');
const { readMicroscopes } = require('../export/microscopeEvidence');

const ACTIONS = ['detach', 'clear', 'delete'];
// a name usable in a call's path and as a field of a record
const CALL_NAME = /^[a-z][a-z0-9_]{0,60}$/;
// "a, b" as folder paths; what is not an absolute, tidy path is left out
const folderList = value => String(value || '').split(',').map(s => s.trim())
  .map(s => (s ? cleanPath(s) : null)).filter(Boolean);

// Every message about a setting names it exactly as it is written, and the file.
const ENV_FILE = 'App_backend/.env';
const setting = key => `MODULE_CRYOEM_${key}`;
const settingIn = key => `${setting(key)} in ${ENV_FILE}`;
const RESTART = 'then restart MFF\'s backend';
// "A", "A and B", "A, B and C"
const andList = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]);
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

// "a missing table" as MariaDB says it
const NO_SUCH_TABLE = 1146;
const missingTable = err => {
  const name = /(cryoem_[a-z0-9_]+)/.exec(err.sqlMessage || err.message || '');
  return `A database table of the CryoEM module is missing${name ? ` (${name[1]})` : ''}. Apply the module's ` +
    'schema: Setup → Preferences → Database → Apply Schema for CryoEM.';
};

// The sign-in and every call carry secrets, and cryoSPARC's own port is plain
// HTTP: so plain HTTP is accepted only to this same machine.
function checkUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch (e) {
    return { error: `${settingIn('CRYOSPARC_URL')} is not a web address.` };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { error: `${settingIn('CRYOSPARC_URL')} must not hold a name, password or query.` };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) {
    return { error: `${settingIn('CRYOSPARC_URL')} must be https, or http to this same machine (127.0.0.1).` };
  }
  return { url: url.href.replace(/\/+$/, '') };
}

// where people open cryoSPARC's web pages, for links in e-mails. Nothing is
// set by hand: it is the machine of the cryoSPARC connection MFF already uses,
// at cryoSPARC's base port (its API is two ports above it), over plain http,
// which is what cryoSPARC's web page speaks. The optional CRYOSPARC_WEB_URL
// replaces all of that. '' when it cannot be worked out
const BASE_PORT_BELOW_API = 2;
function webAddress(override, apiUrl, hostname) {
  const given = String(override || '').trim();
  if (given) {
    try {
      const url = new URL(given);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return '';
      return url.href.replace(/\/+$/, '');
    } catch (e) {
      return '';
    }
  }
  try {
    const api = new URL(apiUrl);
    const port = Number(api.port);
    if (!port || port <= BASE_PORT_BELOW_API) return '';
    // this same machine: the name it is known by, not 127.0.0.1
    const host = LOCAL_HOSTS.includes(api.hostname) ? (String(hostname || '').includes('.') ? hostname : '') : api.hostname;
    return host ? `http://${host}:${port - BASE_PORT_BELOW_API}` : '';
  } catch (e) {
    return '';
  }
}

function readConfig(coreApi) {
  let raw = {};
  try {
    raw = (coreApi.getModuleConfig && coreApi.getModuleConfig()) || {};
  } catch (e) {
    raw = {};
  }
  let connection = null;
  let connectionProblem = '';
  const email = String(raw.CRYOSPARC_EMAIL || '').trim();
  const passwordHash = String(raw.CRYOSPARC_PASSWORD_SHA256 || '').trim().toLowerCase();
  const unset = [
    ['CRYOSPARC_URL', String(raw.CRYOSPARC_URL || '').trim()],
    ['CRYOSPARC_EMAIL', email],
    ['CRYOSPARC_PASSWORD_SHA256', passwordHash]
  ].filter(([, value]) => !value).map(([key]) => setting(key));
  if (unset.length) {
    connectionProblem = `${andList(unset)} ${unset.length > 1 ? 'are' : 'is'} not set in ${ENV_FILE}, so ` +
      `cryoSPARC's records cannot be read. Set ${unset.length > 1 ? 'them' : 'it'}, ${RESTART}.`;
  } else if (!/^[0-9a-f]{64}$/.test(passwordHash)) {
    connectionProblem = `${settingIn('CRYOSPARC_PASSWORD_SHA256')} must be the 64-character SHA-256 of the password.`;
  } else {
    const checked = checkUrl(String(raw.CRYOSPARC_URL).trim());
    if (checked.error) connectionProblem = checked.error;
    else {
      // read-only sharing is not part of every cryoSPARC: where a site's has it,
      // this names it. '' (or not a plain name): there is none
      const name = String(raw.CRYOSPARC_READONLY_NAME || '').trim();
      connection = { url: checked.url, email, passwordHash, readOnlyName: CALL_NAME.test(name) ? name : '' };
    }
  }

  const switchedOn = String(raw.CRYOSPARC_ACTIONS || '').split(',').map(s => s.trim().toLowerCase())
    .filter(s => ACTIONS.includes(s));
  const testPath = raw.CRYOSPARC_TEST_PATH ? cleanPath(String(raw.CRYOSPARC_TEST_PATH).trim()) : null;

  return {
    connection,
    connectionProblem,
    switchedOn,
    testPath,
    // the cryoSPARC user name that exported jobs are to belong to; '' if not said
    exportAccount: String(raw.CRYOSPARC_EXPORT_ACCOUNT || '').trim(),
    webUrl: webAddress(raw.CRYOSPARC_WEB_URL, connection && connection.url, os.hostname()),
    // folders that hold one folder per research group
    groupFolders: folderList(raw.CRYOSPARC_GROUP_FOLDERS),
    // the MFF user name copied on every export e-mail; '' for nobody
    mailCopy: String(raw.EXPORT_MAIL_COPY || '').trim().toLowerCase(),
    // the facility's microscopes, for the AI chat to tell where data came from; none unless set
    ...(({ microscopes, problem }) => ({ microscopes, microscopesProblem: problem }))(readMicroscopes(raw.MICROSCOPES))
  };
}

module.exports = { readConfig, checkUrl, setting, settingIn, ACTIONS, ENV_FILE, RESTART, NO_SUCH_TABLE, missingTable };
