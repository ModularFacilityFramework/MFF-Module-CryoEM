// The export check's cryoSPARC calls. MFF signs in with the cryoSPARC account in
// the server settings, which can do anything there, so the limit is here: this
// file makes only the requests listed in ROUTES, all of which read, besides the
// sign-in. Nothing in it creates, changes, queues or removes anything.
//
// The token stays in memory. Neither it nor the password hash is ever logged,
// returned or put into an error message, and no part of a reply is either.
const { CryosparcError } = require('../cryosparc/client');

const ROUTES = Object.freeze({
  signIn: ['POST', '/token'],
  version: ['GET', '/'],
  me: ['GET', '/users/me'],
  targets: ['GET', '/resources/targets'],
  browse: ['GET', '/instance/files:browse']
});
const TOKEN_SECONDS = 3600;
const WAIT_MS = 30000;
// cryoSPARC takes about a minute for 3,500 links
const BROWSE_WAIT_MS = 8 * 60 * 1000;

function createProbeClient(connection, { fetchImpl = fetch, waitMs = WAIT_MS, browseWaitMs = BROWSE_WAIT_MS } = {}) {
  let token = null;

  async function send(name, { query, headers = {}, body, wait = waitMs, signal } = {}) {
    const [method, route] = ROUTES[name];
    const url = new URL(connection.url + route);
    for (const [key, value] of query || []) url.searchParams.append(key, String(value));
    const limit = AbortSignal.timeout(wait);
    let response;
    let reply;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body,
        // a redirect is never followed: it could take the token elsewhere
        redirect: 'manual',
        signal: signal ? AbortSignal.any([signal, limit]) : limit
      });
      reply = await response.text();
    } catch (err) {
      throw new CryosparcError(limit.aborted ? 'cryoSPARC did not answer in time.' : 'cryoSPARC did not answer.');
    }
    if (!response.ok) throw new CryosparcError(`cryoSPARC answered ${response.status}.`, response.status);
    try {
      return JSON.parse(reply);
    } catch (err) {
      throw new CryosparcError('cryoSPARC\'s answer could not be read.', response.status);
    }
  }

  const unreadable = what => { throw new CryosparcError(`cryoSPARC's ${what} could not be read.`); };

  async function signIn() {
    token = null;
    let answer;
    try {
      answer = await send('signIn', {
        query: [['expires_in', TOKEN_SECONDS]],
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ username: connection.email, password: connection.passwordHash }).toString()
      });
    } catch (err) {
      throw new CryosparcError(err.status ? `cryoSPARC refused MFF's sign-in (${err.status}).` : err.message, err.status);
    }
    if (!answer || typeof answer.access_token !== 'string') unreadable('sign-in answer');
    token = answer.access_token;
  }

  // a read with the token; if that has run out, signs in once more and asks again
  async function read(name, options = {}) {
    if (!token) await signIn();
    const ask = () => send(name, { ...options, headers: { Authorization: `Bearer ${token}` } });
    try {
      return await ask();
    } catch (err) {
      if (err.status !== 401) throw err;
      await signIn();
      return ask();
    }
  }

  return {
    signIn,
    // asked before signing in: no token goes with it
    async version() {
      const answer = await send('version');
      if (!answer || typeof answer.version !== 'string') unreadable('version');
      return answer.version.slice(0, 40);
    },
    // who MFF is signed in as. The reply holds tokens and more: only the name and
    // whether it is an administrator leave this function
    async me() {
      const user = await read('me');
      if (!user || typeof user.name !== 'string') unreadable('account');
      const roles = (user.roles && user.roles.__global_roles__) || [];
      return { name: user.name.slice(0, 120), admin: Array.isArray(roles) && roles.includes('admin') };
    },
    // the lanes jobs can be queued to; their scripts stay here
    async targets() {
      const list = await read('targets');
      if (!Array.isArray(list)) unreadable('list of lanes');
      return list.map(t => {
        const config = (t && t.config) || {};
        return {
          lane: String((t && t.lane) || '').slice(0, 120),
          cluster: config.type === 'cluster',
          // the cluster command starts the job as whoever created it
          asCreator: /\bjob_creator\b/.test(String(config.qsub_cmd_tpl || ''))
        };
      }).filter(t => t.lane);
    },
    // what a wildcard matches, as cryoSPARC itself sees it
    async browse(pattern, { signal } = {}) {
      const answer = await read('browse', { query: [['abs_path_glob', pattern]], wait: browseWaitMs, signal });
      if (!answer || !Array.isArray(answer.files)) unreadable('file list');
      return answer.files.map(f => ({
        path: String((f && f.path_abs) || ''),
        size: Number((f && f.size) || 0),
        type: String((f && f.type) || ''),
        error: String((f && f.errmesg) || '').slice(0, 200)
      }));
    }
  };
}

module.exports = { createProbeClient, ROUTES };
