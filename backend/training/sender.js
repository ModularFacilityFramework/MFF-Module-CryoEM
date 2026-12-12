// Sends training examples from cryoSPARC results to the AI module's
// training-data bank (the user's order, 12/12/2026). A pass, run by a timer in
// the background:
//   1. reads cryoSPARC's projects and, for each project whose disc MFF knows and
//      has mounted, its completed Select 2D and Curate Exposures jobs not done yet;
//   2. has the disc worker list what each job can give (../training/examples.js)
//      and make the images of what has not been sent yet;
//   3. sends each example, one at a time, and records it (cryoem_training_sent),
//      so nothing is sent twice; a job whose examples have all gone is not read
//      again (cryoem_training_jobs).
// What is sent names no project, sample, person, cryoSPARC uid, title or path:
// the session key is an HMAC of the project with the module's own secret (the
// bank makes its own code from it). Nothing in cryoSPARC or on the discs is
// changed.
//
// The bank's API (AI module 0.1.167, its schema 1), through core as a person
// (callModuleAsUser, "ai" in the manifest's optionalCalls):
//   POST /external/training/uploads {bytes, sha256, type}, then
//        /uploads/:id/chunks {index, data} for a file too large to go inline
//   POST /external/training/examples  the example: 201, or 200 with duplicate
const { createHash, createHmac, randomBytes } = require('crypto');
const { AREA, keyOf } = require('./examples');

const TYPES = ['select_2D', 'curate_exposures_v2'];
const PASS_EXAMPLES = 400;
const BATCH = 40;
// refusals in a row, with nothing taken, that stop the pass: then the fault is
// more likely in what this module sends than in the examples
const REFUSALS_IN_A_ROW = 3;
const BATCH_BYTES = 40 * 1024 * 1024;
const LIST_TIMEOUT_MS = 5 * 60 * 1000;
const IMAGE_TIMEOUT_MS = 10 * 60 * 1000;
// an answer that says the example itself is refused: recorded, not sent again

const sha = data => createHash('sha256').update(data).digest('hex');
const marks = list => list.map(() => '?').join(',');

function createTrainingStore(pool) {
  return {
    async secret() {
      const rows = await pool.query('SELECT value FROM cryoem_training_state WHERE name = ?', ['secret']);
      if (rows.length) return rows[0].value;
      await pool.query('INSERT IGNORE INTO cryoem_training_state (name, value) VALUES (?, ?)', ['secret', randomBytes(32).toString('hex')]);
      return (await pool.query('SELECT value FROM cryoem_training_state WHERE name = ?', ['secret']))[0].value;
    },
    // Map key -> { id, state } of these examples already recorded
    async sent(keys) {
      const out = new Map();
      for (let i = 0; i < keys.length; i += 500) {
        const part = keys.slice(i, i + 500);
        const rows = await pool.query(`SELECT example_key, example_id, state FROM cryoem_training_sent WHERE example_key IN (${marks(part)})`, part);
        for (const r of rows) out.set(r.example_key, { id: r.example_id, state: r.state });
      }
      return out;
    },
    async record(key, id, task, state, why, at) {
      await pool.query(
        `INSERT INTO cryoem_training_sent (example_key, example_id, task, state, why, at) VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE state = VALUES(state), why = VALUES(why), at = VALUES(at)`,
        [key, id, task, state, String(why || '').slice(0, 500), at]
      );
    },
    async doneJobs(keys) {
      if (!keys.length) return new Set();
      const rows = await pool.query(`SELECT job_key FROM cryoem_training_jobs WHERE job_key IN (${marks(keys)})`, keys);
      return new Set(rows.map(r => r.job_key));
    },
    async jobDone(key, examples, at) {
      await pool.query('INSERT INTO cryoem_training_jobs (job_key, examples, at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE examples = VALUES(examples), at = VALUES(at)',
        [key, examples, at]);
    }
  };
}

// the example the bank takes (its schema 1), with the two files still to place
function exampleOf(candidate, img, { session, version }) {
  return {
    body: {
      schemaVersion: 1,
      area: AREA,
      task: candidate.task,
      source: { app: 'cryoem', ...(version ? { version } : {}) },
      ...(candidate.day ? { date: candidate.day } : {}),
      session,
      acquisition: candidate.acquisition,
      label: candidate.label,
      labelledBy: candidate.labelledBy,
      ...(candidate.autoLabel ? { autoLabel: candidate.autoLabel } : {})
    },
    raw: { bytes: Buffer.from(img.raw, 'base64'), type: 'image/tiff' },
    marked: { bytes: Buffer.from(img.marked, 'base64'), type: 'image/jpeg' }
  };
}

