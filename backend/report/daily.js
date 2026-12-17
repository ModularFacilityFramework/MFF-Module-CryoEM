// CryoEM's part of MFF's daily report (coreApi.registerDailyReport), for one day
// that has ended: the sessions and movies collected in it, what went wrong in it,
// and movies per day. It reads only what is recorded already (the module's own
// tables and, through core, the state of its own Nucleo jobs): no disc is looked
// at and no scan is asked for. So movies are counted as the folders were last
// scanned, and the sentence says so when that was before the day ended.
//
// "Went wrong" is what ended badly inside that day: a CREMP import, copy or folder
// scan that failed, an export to cryoSPARC that stopped, a cryoSPARC job the AI
// started that failed. A state that goes on (broken links inside a dataset,
// storage that is away) is not an event of the day and is not counted.
const { createFolderStore } = require('../folders/store');
const { createEpuStore, hash } = require('../epu/store');
const { createEpuJobs } = require('../epu/jobs');
const { createScanJobs } = require('../rawdata/scanJobs');
const { KINDS } = require('../rawdata/kinds');

const MOVIE = KINDS.find(k => k.key === 'movie').code;
const HOUR = 3600000;
const GRAPH_DAYS = 14;
// an import or copy asked for longer ago than this is not asked about again
const JOB_DAYS = 30;
const ASK_MS = 4000;
const SLOW_S = 15;
// a folder's scan_state after a scan that looked at it
const LOOKED = ['ok', 'incomplete'];
const LINK = { label: 'CryoEM', path: '/dashboard?tab=cryoem' };

