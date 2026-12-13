// The export's cryoSPARC calls. MFF signs in with the cryoSPARC account in the
// server settings, which can do anything there, so the limit is here: each
// client makes only the requests in its own list.
//   createProbeClient  the check: reads only, besides the sign-in
//   createWriter       an export: those and the reads it needs, and the few calls
//                      that create, connect, share and queue (WRITES)
// The only DELETEs take a person's access to a project away, while an export
// runs in it (it is given back at the end), and put one job parameter back to its
// default. A job is cleared only to run a 2D Classification the AI made again with
// other settings. Nothing kills, deletes, detaches or moves, nothing changes an
// owner or a user, and no other request can be sent. A call that writes is never
// sent twice.
//
// The token stays in memory. Neither it nor the password hash is ever logged,
// returned or put into an error message, and no part of a reply is either.
const { CryosparcError } = require('../cryosparc/client');
const { resultsOf, localResolutionOf } = require('./jobResults');
const { statsOf, paramsOf, registerOf, eventsOf, errorOf } = require('./jobStats');
const { trimJob, runRecordOf } = require('./workspaceSummary');

const REGISTER_KEPT = new Map();
const REGISTER_KEEP_MS = 30 * 60 * 1000;
const REGISTER_MAX = 300;
const NO_FOLDER = 'Choose the folder for the new project.';

const ROUTES = Object.freeze({
  signIn: ['POST', '/token'],
  version: ['GET', '/'],
  me: ['GET', '/users/me'],
  targets: ['GET', '/resources/targets'],
  browse: ['GET', '/instance/files:browse']
});
// what an export reads besides
const READS = Object.freeze({
  // the list of calls this cryoSPARC has, asked without signing in
  schema: ['GET', '/openapi.json'],
  users: ['GET', '/users/'],
  projects: ['GET', '/projects/'],
  project: ['GET', '/projects/{project}'],
  workspaces: ['GET', '/projects/workspaces'],
  jobs: ['GET', '/projects/jobs'],
  job: ['GET', '/projects/{project}/jobs/{job}'],
  // the log a job shows in cryoSPARC: where it says its local resolution
  events: ['GET', '/projects/{project}/jobs/{job}/events'],
  // the types of jobs with their parameters' titles and defaults
  register: ['GET', '/projects/{project}:register']
});
const WRITES = Object.freeze({
  createProject: ['POST', '/projects/'],
  createWorkspace: ['POST', '/projects/{project}/workspaces'],
  createJob: ['POST', '/projects/{project}/workspaces/{workspace}/jobs'],
  connect: ['POST', '/projects/{project}/jobs/{job}/inputs/{input}'],
  enqueue: ['POST', '/projects/{project}/jobs/{job}:enqueue'],
  // only ever a 2D Classification the AI made in a run of its own (routes/aiJobs.js)
  clearJob: ['POST', '/projects/{project}/jobs/{job}:clear'],
  setParam: ['PUT', '/projects/{project}/jobs/{job}/params/{param}'],
  resetParam: ['DELETE', '/projects/{project}/jobs/{job}/params/{param}'],
  addFullAccess: ['POST', '/projects/{project}/users_with_access/{user}'],
  removeFullAccess: ['DELETE', '/projects/{project}/users_with_access/{user}']
});
// read-only sharing, where a site's cryoSPARC has it: its name is a setting
// (connection.readOnlyName, ../cryosparc/config.js), used in the call's path and
// as the field of a project's record
const readOnlyWrite = name => (name ? {
  addReadOnly: ['POST', `/projects/{project}/${name}/{user}`],
  removeReadOnly: ['DELETE', `/projects/{project}/${name}/{user}`]
} : {});
// what each part of a path may look like. All come from cryoSPARC's own replies
const PARTS = {
  project: /^P\d{1,9}$/,
  workspace: /^W\d{1,9}$/,
  job: /^J\d{1,9}$/,
  user: /^[0-9a-f]{24}$/,
  // cryoSPARC's own names: Exposure Sets takes "exposures_A"
  input: /^[A-Za-z][A-Za-z0-9_]{0,60}$/,
  param: /^[A-Za-z][A-Za-z0-9_]{0,60}$/
};
const readOnlyPath = name => `/projects/{project_uid}/${name}/{user_id}`;
const TOKEN_SECONDS = 3600;
const WAIT_MS = 30000;
// cryoSPARC takes about a minute for 3,500 links
const BROWSE_WAIT_MS = 8 * 60 * 1000;
// making a project or a job writes on its disc
const WRITE_WAIT_MS = 2 * 60 * 1000;
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;
// answers that say cryoSPARC did not do what was asked
const REFUSALS = [400, 401, 403, 404, 409, 422];