// a file small enough goes inline (core reads at most 1 MB of JSON from a
// module), a larger one in chunks first
const INLINE = 690 * 1000;
const BASE = '/external/training';

// Sends one example. { ok, status, error, id, duplicate, stop }: stop when the
// bank or core cannot take anything now (try again later), not stop and not ok
// when the bank refuses this example
async function sendExample(call, example) {
  const place = async file => {
    const data = file.bytes.toString('base64');
    if (data.length <= INLINE) return { data, type: file.type };
    const opened = await call('POST', `${BASE}/uploads`, { bytes: file.bytes.length, sha256: sha(file.bytes), type: file.type });
    if (!opened.ok) return { failed: opened };
    const size = opened.data.chunkBytes;
    for (let index = 0, at = 0; at < file.bytes.length; index += 1, at += size) {
      const sent = await call('POST', `${BASE}/uploads/${encodeURIComponent(opened.data.upload)}/chunks`,
        { index, data: file.bytes.subarray(at, at + size).toString('base64') });
      if (!sent.ok) return { failed: sent };
    }
    return { upload: opened.data.upload, type: file.type };
  };
  const answerOf = a => ({
    ok: false, status: a.status, error: a.error || (a.data && a.data.error) || `HTTP ${a.status}`,
    stop: a.status !== 400 || !!a.refused
  });
  const raw = await place(example.raw);
  if (raw.failed) return answerOf(raw.failed);
  const marked = await place(example.marked);
  if (marked.failed) return answerOf(marked.failed);
  const answer = await call('POST', `${BASE}/examples`, { ...example.body, raw, marked });
  if (answer.ok) return { ok: true, status: answer.status, id: answer.data && answer.data.id, duplicate: !!(answer.data && answer.data.duplicate) };
  return answerOf(answer);
}

