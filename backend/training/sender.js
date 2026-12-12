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
// the session code is an HMAC of the project with the module's own secret.
// Nothing in cryoSPARC or on the discs is changed.
const { createHash, createHmac, randomBytes } = require('crypto');
const { AREA, keyOf } = require('./examples');

const TYPES = ['select_2D', 'curate_exposures_v2'];
const PASS_EXAMPLES = 400;
const BATCH = 40;
const BATCH_BYTES = 40 * 1024 * 1024;
const LIST_TIMEOUT_MS = 5 * 60 * 1000;
const IMAGE_TIMEOUT_MS = 10 * 60 * 1000;
// an answer that says the example itself is refused: recorded, not sent again
const REFUSED = [400, 409, 413, 422];

const sha = data => createHash('sha256').update(data).digest('hex');
const today = now => new Date(now).toISOString().slice(0, 10);
// a UUID (version 4 form) that is the same for the same example each time, so a
// retry is known as one, and leads back to nothing without the module's secret
function exampleId(secret, key) {
  const h = createHmac('sha256', secret).update(`id\n${key}`).digest('hex');
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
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

// meta.json of one example (format 1)
function metaOf(candidate, img, { id, session, version, now }) {
  const raw = Buffer.from(img.raw, 'base64');
  const marked = Buffer.from(img.marked, 'base64');
  return {
    meta: {
      format: 1,
      id,
      area: AREA,
      task: candidate.task,
      session,
      source: { app: 'cryoem', kind: 'module', version },
      captured: candidate.day || today(now),
      label: candidate.label,
      labelledBy: candidate.labelledBy,
      acquisition: candidate.acquisition,
      processing: { ...candidate.processing, software: 'cryoSPARC' },
      raw: { file: 'raw.mrc', type: 'application/x-mrc', sha256: sha(raw), bytes: raw.length, width: img.width, height: img.height, bits: 32, channels: 1 },
      marked: { file: 'marked.jpg', type: 'image/jpeg', sha256: sha(marked), bytes: marked.length, width: img.markedWidth, height: img.markedHeight }
    },
    raw,
    marked
  };
}

// send(example) -> { ok, status, error }: example is { meta, raw: Buffer, marked: Buffer }
function createTrainingSender({
  pool, readConfig, clientFor, testedVersions, run, folders, mountsReader, mountOf, sameDisc, blockedReason,
  send, version = '', now = Date.now, log = console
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
          await store.record(f.key, exampleId(secret, f.key), byKey.get(f.key).task, 'refused', `image not read: ${f.why}`, now());
          report.failed += 1;
        }
        for (const img of made.done) {
          const candidate = byKey.get(img.key);
          const id = exampleId(secret, img.key);
          const example = metaOf(candidate, img, { id, session, version, now: now() });
          const answer = await send(example);
          if (answer && answer.ok) {
            await store.record(img.key, id, candidate.task, 'sent', '', now());
            report.sent += 1;
            budget -= 1;
          } else if (answer && REFUSED.includes(answer.status)) {
            await store.record(img.key, id, candidate.task, 'refused', answer.error || `HTTP ${answer.status}`, now());
            report.refused += 1;
          } else {
            // the AI module is away or busy: stop, the rest goes next time
            report.stoppedBy = `the AI module did not take the example: ${(answer && (answer.error || `HTTP ${answer.status}`)) || 'no answer'}`;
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

module.exports = { createTrainingSender, createTrainingStore, metaOf, exampleId };
