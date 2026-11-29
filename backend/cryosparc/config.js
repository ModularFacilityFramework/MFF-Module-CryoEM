// Settings of the cryoSPARC page, from the module's configuration
// (MODULE_CRYOEM_CRYOSPARC_* in core's one .env, read through
// coreApi.getModuleConfig()). Hosts, folders and account details live only
// there, never in this code.
const { cleanPath } = require('./paths');

const ACTIONS = ['detach', 'clear', 'delete'];
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]', '::1'];

// "a, b" -> ['/a', '/b']; entries that are not usable absolute paths are listed in `bad`
function pathList(value, bad) {
  const paths = [];
  for (const entry of String(value || '').split(',')) {
    if (!entry.trim()) continue;
    const clean = cleanPath(entry.trim());
    if (clean) paths.push(clean);
    else bad.push(entry.trim());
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
    return { error: 'CRYOSPARC_URL is not a web address.' };
  }
  if (url.username || url.password || url.search || url.hash) {
    return { error: 'CRYOSPARC_URL must not hold a name, password or query.' };
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.includes(url.hostname))) {
    return { error: 'CRYOSPARC_URL must be https, or http to this same machine (127.0.0.1).' };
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
  const roots = pathList(raw.CRYOSPARC_ROOTS, bad);
  const mounts = pathList(raw.CRYOSPARC_MOUNTS, bad);
  const exclude = pathList(raw.CRYOSPARC_EXCLUDE, bad);
  const problems = bad.map(entry => `Not a usable folder path in the cryoSPARC settings: ${entry}`);
  if (!roots.length) problems.push('CRYOSPARC_ROOTS is not set: there are no folders to search.');
  if (!mounts.length) problems.push('CRYOSPARC_MOUNTS is not set: the disc check cannot be made.');

  // A bad exclusion must not silently open up what it was meant to protect.
  const unsafe = bad.length > 0;

  let connection = null;
  let connectionProblem = '';
  const email = String(raw.CRYOSPARC_EMAIL || '').trim();
  const passwordHash = String(raw.CRYOSPARC_PASSWORD_SHA256 || '').trim().toLowerCase();
  if (!raw.CRYOSPARC_URL || !email || !passwordHash) {
    connectionProblem = 'The cryoSPARC account is not set up yet, so cryoSPARC\'s records cannot be read.';
  } else if (!/^[0-9a-f]{64}$/.test(passwordHash)) {
    connectionProblem = 'CRYOSPARC_PASSWORD_SHA256 must be the 64-character SHA-256 of the password.';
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
    connection,
    connectionProblem,
    switchedOn,
    testPath
  };
}

module.exports = { readConfig, checkUrl, pathList, ACTIONS };