// call(method, path, body) -> callModuleAsUser's answer, as the acting person;
// actor() -> that person's MFF id, or null when there is none yet
function createTrainingSender({
  pool, readConfig, clientFor, testedVersions, run, folders, mountsReader, mountOf, sameDisc, blockedReason,
  call, actor, version = '', now = Date.now, log = console
}) {
  const store = createTrainingStore(pool);
  let running = null;

  // the project's folder when MFF knows its disc and the disc is mounted; else null
  function reachable(dir, config, known, mounts) {
    if (!dir || blockedReason(dir, config)) return null;
    const folder = known.find(f => f.path === dir);
    if (!folder || !folder.share) return null;
    return sameDisc(mountOf(mounts, dir), folder) ? dir : null;
  }

  async function onePass({ limit = PASS_EXAMPLES } = {}) {
    const report = { projects: 0, jobs: 0, sent: 0, refused: 0, failed: 0, skipped: [], stoppedBy: '' };
    const userId = await actor();
    if (!userId) return { ...report, stoppedBy: 'no administrator or developer has opened the Classification view yet, so nobody can send for MFF' };
    const as = (method, route, body) => call(userId, method, route, body);
    const config = readConfig();
    if (!config.connection) return { ...report, stoppedBy: config.connectionProblem || 'no cryoSPARC connection' };
    const client = clientFor(config.connection);
    const csVersion = await client.version();
    if (!testedVersions.includes(csVersion)) return { ...report, stoppedBy: `cryoSPARC ${csVersion} is not a version these reads were worked out on` };
    await client.signIn();
    const secret = await store.secret();
    const [projects, known] = await Promise.all([client.everyProject(), folders()]);
    const mounts = mountsReader();
    let budget = limit;
    let refusedInARow = 0;
    for (const project of projects.sort((a, b) => Number(a.uid.slice(1)) - Number(b.uid.slice(1)))) {
      if (budget <= 0 || report.stoppedBy) break;
      if (project.removed || project.deleted) continue;
      const dir = reachable(project.dir, config, known, mounts);
      if (!dir) continue;
      const records = await client.projectRecords(project.uid);
      const wanted = records.filter(j => TYPES.includes(j.type) && j.status === 'completed' && !j.deleted);
      if (!wanted.length) continue;
      const jobKey = j => keyOf(project.uid, j.uid, '');
      const done = await store.doneJobs(wanted.map(jobKey));
      const open = wanted.filter(j => !done.has(jobKey(j)));
      if (!open.length) continue;
      report.projects += 1;
      // a Select 2D job also needs its 2D Classification job's settings
      const inputs = new Set(open.flatMap(j => j.inputs.filter(i => i.slot === 'templates').map(i => i.job)));
      const jobs = [...open, ...records.filter(j => inputs.has(j.uid))];
      let listed;
      try {
        listed = await run({ task: 'trainingCandidates', dir, project: project.uid, jobs }, { timeoutMs: LIST_TIMEOUT_MS });
      } catch (err) {
        report.skipped.push({ project: project.uid, why: err.message });
        continue;
      }
      const failedJobs = new Set(listed.skipped.map(s => s.job));
      report.skipped.push(...listed.skipped.map(s => ({ project: project.uid, job: s.job, why: s.why })));
      const recorded = await store.sent(listed.found.map(c => c.key));
      const todo = listed.found.filter(c => !recorded.has(c.key)).slice(0, budget);
      const session = createHmac('sha256', secret).update(`cryoem\n${project.uid}`).digest('hex').slice(0, 16);
      for (let i = 0; i < todo.length && !report.stoppedBy; i += BATCH) {
        const batch = todo.slice(i, i + BATCH);
        let made;
        try {
          made = await run({ task: 'trainingImages', dir, items: batch, maxBytes: BATCH_BYTES }, { timeoutMs: IMAGE_TIMEOUT_MS });
        } catch (err) {
          report.skipped.push({ project: project.uid, why: err.message });
          break;
        }
        const byKey = new Map(batch.map(c => [c.key, c]));
        for (const f of made.failed) {
          await store.record(f.key, '', byKey.get(f.key).task, 'refused', `image not read: ${f.why}`, now());
          report.failed += 1;
        }
        for (const img of made.done) {
          const candidate = byKey.get(img.key);
          const answer = await sendExample(as, exampleOf(candidate, img, { session, version }));
          if (answer.ok) {
            await store.record(img.key, String(answer.id || '').slice(0, 36), candidate.task, 'sent', answer.duplicate ? 'already in the bank' : '', now());
            report.sent += 1;
            budget -= 1;
            refusedInARow = 0;
          } else if (!answer.stop) {
            await store.record(img.key, '', candidate.task, 'refused', answer.error, now());
            report.refused += 1;
            refusedInARow += 1;
            if (refusedInARow >= REFUSALS_IN_A_ROW) {
              report.stoppedBy = `the AI module refused ${REFUSALS_IN_A_ROW} examples in a row: ${answer.error}`;
              break;
            }
          } else {
            // the AI module or core cannot take it now: stop, the rest goes next time
            report.stoppedBy = `the AI module did not take the example: ${answer.error}`;
            break;
          }
        }
        // made stops short when its size limit is reached: the rest goes in the next batch
        const handled = new Set([...made.done.map(d => d.key), ...made.failed.map(f => f.key)]);
        const left = batch.filter(c => !handled.has(c.key));
        if (left.length && !report.stoppedBy) todo.splice(i + BATCH, 0, ...left);
      }
      // a job is done once every example it gives is recorded
      const nowRecorded = await store.sent(listed.found.map(c => c.key));
      for (const job of open) {
        if (failedJobs.has(job.uid)) continue;
        const mine = listed.found.filter(c => c.job === job.uid);
        if (mine.every(c => nowRecorded.has(c.key))) {
          await store.jobDone(jobKey(job), mine.length, now());
          report.jobs += 1;
        }
      }
    }
    return report;
  }

  async function pass(options) {
    if (running) return running;
    running = onePass(options)
      .then(report => {
        if (report.sent || report.refused || report.failed || report.stoppedBy) {
          log.log(`[cryoem] training examples: ${report.sent} sent, ${report.refused} refused, ${report.failed} unreadable${report.stoppedBy ? `; stopped: ${report.stoppedBy}` : ''}`);
        }
        return report;
      })
      .finally(() => { running = null; });
    return running;
  }

  return { pass, store };
}

module.exports = { createTrainingSender, createTrainingStore, exampleOf, sendExample };
