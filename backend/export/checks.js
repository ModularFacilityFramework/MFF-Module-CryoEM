// The export's check: it changes nothing anywhere, and an export can only be
// started from one that passed. It asks
// cryoSPARC whether MFF's sign-in and lane are fit for an export, looks at what
// the movie pattern matches on disc, has cryoSPARC say what it would match, and
// returns the values an import would be given. It takes minutes with thousands
// of movies, so it runs after the request has been answered. Checks are kept in
// memory only: after a restart they are run again.
const { randomUUID } = require('crypto');
const path = require('path').posix;
const { runWorker } = require('../cryosparc/runWorker');
const { createProbeClient } = require('./client');
const { prefill } = require('./prefill');

// the cryoSPARC releases the calls were worked out on
const TESTED_VERSIONS = ['v5.1.2'];
const DISC_TIMEOUT_MS = 5 * 60 * 1000;
const MAX_RUNNING = 2;
const KEEP = 30;
const KEEP_MS = 24 * 60 * 60 * 1000;
// a file changed within this long may still be arriving
const FRESH_MS = 60 * 60 * 1000;
// how long a finished check still allows an export to be started from it
const TICKET_MS = 60 * 60 * 1000;
// the steps an export cannot do without
const NEEDED = ['version', 'account', 'lane', 'match', 'headers', 'browse'];
// what motion correction wrote per movie in recent jobs here
const MOTION_BYTES = { low: 73e6, high: 280e6 };

const STEPS = [
  ['version', 'cryoSPARC answers, in a tested version'],
  ['account', 'MFF signs in to cryoSPARC'],
  ['lane', 'Cluster lane'],
  ['match', 'Movies found on disc'],
  ['headers', 'Acquisition values read'],
  ['browse', 'cryoSPARC finds the same movies'],
  ['parent', 'Folder for a new project']
];

// what a match that cannot be imported is, each followed by how many
const REFUSED = {
  outside: 'leading outside the dataset folder',
  excluded_folder: 'leading into a folder of excluded movies',
  missing: 'leading nowhere',
  unreadable: 'that could not be looked at',
  not_a_file: 'that are not files'
};

// why the one file asked for was not opened
const NOT_OPENED = {
  outside: 'it leads outside the dataset folder',
  excluded_folder: 'it leads into a folder of excluded movies',
  missing: 'it is not there',
  unreadable: 'it could not be looked at',
  not_a_file: 'it is not a file'
};

const count = n => n.toLocaleString('en-GB');
const some = (n, one) => `${count(n)} ${one}${n === 1 ? '' : 's'}`;
function size(bytes) {
  const units = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];
  let amount = bytes;
  let unit = 0;
  while (amount >= 999.5 && unit < units.length - 1) { amount /= 1000; unit += 1; }
  return `${amount.toFixed(unit === 0 || amount >= 100 ? 0 : 1)} ${units[unit]}`;
}

class Busy extends Error {
  constructor(message, checkId = null) {
    super(message);
    this.checkId = checkId;
  }
}

