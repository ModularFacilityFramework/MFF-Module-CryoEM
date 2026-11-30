// The only place that talks to cryoSPARC, over its HTTP API. cryoSPARC cannot
// limit what MFF's account may do, so the limit is here: this file offers the
// calls the page needs and no general one. The only calls that change anything
// are the actions at the end, used by actions.js alone; none is ever repeated.
//
// The sign-in token stays in memory. Neither it nor the password hash is ever
// logged, returned to a caller or put into an error message.
const PAGE_SIZE = 1000;
const MAX_PAGES = 100;
// a page of 1000 whole jobs is tens of megabytes and takes cryoSPARC a while
const JOBS_TIMEOUT_MS = 3 * 60 * 1000;
const MAX_JOB_PAGES = 500;
const clearNotice = uid => `Clearing intermediate results for all jobs in ${uid}`;
// cryoSPARC runs on this same machine; this covers rounding only
const CLOCK_SLACK_MS = 2000;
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

// the names of the settings cryoSPARC's job register marks as paths, by job type
function pathSettings(register) {
  const types = new Map();
  const all = new Set();
  const isPath = spec => !!spec && (spec.format === 'path' || isPath(spec.items) ||
    (Array.isArray(spec.anyOf) && spec.anyOf.some(isPath)));
  for (const job of (register && Array.isArray(register.specs) ? register.specs : [])) {
    const names = Object.keys((job && job.params) || {}).filter(name => isPath(job.params[name]));
    types.set(job.type, names);
    names.forEach(name => all.add(name));
  }
  if (!all.size) throw new CryosparcError('cryoSPARC\'s list of job settings could not be read.');
  return { types, all: [...all] };
}

// The paths one job names that can lead outside its own project: its path
// settings, and result files recorded by a full path (or one climbing out).
function jobPathValues(job, settings) {
  if (!job || typeof job.project_uid !== 'string' || typeof job.uid !== 'string' || !job.spec) {
    throw new CryosparcError('cryoSPARC\'s job list holds a job that could not be read.');
  }
  const values = [];
  const params = job.spec.params || {};
  // a type the register does not list: every setting known to be a path
  for (const name of settings.types.get(job.spec.type) || settings.all) {
    for (const value of [].concat(params[name])) if (typeof value === 'string' && value) values.push(value);
  }
  for (const output of Object.values(job.spec.outputs || {})) {
    for (const result of (output && output.results) || []) {
      for (const file of (result && result.metafiles) || []) {
        if (typeof file === 'string' && (file.startsWith('/') || file.split('/').includes('..'))) values.push(file);
      }
    }
  }
  return values;
}

function createClient(connection, { fetchImpl = fetch, timeoutMs = 30000 } = {}) {
  let token = null;
  let signingIn = null;

  async function send(method, route, { query, headers = {}, body, wait = timeoutMs } = {}) {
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
        signal: AbortSignal.timeout(wait)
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
  async function read(route, query, { wait } = {}) {
    if (!token) await signIn();
    const ask = () => send('GET', route, { query, wait, headers: { Authorization: `Bearer ${token}` } });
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
  async function act(method, route, query) {
    token = null;
    try {
      await signIn();
    } catch (err) {
      // nothing was sent
      err.refused = true;
      throw err;
    }
    const answer = await send(method, route, { query, headers: { Authorization: `Bearer ${token}` } });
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
    // which account MFF signs in with: its id only leaves here
    async ownId() {
      const me = await read('/users/me');
      if (!me || !me._id) throw new CryosparcError('cryoSPARC did not say which account MFF signs in with.');
      return String(me._id);
    },
    async version() {
      const version = await read('/config/version');
      if (typeof version !== 'string' || !version) throw new CryosparcError('cryoSPARC\'s version could not be read.');
      return version;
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
    // what cryoSPARC says a delete would remove from its records
    async previewDelete(uid) {
      const data = await read(`/projects/${encodeURIComponent(uid)}:preview_delete`);
      if (!data || !Array.isArray(data.jobs) || !Array.isArray(data.workspaces)) {
        throw new CryosparcError('cryoSPARC\'s list of what would be deleted could not be read.');
      }
      return data;
    },
    // The paths that all jobs of all projects name: [{ uid, job, value }]. Every
    // job is read whole (cryoSPARC can send no part of it), so this takes
    // minutes. All of them or an error. `anyUid` is a project to ask the job
    // register through; the register is the same for all.
    async jobSettings(anyUid) {
      const settings = pathSettings(await read(`/projects/${encodeURIComponent(anyUid)}:register`));
      // counted first: jobs added while reading then do not make it fail
      const expected = toCount(await read('/projects/jobs/count'));
      const found = new Map();
      let jobs = 0;
      let after = null;
      for (let page = 0; page < MAX_JOB_PAGES; page += 1) {
        const query = [['order', 1], ['limit', PAGE_SIZE]];
        if (after) query.push(['after', after]);
        const batch = await read('/projects/jobs', query, { wait: JOBS_TIMEOUT_MS });
        if (!Array.isArray(batch)) throw new CryosparcError('cryoSPARC\'s job list could not be read.');
        jobs += batch.length;
        for (const job of batch) {
          for (const value of jobPathValues(job, settings)) {
            const key = `${job.project_uid}\n${value}`;
            if (!found.has(key)) found.set(key, { uid: job.project_uid, job: job.uid, value });
          }
        }
        if (batch.length < PAGE_SIZE) {
          if (expected > jobs) throw new CryosparcError(`cryoSPARC listed ${jobs} of ${expected} jobs.`);
          return [...found.values()];
        }
        const next = batch[batch.length - 1]._id;
        if (!next || next === after) break;
        after = next;
      }
      throw new CryosparcError('cryoSPARC\'s job list could not be read to its end.');
    },
    // Whether cryoSPARC's notice for a clear asked at or after `since` (ms) says
    // success. Its percentage can read 100 while it is still running.
    async clearFinished(uid, since) {
      const notices = await read('/notifications/', [['project_uid', uid], ['order', -1], ['limit', 100]]);
      if (!Array.isArray(notices)) throw new CryosparcError('cryoSPARC\'s notices could not be read.');
      // newest first
      const notice = notices.find(n => n && n.message === clearNotice(uid) &&
        Date.parse(n.created_at) >= since - CLOCK_SLACK_MS);
      return !!notice && notice.status === 'success';
    },
    // --- calls that change cryoSPARC ---
    detach: uid => act('POST', `/projects/${encodeURIComponent(uid)}:detach`),
    // final results are always kept: not a choice
    clearIntermediates: uid => act('POST', `/projects/${encodeURIComponent(uid)}/intermediate_results:clear`,
      [['always_keep_final', true]]),
    // attached: jobs, the whole folder and the records. Detached: the records.
    deleteProject: uid => act('DELETE', `/projects/${encodeURIComponent(uid)}`)
  };
}

module.exports = { createClient, CryosparcError };