const two = n => String(n).padStart(2, '0');
const isoDay = date => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
const shownDay = date => `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
const count = n => Number(n).toLocaleString('en-GB');
const some = (n, one, many = `${one}s`) => `${count(n)} ${n === 1 ? one : many}`;
const marks = list => list.map(() => '?').join(',');

function dailyReport(coreApi, { log = console } = {}) {
  const pool = coreApi.pool;
  const folders = createFolderStore(pool);
  const epuStore = createEpuStore(pool);
  const epuJobs = createEpuJobs(coreApi, { askMs: ASK_MS, log });
  const rawScans = createScanJobs(coreApi, { lookTimeout: ASK_MS, log });
  const epuScans = createScanJobs(coreApi, { lookTimeout: ASK_MS, log, task: 'epu_scan', keyPrefix: 'cryoem:epu-folder' });
  const select = (sql, values) => pool.query(`SET STATEMENT max_statement_time=${SLOW_S} FOR ${sql}`, values);

  // the movies dated from `since` to `to` that are still there, by dataset and hour
  async function movies(rawFolders, since, to) {
    if (!rawFolders.length) return [];
    const rows = await select(
      `SELECT s.id AS dataset_id, s.name AS name, FLOOR(f.mtime / ${HOUR}) AS hour, COUNT(*) AS n
       FROM cryoem_rd_datasets s
       JOIN cryoem_rd_dirs d ON d.dataset_id = s.id
       JOIN cryoem_rd_files f ON f.dir_id = d.id
       WHERE s.folder_id IN (${marks(rawFolders)}) AND s.gone_since IS NULL AND (s.scanned_at IS NULL OR s.scanned_at >= ?)
         AND d.gone_since IS NULL AND d.mtime >= ?
         AND f.kind = ? AND f.gone_since IS NULL AND f.mtime >= ? AND f.mtime < ?
       GROUP BY s.id, s.name, hour`,
      [...rawFolders.map(f => f.id), since, since, MOVIE, since, to]
    );
    return rows.map(r => ({ dataset: Number(r.dataset_id), name: r.name, at: Number(r.hour) * HOUR, n: Number(r.n) }));
  }

  // sessions of that day that are in an EPU folder and not copied to Raw data yet
  async function waitingSessions(epuFolders, from, to, names) {
    if (!epuFolders.length) return 0;
    const sessions = (await epuStore.sessions(epuFolders.map(f => f.id)))
      .filter(s => s.isEpu && s.goneSince === null && s.newestAt >= from && s.newestAt < to && !names.has(s.name));
    if (!sessions.length) return 0;
    const copied = new Set();
    for (const job of await epuStore.jobs()) {
      if (job.kind === 'copy' && job.settled && job.settled.state === 'done') copied.add(hash(job.sourcePath));
    }
    for (const event of await epuStore.events()) {
      if (event.kind === 'copy' && event.state === 'succeeded' && event.sourcePath) copied.add(hash(event.sourcePath));
    }
    return sessions.filter(s => !copied.has(hash(s.path))).length;
  }

  // the imports and copies that ended inside the day and failed, or left files behind
  async function failedJobs(from, to) {
    const rows = (await epuStore.jobs()).filter(j => j.coreJobId && j.requestedAt < to && j.requestedAt >= from - JOB_DAYS * 24 * HOUR);
    const asked = await epuJobs.statuses(rows.filter(j => !j.settled).map(j => j.coreJobId));
    const failed = { import: 0, copy: 0 };
    await Promise.all(rows.map(async job => {
      const last = job.settled || asked.jobs.get(job.coreJobId);
      const ended = last && last.finishedAt ? Date.parse(last.finishedAt) : NaN;
      if (!(ended >= from && ended < to)) return;
      let results = last.results;
      if (last.state === 'done' && !job.settled) results = (await epuJobs.results(job.coreJobId)).results;
      if (last.state === 'failed' || (last.state === 'done' && results && results.failed > 0)) failed[job.kind] += 1;
    }));
    return failed;
  }

  // folders whose scan failed inside the day
  async function failedScans(lists, from, to) {
    const inDay = at => at >= from && at < to;
    let failed = 0;
    for (const [scans, list] of lists) {
      if (!list.length) continue;
      const { jobs } = await scans.latest(list);
      failed += list.filter(folder => {
        const job = jobs.get(folder.id);
        return (folder.scanState === 'error' && inDay(folder.scanFinishedAt)) ||
          !!(job && job.state === 'failed' && inDay(Date.parse(job.finishedAt)));
      }).length;
    }
    return failed;
  }

  // exports to cryoSPARC that stopped inside the day: each is told to its person
  // by an e-mail written at that moment (export/runs.js). One the checks refused
  // before anything was made is not a processing error
  async function failedExports(from, to) {
    const rows = await select(
      `SELECT COUNT(DISTINCT m.export_id) AS n FROM cryoem_cs_export_mails m
       JOIN cryoem_cs_exports e ON e.id = m.export_id
       WHERE (m.mark LIKE 'ended %' OR m.mark LIKE 'jobs failed:%') AND m.created_at >= ? AND m.created_at < ?
         AND NOT (e.status = 'failed' AND e.step = 'preflight')`,
      [from, to]
    );
    return Number(rows[0].n);
  }

  // cryoSPARC jobs started by the AI (in a run, or from the chat) that failed
  async function failedAiJobs(from, to) {
    const steps = await select(
      `SELECT s.id AS id, s.job_uid AS job_uid, r.project_uid AS project_uid FROM cryoem_cs_ai_run_steps s
       JOIN cryoem_cs_ai_runs r ON r.id = s.run_id
       WHERE s.status = 'failed' AND s.kind <> 'export' AND s.ended_at >= ? AND s.ended_at < ?`,
      [from, to]
    );
    const chat = await select(
      `SELECT id, job_uid, project_uid FROM cryoem_cs_ai_jobs WHERE status = 'failed' AND updated_at >= ? AND updated_at < ?`,
      [from, to]
    );
    // a job of a run is in both tables: once
    const key = (row, table) => (row.job_uid ? `${row.project_uid} ${row.job_uid}` : `${table} ${row.id}`);
    return new Set([...steps.map(r => key(r, 'step')), ...chat.map(r => key(r, 'job'))]).size;
  }

  return async function build({ from, to }) {
    const start = from.getTime();
    const end = to.getTime();
    const since = new Date(from.getFullYear(), from.getMonth(), from.getDate() - (GRAPH_DAYS - 1)).getTime();
    const [raw, epu] = await Promise.all([folders.list('rawdata'), folders.list('epu')]);

    const found = await movies(raw, since, end);
    const ofDay = found.filter(m => m.at >= start);
    const total = ofDay.reduce((sum, m) => sum + m.n, 0);
    const sessions = new Set(ofDay.map(m => m.dataset)).size;
    // "today so far", asked for by hand: a scan made today is as late as can be
    const today = shownDay(from) === shownDay(new Date());
    // raw data folders not looked at since the day ended (today: not looked at today)
    const behind = raw.filter(f => !(LOOKED.includes(f.scanState) && f.scanStartedAt >= (today ? start : end))).length;

    const [waiting, jobs, scans, exports, aiJobs] = await Promise.all([
      waitingSessions(epu, start, end, new Set(ofDay.map(m => m.name))),
      failedJobs(start, end),
      failedScans([[rawScans, raw], [epuScans, epu]], start, end),
      failedExports(start, end),
      failedAiJobs(start, end)
    ]);
    const problems = [
      [jobs.import, some(jobs.import, 'import from EPU failed', 'imports from EPU failed')],
      [jobs.copy, some(jobs.copy, 'copy from EPU failed or left files behind', 'copies from EPU failed or left files behind')],
      [scans, some(scans, 'folder scan failed', 'folder scans failed')],
      [exports, some(exports, 'export to cryoSPARC stopped', 'exports to cryoSPARC stopped')],
      [aiJobs, some(aiJobs, 'cryoSPARC job started by the AI failed', 'cryoSPARC jobs started by the AI failed')]
    ].filter(([n]) => n > 0);
    const errors = problems.reduce((sum, [n]) => sum + n, 0);
    if (!raw.length && !epu.length && !errors) return null;

    const day = shownDay(from);
    const amounts = `${some(sessions, 'session')} and ${some(total, 'movie')}`;
    const unscanned = `${count(behind)} of ${some(raw.length, 'raw data folder')} not scanned ${today ? 'today' : 'since'}`;
    const when = today ? `so far on ${day}` : `on ${day}`;
    let collected;
    if (!raw.length) collected = `Movies of ${day} are not counted: no raw data folder is added`;
    else if (!behind) collected = `${amounts} collected ${when}`;
    else if (total) collected = `At least ${amounts} collected ${when} (${unscanned})`;
    else collected = `No movie count for ${day} yet (${unscanned})`;
    if (waiting) collected += `, ${some(waiting, 'session')} in the EPU folders not copied yet`;
    const unknown = !raw.length || (behind && !total);

    // days after the last movie found are left out while folders are not scanned:
    // they would show as days without any
    const last = behind ? found.reduce((at, m) => Math.max(at, m.at), 0) : start;
    const labels = [];
    for (let i = 0; i < GRAPH_DAYS; i += 1) {
      const date = new Date(from.getFullYear(), from.getMonth(), from.getDate() - (GRAPH_DAYS - 1) + i);
      if (date.getTime() <= last) labels.push(isoDay(date));
    }
    const perDay = new Map(labels.map(label => [label, 0]));
    for (const m of found) {
      const label = isoDay(new Date(m.at));
      if (perDay.has(label)) perDay.set(label, perDay.get(label) + m.n);
    }
    const values = labels.map(label => perDay.get(label));

    return {
      light: errors ? 'watch' : 'ok',
      sentence: `${collected}; ${errors ? some(errors, 'new processing error') : 'no new processing errors'}.`,
      needs: problems.map(([, text]) => ({ text, link: LINK })),
      figures: [
        { label: 'Sessions', value: unknown ? 'not known' : count(sessions) },
        { label: 'Movies', value: unknown ? 'not known' : count(total) },
        { label: 'Processing errors', value: count(errors) }
      ],
      links: [LINK],
      ...(values.some(n => n > 0)
        ? { graph: { type: 'bars', title: 'Movies per day, as last scanned', labels, series: [{ name: 'Movies', values }] } }
        : {})
    };
  };
}

// nothing on a core without the daily report
function registerDailyReport(coreApi) {
  if (typeof coreApi.registerDailyReport !== 'function') return false;
  coreApi.registerDailyReport(dailyReport(coreApi), { area: 'data' });
  return true;
}

module.exports = { dailyReport, registerDailyReport };