function createExportChecks({
  run = runWorker, clientFor = createProbeClient, now = Date.now, log = console, discTimeoutMs = DISC_TIMEOUT_MS
} = {}) {
  const checks = new Map();
  const running = () => [...checks.values()].filter(c => c.finishedAt === null);

  function forget() {
    const done = [...checks.values()].filter(c => c.finishedAt !== null).sort((a, b) => a.finishedAt - b.finishedAt);
    let extra = checks.size - KEEP;
    for (const check of done) {
      if (extra > 0 || now() - check.finishedAt > KEEP_MS) {
        checks.delete(check.id);
        extra -= 1;
      }
    }
  }

  const set = (check, key, status, text) => Object.assign(check.steps.find(s => s.key === key), { status, text });

  // sign-in, account and lane. Resolves a signed-in client, or null
  async function cryosparc(check, config) {
    const skip = (keys, why) => keys.forEach(key => set(check, key, 'skipped', why));
    if (!config.connection) {
      set(check, 'version', 'fail', config.connectionProblem);
      skip(['account', 'lane'], 'cryoSPARC is not set up.');
      return null;
    }
    const client = clientFor(config.connection);
    set(check, 'version', 'running', '');
    try {
      const version = await client.version();
      if (!TESTED_VERSIONS.includes(version)) {
        // the sign-in is not sent to a cryoSPARC the calls were not worked out on
        set(check, 'version', 'fail', `cryoSPARC reports version ${version}. The export was worked out on ` +
          `${TESTED_VERSIONS.join(', ')} only, so MFF did not sign in.`);
        skip(['account', 'lane'], 'The version is not a tested one.');
        return null;
      }
      set(check, 'version', 'ok', `cryoSPARC ${version}.`);
    } catch (err) {
      set(check, 'version', 'fail', err.message);
      skip(['account', 'lane'], 'cryoSPARC did not answer.');
      return null;
    }
    set(check, 'account', 'running', '');
    try {
      await client.signIn();
      const me = await client.me();
      const wanted = config.exportAccount;
      if (!me.admin) {
        set(check, 'account', 'fail', `Signed in as "${me.name}", which is not a cryoSPARC administrator.`);
        skip(['lane'], 'The account is not the right one.');
        return null;
      }
      if (wanted && me.name !== wanted) {
        set(check, 'account', 'fail', `Signed in as "${me.name}", but exports are to belong to "${wanted}".`);
        skip(['lane'], 'The account is not the right one.');
        return null;
      }
      set(check, 'account', wanted ? 'ok' : 'warn', `Signed in as "${me.name}", a cryoSPARC administrator. ` +
        `Exported jobs would belong to this account and run as it.${wanted ? ''
          : ' MFF is not told which account that should be: check that it is the right one.'}`);
    } catch (err) {
      set(check, 'account', 'fail', err.message);
      skip(['lane'], 'MFF is not signed in.');
      return null;
    }
    set(check, 'lane', 'running', '');
    try {
      const lanes = (await client.targets()).filter(t => t.cluster);
      const fit = lanes.filter(t => t.asCreator);
      if (fit.length) {
        set(check, 'lane', 'ok', `${[...new Set(fit.map(t => t.lane))].join(', ')}: its jobs start as whoever created them.`);
      } else {
        set(check, 'lane', 'fail', lanes.length
          ? 'No cluster lane\'s command names the job\'s creator, so MFF cannot tell who jobs would run as.'
          : 'cryoSPARC has no cluster lane.');
      }
    } catch (err) {
      set(check, 'lane', 'fail', err.message);
    }
    return client;
  }

  async function disc(check, request) {
    set(check, 'match', 'running', 'Following the links one by one.');
    const { dataset, candidate, xml, gain, parent, rawFolders, home } = request;
    return run({
      task: 'exportCheck', dataset: dataset.path, pattern: candidate.pattern, xml, gain: gain || null,
      parent: parent || null, rawFolders, home
    }, { timeoutMs: discTimeoutMs });
  }

  function judgeMatch(check, candidate, answer) {
    if (!answer.dataset.ok) {
      set(check, 'match', 'fail', `The dataset folder cannot be used: ${answer.dataset.why}.`);
      return false;
    }
    const m = answer.match;
    const refused = Object.entries(m.refused).map(([why, n]) => `${REFUSED[why] || why}: ${count(n)}`);
    if (m.capped) {
      set(check, 'match', 'fail', `More than ${count(m.count)} files match: too many for one import.`);
      return false;
    }
    if (refused.length) {
      set(check, 'match', 'fail', 'Import Movies would also take matches that must not be imported ' +
        `(${refused.join('; ')}). Matches that are fine: ${count(m.count)}.`);
      return false;
    }
    if (!m.count) {
      set(check, 'match', 'fail', 'The pattern matches no file on disc.');
      return false;
    }
    const notes = [];
    if (m.count !== candidate.files) {
      notes.push(`MFF's records have ${count(candidate.files)}; the folder may have changed since it was scanned.`);
    }
    const empty = m.files.filter(([, bytes]) => bytes === 0).length;
    if (empty) notes.push(`Empty files among them: ${count(empty)}.`);
    if (m.newest && now() - m.newest < FRESH_MS) {
      notes.push('One was changed less than an hour ago: the transfer may not be finished, and Import Movies looks only once.');
    }
    set(check, 'match', notes.length ? 'warn' : 'ok',
      [`${some(m.count, 'movie')}, ${size(m.bytes)}.`, ...notes].join(' '));
    return true;
  }

  function judgeHeaders(check, answer, warnings) {
    if (!answer.dataset.ok) {
      set(check, 'headers', 'skipped', 'The dataset folder cannot be used.');
      return;
    }
    const problems = [];
    const say = (what, found) => {
      if (!found) problems.push(`No ${what} was found.`);
      else if (found.why) problems.push(`The ${what} was not opened: ${NOT_OPENED[found.why] || found.why}.`);
      else if (found.problem) problems.push(`The ${what} could not be read: ${found.problem}.`);
    };
    say('movie header', answer.movie);
    say('EPU XML', answer.xml);
    if (check.input.gain) say('gain reference\'s header', answer.gain);
    const all = [...problems, ...warnings];
    set(check, 'headers', all.length ? 'warn' : 'ok',
      all.join(' ') || 'From one EPU XML, one movie header and the gain reference\'s header.');
  }

  async function browse(check, client, request, answer, matched) {
    const skip = why => set(check, 'browse', 'skipped', why);
    if (!client) return skip('MFF is not signed in to cryoSPARC.');
    if (!matched) {
      return skip('cryoSPARC was not asked: it would follow every link the pattern matches, and the disc check did ' +
        'not pass.');
    }
    const full = path.join(request.dataset.path, request.candidate.pattern);
    if (/[?[\]\\]/.test(request.dataset.path) || request.dataset.path.includes('*')) {
      return set(check, 'browse', 'fail', 'The dataset folder\'s path holds a character cryoSPARC reads as a wildcard.');
    }
    set(check, 'browse', 'running', 'cryoSPARC takes about a minute for every 3,500 links.');
    try {
      const files = await client.browse(full);
      const bad = files.filter(f => f.type !== 'file' || f.error);
      const sizes = new Map(answer.match.files);
      const unknown = files.filter(f => !sizes.has(f.path)).length;
      const differing = files.filter(f => sizes.has(f.path) && sizes.get(f.path) !== f.size).length;
      const missed = sizes.size - (new Set(files.map(f => f.path).filter(p => sizes.has(p)))).size;
      const wrong = [];
      if (files.length !== sizes.size) wrong.push(`cryoSPARC matches ${count(files.length)}, MFF ${count(sizes.size)}.`);
      if (bad.length) {
        wrong.push(`Matches cryoSPARC cannot read as files: ${count(bad.length)}${bad[0].error ? ` (${bad[0].error})` : ''}.`);
      }
      if (unknown || missed) {
        wrong.push(`Names only cryoSPARC finds: ${count(unknown)}; only MFF: ${count(missed)}.`);
      }
      if (differing) wrong.push(`Files whose size differs: ${count(differing)}.`);
      if (wrong.length) return set(check, 'browse', 'fail', wrong.join(' '));
      return set(check, 'browse', 'ok', `cryoSPARC matches the same ${some(files.length, 'file')}, with the same sizes.`);
    } catch (err) {
      return set(check, 'browse', 'fail', err.message);
    }
  }

  function judgeParent(check, answer, estimate) {
    if (!check.input.parent) {
      set(check, 'parent', 'skipped', 'No folder was chosen.');
      return;
    }
    const found = answer.parent;
    if (!found || !found.ok) {
      set(check, 'parent', 'fail', `It cannot be used: ${found ? found.problem : 'it was not looked at'}.`);
      return;
    }
    const need = estimate ? ` Motion correction alone wrote ${size(estimate.low)} to ${size(estimate.high)} for as ` +
      'many movies in recent jobs.' : '';
    const status = !estimate || found.free >= estimate.high ? 'ok' : (found.free >= estimate.low ? 'warn' : 'fail');
    set(check, 'parent', status, `${size(found.free)} free of ${size(found.total)}.${need} Whether cryoSPARC can ` +
      'write there is not checked.');
  }

  async function perform(check, config, request) {
    const client = await cryosparc(check, config);
    let answer = null;
    try {
      answer = await disc(check, request);
    } catch (err) {
      set(check, 'match', 'fail', `The disc check failed: ${err.message}.`);
      for (const key of ['headers', 'browse', 'parent']) set(check, key, 'skipped', 'The disc check did not finish.');
      return;
    }
    const matched = judgeMatch(check, request.candidate, answer);
    // a gain kept outside the dataset comes as a full path, which stays itself
    const full = rel => path.resolve(request.dataset.path, rel);
    const filled = answer.dataset.ok ? prefill({
      pattern: full(request.candidate.pattern),
      gain: request.gain ? full(request.gain) : '',
      defects: request.defects.map(full)
    }, answer) : { values: [], warnings: [] };
    check.values = filled.values;
    judgeHeaders(check, answer, filled.warnings);
    const n = answer.match ? answer.match.count : 0;
    check.estimate = n ? { low: n * MOTION_BYTES.low, high: n * MOTION_BYTES.high } : null;
    judgeParent(check, answer, check.estimate);
    if (answer.match) {
      const { count: matches, bytes, newest, refused, examples, files } = answer.match;
      check.match = { count: matches, bytes, newest, refused, examples, first: files.length ? files[0][0] : '' };
    }
    await browse(check, client, request, answer, matched);
  }

  const view = check => ({
    id: check.id,
    datasetId: check.datasetId,
    input: check.input,
    startedAt: check.startedAt,
    finishedAt: check.finishedAt,
    steps: check.steps.map(s => ({ ...s })),
    match: check.match,
    values: check.values,
    estimate: check.estimate
  });

  return {
    // Starts one and answers at once. One per person, MAX_RUNNING in all.
    //   request  { dataset, candidate, xml, gain, defects, parent, rawFolders, home }
    start({ userId, config, request }) {
      forget();
      const active = running();
      const own = active.find(c => c.userId === userId);
      if (own) throw new Busy('A check of yours is still running.', own.id);
      if (active.length >= MAX_RUNNING) throw new Busy('Other checks are running. Try again in a few minutes.');
      const check = {
        id: randomUUID(),
        userId,
        datasetId: request.dataset.id,
        input: { candidate: request.candidate.key, pattern: request.candidate.pattern, gain: request.gain, parent: request.parent },
        startedAt: now(),
        finishedAt: null,
        steps: STEPS.map(([key, label]) => ({ key, label, status: 'waiting', text: '' })),
        match: null,
        values: [],
        estimate: null,
        request,
        used: false
      };
      checks.set(check.id, check);
      log.log(`[cryoem] export check ${check.id}: user ${userId}, dataset ${check.datasetId}`);
      check.done = perform(check, config, request)
        .catch(err => {
          log.error(`[cryoem] export check ${check.id}: ${err.stack || err.message}`);
          for (const step of check.steps) {
            if (step.status === 'waiting' || step.status === 'running') {
              Object.assign(step, { status: 'fail', text: 'The check failed on the server.' });
            }
          }
        })
        .finally(() => {
          check.finishedAt = now();
          const failed = check.steps.filter(s => s.status === 'fail').map(s => s.key);
          log.log(`[cryoem] export check ${check.id} finished${failed.length ? `, failed: ${failed.join(', ')}` : ''}`);
        });
      return view(check);
    },

    // a check of this person's, or null
    get(id, userId) {
      forget();
      const check = checks.get(String(id));
      return check && check.userId === userId ? view(check) : null;
    },

    // What an export may be started from: this person's finished check, passed,
    // recent and not used yet. { check, request } or { problem }
    //   newProject  the folder for it must have passed too
    ticket(id, userId, { datasetId, newProject }) {
      forget();
      const check = checks.get(String(id));
      const no = problem => ({ problem: `${problem} Run the check again.` });
      if (!check || check.userId !== userId || check.datasetId !== datasetId) return no('That check is not kept any more.');
      if (check.finishedAt === null) return { problem: 'The check is still running.' };
      if (check.used) return no('An export was started from that check already.');
      if (now() - check.finishedAt > TICKET_MS) return no('That check is more than an hour old.');
      const needed = newProject ? [...NEEDED, 'parent'] : NEEDED;
      const passed = key => ['ok', 'warn'].includes(check.steps.find(s => s.key === key).status);
      const failed = needed.filter(key => !passed(key));
      if (failed.length) {
        const labels = failed.map(key => check.steps.find(s => s.key === key).label);
        return no(`The check did not pass: ${labels.join('; ')}.`);
      }
      return { check: view(check), request: check.request };
    },

    use(id) {
      const check = checks.get(String(id));
      if (check) check.used = true;
    },

    // for the tests: resolves when the check has finished
    finished: id => (checks.has(id) ? checks.get(id).done : Promise.resolve())
  };
}

module.exports = { createExportChecks, Busy, TESTED_VERSIONS, MOTION_BYTES, STEPS, TICKET_MS };