const unreadable = what => { throw new CryosparcError(`cryoSPARC's ${what} could not be read.`); };

function pathOf(template, parts) {
  return template.replace(/\{([a-z]+)\}/g, (all, name) => {
    const value = String(parts[name] === undefined ? '' : parts[name]);
    if (!PARTS[name] || !PARTS[name].test(value)) {
      const what = name === 'input' ? 'name of a job input' : `${name} number`;
      throw Object.assign(new CryosparcError(`MFF will not send an unusable ${what}.`), { unsent: true });
    }
    return value;
  });
}

// the sign-in and the sending, for the routes of one list
function createSession(connection, routes, { fetchImpl = fetch, waitMs = WAIT_MS } = {}) {
  let token = null;

  // sensitive: a reply's own words are kept out of errors
  async function send(name, { parts = {}, query, headers = {}, body, wait = waitMs, detail = false } = {}) {
    const [method, template] = routes[name];
    const url = new URL(connection.url + pathOf(template, parts));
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
        signal: limit
      });
      reply = await response.text();
    } catch (err) {
      throw new CryosparcError(limit.aborted ? 'cryoSPARC did not answer in time.' : 'cryoSPARC did not answer.');
    }
    if (!response.ok) {
      throw new CryosparcError(`cryoSPARC answered ${response.status}${detail ? saidWhy(reply) : ''}.`, response.status);
    }
    try {
      return JSON.parse(reply);
    } catch (err) {
      throw new CryosparcError('cryoSPARC\'s answer could not be read.', response.status);
    }
  }

  // why cryoSPARC refused, where it says so in a short sentence of its own
  function saidWhy(reply) {
    try {
      const said = JSON.parse(reply).detail;
      if (typeof said !== 'string' || (token && said.includes(token)) || said.includes(connection.passwordHash)) return '';
      return `: ${said.replace(/\p{Cc}+/gu, ' ').slice(0, 300)}`;
    } catch (err) {
      return '';
    }
  }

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

  const bearer = () => ({ Authorization: `Bearer ${token}` });

  // a read with the token; if that has run out, signs in once more and asks again
  async function read(name, options = {}) {
    if (!token) await signIn();
    const ask = () => send(name, { ...options, headers: bearer() });
    try {
      return await ask();
    } catch (err) {
      if (err.status !== 401) throw err;
      await signIn();
      return ask();
    }
  }

  // One call that changes something, sent once whatever happens. The error says
  // whether cryoSPARC clearly refused (nothing was done) or the outcome is open.
  async function write(name, { parts, query, body } = {}) {
    if (!token) {
      try {
        await signIn();
      } catch (err) {
        // nothing was sent
        err.refused = true;
        throw err;
      }
    }
    try {
      return await send(name, {
        parts,
        query,
        headers: body === undefined ? bearer() : { ...bearer(), 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        wait: Math.max(waitMs, WRITE_WAIT_MS),
        detail: true
      });
    } catch (err) {
      // what MFF itself would not send was not done either
      err.refused = !!err.unsent || REFUSALS.includes(err.status);
      throw err;
    }
  }

  return { send, signIn, read, write };
}

