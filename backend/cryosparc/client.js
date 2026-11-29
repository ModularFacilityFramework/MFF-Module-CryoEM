// The only place that talks to cryoSPARC, over its HTTP API. cryoSPARC cannot
// limit what MFF's account may do, so the limit is here: this file offers the
// calls the page needs and no general one. The only calls that change anything
// are the actions at the end, used by actions.js alone; none is ever repeated.
//
// The sign-in token stays in memory. Neither it nor the password hash is ever
// logged, returned to a caller or put into an error message.
const PAGE_SIZE = 1000;
const MAX_PAGES = 100;
// answers that say cryoSPARC did not start what was asked
const REFUSALS = [400, 401, 403, 404, 409, 422];

class CryosparcError extends Error {
  // status: cryoSPARC's HTTP status, or 0 when there was no answer
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}

function detailText(body) {
  const detail = body && body.detail;
  if (typeof detail === 'string') return detail.slice(0, 300);
  return detail ? JSON.stringify(detail).slice(0, 300) : '';
}

function createClient(connection, { fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  let token = null;
  let signingIn = null;

  async function send(method, route, { query, headers = {}, body } = {}) {
    const url = new URL(connection.url + route);
    for (const [key, value] of query || []) url.searchParams.append(key, String(value));
    let response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body,
        // a redirect is never followed: it could take the token elsewhere
        redirect: 'manual',
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      throw new CryosparcError('cryoSPARC did not answer.');
    }
    let data = null;
    try {
      const text = await response.text();
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      if (response.ok) throw new CryosparcError('cryoSPARC\'s answer could not be read.', response.status);
    }
    return { status: response.status, ok: response.ok, data };
  }

  function signIn() {
    if (!signingIn) {
      signingIn = (async () => {
        const answer = await send('POST', '/token', {
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ username: connection.email, password: connection.passwordHash }).toString()
        });
        if (!answer.ok || !answer.data || typeof answer.data.access_token !== 'string') {
          throw new CryosparcError('cryoSPARC refused MFF\'s sign-in.', answer.status);
        }
        token = answer.data.access_token;
      })().finally(() => { signingIn = null; });
    }
    return signingIn;
  }

  // A read. If the token has expired, signs in once more and asks again.
  async function read(route, query) {
    if (!token) await signIn();
    const ask = () => send('GET', route, { query, headers: { Authorization: `Bearer ${token}` } });
    let answer = await ask();
    if (answer.status === 401) {
      token = null;
      await signIn();
      answer = await ask();
    }
    if (!answer.ok) {
      const detail = detailText(answer.data);
      throw new CryosparcError(`cryoSPARC answered ${answer.status}${detail ? `: ${detail}` : ''}.`, answer.status);
    }
    return answer.data;
  }

  function toCount(data) {
    const value = typeof data === 'number' ? data : data && data.count;
    if (!Number.isInteger(value) || value < 0) throw new CryosparcError('cryoSPARC\'s count could not be read.');
    return value;
  }

  // An action: a fresh sign-in first, so an old token cannot be the reason, then
  // one call. It is not repeated whatever happens. The error says whether
  // cryoSPARC clearly refused (nothing started) or the outcome is open.
  async function act(method, route) {
    token = null;
    try {
      await signIn();
    } catch (err) {
      // nothing was sent
      err.refused = true;
      throw err;
    }
    const answer = await send(method, route, { headers: { Authorization: `Bearer ${token}` } });
    if (!answer.ok) {
      const detail = detailText(answer.data);
      const error = new CryosparcError(`cryoSPARC answered ${answer.status}${detail ? `: ${detail}` : ''}.`, answer.status);
      error.refused = REFUSALS.includes(answer.status);
      throw error;
    }
  }

  const count = async (route, query) => toCount(await read(route, query));

  // What must all be zero before a project is acted on. cryoSPARC refuses a busy
  // project only for some actions, so MFF asks for all of them.
  const ACTIVITY = [
    { what: 'job(s) launched, started, running or waiting', route: '/projects/jobs/count',
      query: ['launched', 'started', 'running', 'waiting'].map(s => ['status', s]) },
    { what: 'job(s) being deleted', route: '/projects/jobs/count', query: [['deleting', true]] },
    { what: 'job(s) being imported', route: '/projects/jobs/count', query: [['import_status', 'importing']] },
    { what: 'workspace(s) being deleted', route: '/projects/workspaces/count', query: [['deleting', true]] },
    { what: 'live session(s) active', route: '/projects/sessions/count',
      query: ['running', 'compacting', 'restoring'].map(s => ['status', s]) }
  ];
  const QUEUED = { what: 'job(s) queued', route: '/projects/jobs/count', query: [['status', 'queued']] };

  // Every record with these two flags. cryoSPARC returns 100 unless asked for
  // more, so the pages are followed and the total is checked.
  async function projectsWith(archived, detached) {
    const filters = [['archived', archived], ['detached', detached]];
    const records = [];
    let after = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = [...filters, ['order', 1], ['limit', PAGE_SIZE]];
      if (after) query.push(['after', after]);
      const batch = await read('/projects/', query);
      if (!Array.isArray(batch)) throw new CryosparcError('cryoSPARC\'s project list could not be read.');
      records.push(...batch);
      if (batch.length < PAGE_SIZE) {
        const expected = toCount(await read('/projects/count', filters));
        if (expected > records.length) {
          throw new CryosparcError(`cryoSPARC listed ${records.length} of ${expected} projects.`);
        }
        return records;
      }
      after = batch[batch.length - 1]._id;
      if (!after) break;
    }
    throw new CryosparcError('cryoSPARC\'s project list could not be read to its end.');
  }

  return {
    // live, detached and archived records. All four lists must succeed: a part
    // of the records would make the others look deleted.
    async allProjects() {
      const byId = new Map();
      for (const archived of [false, true]) {
        for (const detached of [false, true]) {
          for (const record of await projectsWith(archived, detached)) {
            if (!record || typeof record.uid !== 'string' || !record._id) {
              throw new CryosparcError('cryoSPARC\'s project list holds a record without an identity.');
            }
            byId.set(String(record._id), record);
          }
        }
      }
      return [...byId.values()];
    },
    async instanceUid() {
      const uid = await read('/config/instance_uid');
      if (typeof uid !== 'string' || !uid) throw new CryosparcError('cryoSPARC\'s identity could not be read.');
      return uid;
    },
    // one record by number; null only when cryoSPARC says it is not found
    async project(uid) {
      try {
        return await read(`/projects/${encodeURIComponent(uid)}`);
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },
    user: id => read(`/users/${encodeURIComponent(id)}`),
    // MFF does not yet know which call gives cryoSPARC's version. Until it does,
    // this fails, and with it every action.
    async version() {
      throw new CryosparcError('MFF does not yet know how to read cryoSPARC\'s version.');
    },
    // what keeps a project busy, as sentences; throws if any count fails
    async activity(uid, { countQueued }) {
      const problems = [];
      for (const check of countQueued ? [...ACTIVITY, QUEUED] : ACTIVITY) {
        const found = await count(check.route, [['project_uid', uid], ...check.query]);
        if (found) problems.push(`${uid} is busy: ${found} ${check.what}.`);
      }
      return problems;
    },
    // --- calls that change cryoSPARC ---
    detach: uid => act('POST', `/projects/${encodeURIComponent(uid)}:detach`)
  };
}

module.exports = { createClient, CryosparcError };
