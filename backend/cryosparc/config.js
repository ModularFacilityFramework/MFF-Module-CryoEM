// Settings of the cryoSPARC page, from the module's configuration
// (MODULE_CRYOEM_CRYOSPARC_* in core's one .env, read through
// coreApi.getModuleConfig()). Hosts, folders and account details live only
// there, never in this code.
const { cleanPath } = require('./paths');

const ACTIONS = ['detach', 'clear', 'delete'];

// Every message about a setting names it exactly as it is written, and the file.
const ENV_FILE = 'App_backend/.env';
const setting = key => `MODULE_CRYOEM_${key}`;
const settingIn = key => `${setting(key)} in ${ENV_FILE}`;
const RESTART = 'then restart MFF\'s backend';
// "A", "A and B", "A, B and C"
const andList = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list[0]);
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

const NO_PLACES = `Nothing can be added: ${setting('FOLDER_PLACES')} is not set in ${ENV_FILE}. ` +
  `Set it to the places folders may be added from, ${RESTART}.`;

// "a missing table" as MariaDB says it
const NO_SUCH_TABLE = 1146;
const missingTable = err => {
  const name = /(cryoem_[a-z0-9_]+)/.exec(err.sqlMessage || err.message || '');
  return `A database table of the CryoEM module is missing${name ? ` (${name[1]})` : ''}. Apply the module's ` +
    'schema: Setup → Preferences → Database → Apply Schema for CryoEM.';
};

// "a, b" -> ['/a', '/b']; entries that are not usable absolute paths are listed
// in `bad`, as { key, entry }
function pathList(value, bad, key) {
  const paths = [];
  for (const entry of String(value || '').split(',')) {
    if (!entry.trim()) continue;
    const clean = cleanPath(entry.trim());
    if (clean) paths.push(clean);
    else bad.push({ key, entry: entry.trim() });
  }
  return [...new Set(paths)];
}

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

function readConfig(coreApi) {
  let raw = {};
  try {
    raw = (coreApi.getModuleConfig && coreApi.getModuleConfig()) || {};
  } catch (e) {
    raw = {};
  }
  const bad = [];
  const roots = pathList(raw.CRYOSPARC_ROOTS, bad, 'CRYOSPARC_ROOTS');
  const mounts = pathList(raw.CRYOSPARC_MOUNTS, bad, 'CRYOSPARC_MOUNTS');
  const exclude = pathList(raw.CRYOSPARC_EXCLUDE, bad, 'CRYOSPARC_EXCLUDE');
  const badPaths = bad.map(({ key, entry }) => `Not a usable folder path in ${settingIn(key)}: "${entry}". ` +
    "Until it is corrected and MFF's backend restarted, no folder is looked at.");
  const problems = [...badPaths];
  if (!roots.length && !String(raw.CRYOSPARC_ROOTS || '').trim()) {
    problems.push(`${setting('CRYOSPARC_ROOTS')} is not set in ${ENV_FILE}: only folders added with "Add folder" ` +
      `are searched, and no files can be removed anywhere. Set it to the project folders to search, ${RESTART}.`);
  }
  if (!mounts.length && !String(raw.CRYOSPARC_MOUNTS || '').trim()) {
    problems.push(`${setting('CRYOSPARC_MOUNTS')} is not set in ${ENV_FILE}: MFF cannot tell when an expected disc ` +
      `is not mounted. Set it to the mount points that must be there, ${RESTART}.`);
  }

  // A bad exclusion must not silently open up what it was meant to protect.
  const unsafe = bad.length > 0;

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
    else connection = { url: checked.url, email, passwordHash };
  }

  const switchedOn = String(raw.CRYOSPARC_ACTIONS || '').split(',').map(s => s.trim().toLowerCase())
    .filter(s => ACTIONS.includes(s));
  const testPath = raw.CRYOSPARC_TEST_PATH ? cleanPath(String(raw.CRYOSPARC_TEST_PATH).trim()) : null;

  return {
    roots: unsafe ? [] : roots,
    // a folder entry that cannot be read: no disc work may rely on the lists
    unsafe,
    mounts,
    exclude,
    problems,
    badPaths,
    connection,
    connectionProblem,
    switchedOn,
    testPath
  };
}

module.exports = { readConfig, checkUrl, pathList, setting, settingIn, ACTIONS, ENV_FILE, RESTART, NO_PLACES, NO_SUCH_TABLE, missingTable };