function probeCalls({ send, signIn, read }, browseWaitMs) {
  return {
    signIn,
    // asked before signing in: no token goes with it
    async version() {
      const answer = await send('version');
      if (!answer || typeof answer.version !== 'string') unreadable('version');
      return answer.version.slice(0, 40);
    },
    // who MFF is signed in as. The reply holds tokens and more: only the number,
    // the name and whether it is an administrator leave this function
    async me() {
      const user = await read('me');
      if (!user || typeof user.name !== 'string') unreadable('account');
      const roles = (user.roles && user.roles.__global_roles__) || [];
      return { id: String(user._id || ''), name: user.name.slice(0, 120), admin: Array.isArray(roles) && roles.includes('admin') };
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
    async browse(pattern) {
      const answer = await read('browse', { query: [['abs_path_glob', pattern]], wait: browseWaitMs });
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

function createProbeClient(connection, { fetchImpl, waitMs, browseWaitMs = BROWSE_WAIT_MS } = {}) {
  return probeCalls(createSession(connection, ROUTES, { fetchImpl, waitMs }), browseWaitMs);
}

// cryoSPARC keeps the record of what was deleted: said only where it is so
const gone = record => (record.deleted === true || record.deleting === true ? { deleted: true } : {});
const textOf = (value, max = 4000) => (typeof value === 'string' ? value.slice(0, max) : '');
const listOf = value => (Array.isArray(value) ? value.map(String) : []);

// a project's record, with only what the export uses
function projectOf(record, readOnlyName) {
  if (!record || typeof record.uid !== 'string' || !record._id) unreadable('project record');
  const busy = ['deleted', 'deleting', 'archived', 'archiving', 'detached', 'detaching', 'moving', 'is_cleanup_in_progress']
    .filter(flag => record[flag] === true);
  return {
    id: String(record._id),
    uid: record.uid,
    title: textOf(record.title, 500),
    description: textOf(record.description),
    dir: textOf(record.project_dir),
    ownerId: String(record.owner_user_id || ''),
    fullAccess: listOf(record.users_with_access),
    readOnly: listOf(readOnlyName ? record[readOnlyName] : null),
    // 'deleted' or 'detached' when cryoSPARC says so, else ''
    removed: record.deleted === true || record.deleting === true ? 'deleted'
      : (record.detached === true || record.detaching === true ? 'detached' : ''),
    archived: record.archived === true,
    createdAt: textOf(record.created_at, 40),
    // why nothing can be added to it now: '' if it can
    unusable: busy.length ? `it is ${busy[0].replace('is_cleanup_in_progress', 'being cleared').replace(/_/g, ' ')}` : ''
  };
}

function workspaceOf(record) {
  if (!record || typeof record.uid !== 'string') unreadable('workspace record');
  return {
    ...gone(record),
    uid: record.uid,
    title: textOf(record.title, 500),
    description: textOf(record.description),
    createdAt: textOf(record.created_at, 40),
    // null where cryoSPARC's record does not say
    jobCount: Number.isInteger(record.num_jobs) ? record.num_jobs : null
  };
}

// a job, with only what the export uses. Its record also holds the whole cluster
// script: that stays here
function jobOf(record) {
  if (!record || typeof record.uid !== 'string' || !record.spec) unreadable('job record');
  const connections = {};
  for (const [name, input] of Object.entries(record.spec.inputs || {})) {
    connections[name] = ((input && input.connections) || []).map(c => ({ job: String(c.job_uid), output: String(c.output) }));
  }
  const items = {};
  for (const [name, output] of Object.entries(record.spec.outputs || {})) {
    if (output && Number.isInteger(output.num_items)) items[name] = output.num_items;
  }
  const errors = []
    .concat((record.errors_run || []).map(e => (e && (e.message || e.warning)) || ''))
    .filter(e => typeof e === 'string' && e);
  return {
    ...gone(record),
    uid: record.uid,
    type: textOf(record.spec.type, 100),
    title: textOf(record.title, 500),
    description: textOf(record.description),
    createdAt: textOf(record.created_at, 40),
    startedAt: textOf(record.started_at, 40),
    endedAt: textOf(record.completed_at, 40),
    // when it failed or was killed, else ''
    stoppedAt: textOf(record.failed_at || record.killed_at, 40),
    status: textOf(record.status, 40),
    queueStatus: textOf(record.queue_status, 60),
    queueMessage: textOf(record.queue_message, 300),
    error: textOf(errors.length ? errors[errors.length - 1] : '', 500),
    // the cryoSPARC user the record says made it, '' where it does not say
    createdById: typeof record.created_by_user_id === 'string' && PARTS.user.test(record.created_by_user_id) ? record.created_by_user_id : '',
    workspaces: (Array.isArray(record.workspace_uids) ? record.workspace_uids : [])
      .map(String).filter(w => PARTS.workspace.test(w)),
    queuedAt: textOf(record.queued_at, 40),
    run: runRecordOf(record),
    lane: textOf(record.queued_to_lane, 100),
    gpus: record.spec.resource_spec && Number.isInteger(record.spec.resource_spec.gpu) ? record.spec.resource_spec.gpu : null,
    buildErrors: (record.build_errors || []).map(e => textOf((e && e.message) || String(e), 300)),
    params: record.spec.params || {},
    connections,
    items
  };
}

const IMPORT_TYPES = ['import_movies', 'import_micrographs'];
// an import job and the path it names ('' where it names none)
function importOf(record) {
  if (!record || typeof record.uid !== 'string' || typeof record.project_uid !== 'string') unreadable('job record');
  const params = (record.spec && record.spec.params) || {};
  return {
    project: record.project_uid,
    uid: record.uid,
    type: textOf(record.spec && record.spec.type, 100),
    workspaces: listOf(record.workspace_uids),
    path: textOf(params.blob_paths, 4096)
  };
}

function createWriter(connection, { fetchImpl, waitMs, browseWaitMs = BROWSE_WAIT_MS } = {}) {
  const { readOnlyName = '' } = connection || {};
  const session = createSession(connection, { ...ROUTES, ...READS, ...WRITES, ...readOnlyWrite(readOnlyName) },
    { fetchImpl, waitMs });
  const { send, read, write } = session;
  const asProject = record => projectOf(record, readOnlyName);

  // every record of a list: cryoSPARC returns 100 unless asked for more
  async function pages(name, filters, convert, what) {
    const records = [];
    let after = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query = [...filters, ['order', 1], ['limit', PAGE_SIZE]];
      if (after) query.push(['after', after]);
      const batch = await read(name, { query });
      if (!Array.isArray(batch)) unreadable(what);
      records.push(...batch);
      if (batch.length < PAGE_SIZE) return records.map(convert);
      const next = batch[batch.length - 1] && batch[batch.length - 1]._id;
      if (!next || next === after) break;
      after = next;
    }
    throw new CryosparcError(`cryoSPARC's ${what} could not be read to its end.`);
  }

  const orNull = async act => {
    try {
      return await act();
    } catch (err) {
      if (err.status === 404) return null;
      throw err;
    }
  };

  // titles and defaults of one job type's parameters: the register is large, so each type is kept a while
  async function registerFor(project, type) {
    const key = `${connection.url} ${type}`;
    const known = REGISTER_KEPT.get(key);
    if (known && Date.now() - known.at < REGISTER_KEEP_MS) return known.params;
    const params = registerOf(await read('register', { parts: { project } }), type);
    if (params) {
      if (REGISTER_KEPT.size >= REGISTER_MAX) REGISTER_KEPT.delete(REGISTER_KEPT.keys().next().value);
      REGISTER_KEPT.set(key, { at: Date.now(), params });
    }
    return params;
  }

  return {
    ...probeCalls(session, browseWaitMs),
    // whether this cryoSPARC can share a project read-only: the setting names the
    // call and cryoSPARC's list of calls has it
    async hasReadOnlySharing() {
      if (!readOnlyName) return false;
      const schema = await send('schema');
      if (!schema || typeof schema.paths !== 'object') unreadable('list of calls');
      const path = readOnlyPath(readOnlyName);
      return !!(schema.paths[path] && schema.paths[path].post);
    },
    // the people of cryoSPARC. Its reply holds far more than leaves here
    async users() {
      const list = await read('users');
      if (!Array.isArray(list)) unreadable('list of users');
      return list.filter(u => u && typeof u.name === 'string' && PARTS.user.test(String(u._id))).map(u => ({
        id: String(u._id),
        login: u.name.slice(0, 120),
        name: [u.first_name, u.last_name].filter(v => typeof v === 'string' && v).join(' ').slice(0, 200),
        // to find the person's MFF account; it never reaches the browser
        emails: (Array.isArray(u.emails) ? u.emails : [])
          .map(e => e && e.address).filter(e => typeof e === 'string').slice(0, 5)
      }));
    },
    // attached projects of one owner
    projectsOf: ownerId => pages('projects', [['owner_user_id', ownerId], ['archived', false], ['detached', false]],
      asProject, 'list of projects'),
    // every project cryoSPARC lists, whatever its state: one call, to see which of an
    // export's projects are still there
    allProjects: () => pages('projects', [], asProject, 'list of projects'),
    // every project that is not deleted: attached, detached and archived (each
    // list is asked for by itself, as cryoSPARC leaves out the last two unless asked)
    async everyProject() {
      const byId = new Map();
      for (const archived of [false, true]) {
        for (const detached of [false, true]) {
          for (const p of await pages('projects', [['archived', archived], ['detached', detached]], asProject, 'list of projects')) {
            byId.set(p.id, p);
          }
        }
      }
      return [...byId.values()];
    },
    // the import jobs of every project, with the path each names
    importJobs: () => pages('jobs', IMPORT_TYPES.map(type => ['type', type]), importOf, 'list of import jobs'),
    // the jobs of one workspace, with only what a summary uses (workspaceSummary.js)
    // every job of one project, in the summary's shape (with its result files)
    projectRecords: uid => pages('jobs', [['project_uid', uid]], record => trimJob(record) || unreadable('job record'), 'list of jobs'),
    workspaceRecords: (uid, workspace) => pages('jobs', [['project_uid', uid], ['workspace_uid', workspace]],
      record => trimJob(record) || unreadable('job record'), 'list of jobs'),
    // the titles and defaults of one job type's parameters, or null
    registerOf: registerFor,
    // null only when cryoSPARC says there is none
    project: uid => orNull(async () => asProject(await read('project', { parts: { project: uid } }))),
    // one job with its result files (the summary's shape); null if there is none
    jobRecord: (uid, job) => orNull(async () => trimJob(await read('job', { parts: { project: uid, job } })) || unreadable('job record')),
    workspaces: uid => pages('workspaces', [['project_uid', uid]], workspaceOf, 'list of workspaces'),
    jobsIn: (uid, workspace) => pages('jobs', [['project_uid', uid], ['workspace_uid', workspace]], jobOf, 'list of jobs'),
    // every job of one project
    // back to building: outputs and log go, inputs and settings stay; never its descendants
    clearJob: (uid, job) => write('clearJob', { parts: { project: uid, job }, query: [['descendants', 'false']] }),
    setParam: (uid, job, param, value) => write('setParam', { parts: { project: uid, job, param }, body: value }),
    resetParam: (uid, job, param) => write('resetParam', { parts: { project: uid, job, param } }),
    jobsOfProject: uid => pages('jobs', [['project_uid', uid]], jobOf, 'list of jobs'),
    // these jobs of one project; one that is gone is simply not in the answer
    jobsNamed: (uid, jobUids) => pages('jobs', [['project_uid', uid], ...jobUids.map(j => ['uid', j])], jobOf, 'list of jobs'),
    job: (uid, job) => orNull(async () => jobOf(await read('job', { parts: { project: uid, job } }))),
    // a job and its numbers; null if there is none
    jobResults: (uid, job) => orNull(async () => {
      const record = await read('job', { parts: { project: uid, job } });
      return { ...jobOf(record), results: resultsOf(record), stats: statsOf(record) };
    }),
    // a job with its numbers and settings, for the chain behind a final job. A setting named
    // in `wanted` that the record leaves at its default is listed with that default
    jobFacts: (uid, job, wanted = []) => orNull(async () => {
      const record = await read('job', { parts: { project: uid, job } });
      const one = jobOf(record);
      let register = null;
      try {
        register = await registerFor(uid, one.type);
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
      }
      const left = wanted.filter(name => register && register[name] && Object.prototype.hasOwnProperty.call(register[name], 'default')
        && !Object.prototype.hasOwnProperty.call(one.params, name));
      return {
        ...one,
        version: textOf(record.version, 40),
        params: [...paramsOf(record.spec.params, register),
          ...paramsOf(Object.fromEntries(left.map(name => [name, register[name].default])), register)],
        results: resultsOf(record),
        stats: statsOf(record)
      };
    }),
    // a job with its parameters (with their titles and defaults), its errors and the last lines of its log
    jobDetails: (uid, job) => orNull(async () => {
      const record = await read('job', { parts: { project: uid, job } });
      const one = jobOf(record);
      const problems = [];
      let register = null;
      try {
        register = await registerFor(uid, one.type);
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
      }
      if (!register) problems.push('cryoSPARC\'s list of parameter titles and defaults could not be read, so which parameters were changed is not known.');
      let events = [];
      try {
        events = eventsOf(await read('events', { parts: { project: uid, job } }));
      } catch (err) {
        if (!(err instanceof CryosparcError)) throw err;
        problems.push('The job\'s log could not be read.');
      }
      return { ...one, error: errorOf(record), params: paramsOf(record.spec.params, register), events, problems };
    }),
    // only the local resolution leaves here, not the log
    localResolution: async (uid, job) => localResolutionOf(await read('events', { parts: { project: uid, job } })),

    // --- calls that change cryoSPARC ---
    // never without its folder: cryoSPARC is not to choose the place itself
    createProject: async ({ parent, title, description }) => {
      if (typeof parent !== 'string' || !parent.startsWith('/')) {
        throw Object.assign(new CryosparcError(NO_FOLDER), { refused: true });
      }
      return asProject(await write('createProject',
        { query: [['title', title], ['description', description], ['parent_dir', parent]] }));
    },
    createWorkspace: async (project, { title, description }) => workspaceOf(await write('createWorkspace',
      { parts: { project }, query: [['title', title], ['description', description]] })),
    createJob: async (project, workspace, { type, title, description, params }) => jobOf(await write('createJob',
      { parts: { project, workspace }, query: [['type', type], ['title', title], ['description', description]], body: params })),
    connect: async (project, job, input, from, output) => {
      await write('connect',
        { parts: { project, job, input }, query: [['source_job_uid', from], ['source_output_name', output]] });
    },
    // lane: null for a job that runs on cryoSPARC's own machine (curation)
    enqueue: async (project, job, lane) => {
      await write('enqueue', { parts: { project, job }, query: lane ? [['lane', lane]] : [] });
    },
    addFullAccess: async (project, user) => { await write('addFullAccess', { parts: { project, user } }); },
    addReadOnly: async (project, user) => { await write('addReadOnly', { parts: { project, user } }); },
    // while an export runs in a project that is there already (runs.js)
    removeFullAccess: async (project, user) => { await write('removeFullAccess', { parts: { project, user } }); },
    removeReadOnly: async (project, user) => {
      if (!readOnlyName) throw Object.assign(new CryosparcError('This cryoSPARC has no read-only sharing.'), { refused: true });
      await write('removeReadOnly', { parts: { project, user } });
    }
  };
}

module.exports = { createProbeClient, createWriter, ROUTES, READS, WRITES };
