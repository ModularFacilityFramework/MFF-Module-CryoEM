// The EPU tab's records: the CREMP jobs MFF asked Nucleo for (cryoem_epu_jobs) and
// the past events read from the old CREMP (cryoem_epu_events). Times are
// milliseconds since 1970.
const { createHash } = require('crypto');

const hash = value => createHash('sha256').update(value).digest('hex');
const time = value => (value === null || value === undefined ? null : Number(value));
const num = time;

const toJob = r => ({
  id: Number(r.id),
  kind: r.kind,
  sourcePath: r.source_path,
  destPath: r.dest_path || null,
  importId: num(r.import_id),
  coreJobId: num(r.core_job_id),
  params: r.params ? JSON.parse(r.params) : {},
  settled: r.settled ? JSON.parse(r.settled) : null,
  requestedBy: Number(r.requested_by),
  requestedByName: r.requested_by_name,
  requestedAt: Number(r.requested_at)
});

const json = text => {
  try {
    return text ? JSON.parse(text) : null;
  } catch (e) {
    return null;
  }
};

const toSession = r => ({
  id: Number(r.id),
  folderId: Number(r.folder_id),
  path: r.path,
  name: r.name,
  goneSince: time(r.gone_since),
  scanState: r.scan_state,
  scannedAt: time(r.scanned_at),
  files: num(r.files),
  dirs: num(r.dirs),
  bytes: num(r.bytes),
  movies: num(r.movies),
  newestAt: time(r.newest_at),
  isEpu: !!r.is_epu,
  marks: json(r.marks) || {},
  problems: r.problems ? String(r.problems).slice(0, 2000) : ''
});

const toEvent = r => ({
  id: Number(r.id),
  oldProject: r.old_project,
  oldJob: r.old_job,
  kind: r.kind,
  state: r.state,
  startedAt: time(r.started_at),
  endedAt: time(r.ended_at),
  sourcePath: r.source_path || null,
  destPath: r.dest_path || null,
  files: num(r.files),
  failed: num(r.failed),
  bytes: num(r.bytes),
  error: r.error || ''
});

function createEpuStore(pool) {
  return {
    hash,

    async addJob({ kind, sourcePath, destPath = null, importId = null, params = {}, user, at }) {
      const result = await pool.query(
        `INSERT INTO cryoem_epu_jobs (kind, source_hash, source_path, dest_hash, dest_path, import_id, params,
           requested_by, requested_by_name, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [kind, hash(sourcePath), sourcePath, destPath ? hash(destPath) : null, destPath, importId, JSON.stringify(params),
          user.id, String(user.name || user.username || '').slice(0, 200), at]
      );
      return Number(result.insertId);
    },

    async setCoreJob(id, coreJobId) {
      await pool.query('UPDATE cryoem_epu_jobs SET core_job_id = ? WHERE id = ?', [coreJobId, id]);
    },

    async settleJob(id, settled) {
      await pool.query('UPDATE cryoem_epu_jobs SET settled = ? WHERE id = ? AND settled IS NULL', [JSON.stringify(settled), id]);
    },

    // a job whose request never reached Nucleo is forgotten
    async dropJob(id) {
      await pool.query('DELETE FROM cryoem_epu_jobs WHERE id = ? AND core_job_id IS NULL', [id]);
    },

    async getJob(id) {
      const rows = await pool.query('SELECT * FROM cryoem_epu_jobs WHERE id = ?', [id]);
      return rows.length ? toJob(rows[0]) : null;
    },

    async jobs() {
      return (await pool.query('SELECT * FROM cryoem_epu_jobs ORDER BY id')).map(toJob);
    },

    // the sessions the scanner found in these added folders
    async sessions(folderIds) {
      if (!folderIds.length) return [];
      const rows = await pool.query(
        `SELECT * FROM cryoem_epu_sessions WHERE folder_id IN (${folderIds.map(() => '?').join(',')}) ORDER BY path`, folderIds);
      return rows.map(toSession);
    },

    async sessionByHash(pathHash) {
      const rows = await pool.query('SELECT * FROM cryoem_epu_sessions WHERE path_hash = ? AND gone_since IS NULL', [pathHash]);
      return rows.length ? toSession(rows[0]) : null;
    },

    async events() {
      return (await pool.query('SELECT * FROM cryoem_epu_events ORDER BY id')).map(toEvent);
    },

    // the past events of the old CREMP: one row per old project and job, a row
    // given again replaces the old one. Returns how many rows were written
    async putEvents(events, user, at) {
      for (const e of events) {
        await pool.query(
          `INSERT INTO cryoem_epu_events (old_project, old_job, kind, state, started_at, ended_at, source_hash, source_path,
             dest_hash, dest_path, files, failed, bytes, error, loaded_by, loaded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON DUPLICATE KEY UPDATE kind = VALUES(kind), state = VALUES(state), started_at = VALUES(started_at),
             ended_at = VALUES(ended_at), source_hash = VALUES(source_hash), source_path = VALUES(source_path),
             dest_hash = VALUES(dest_hash), dest_path = VALUES(dest_path), files = VALUES(files),
             failed = VALUES(failed), bytes = VALUES(bytes), error = VALUES(error),
             loaded_by = VALUES(loaded_by), loaded_at = VALUES(loaded_at)`,
          [e.oldProject, e.oldJob, e.kind, e.state, e.startedAt, e.endedAt, e.sourcePath ? hash(e.sourcePath) : null,
            e.sourcePath, e.destPath ? hash(e.destPath) : null, e.destPath, e.files, e.failed, e.bytes, e.error || null,
            user.id, at]
        );
      }
      return events.length;
    },

    // datasets of Raw data by the hash of their path: Map(hash -> { id })
    async datasetsByHash(hashes) {
      const found = new Map();
      for (let i = 0; i < hashes.length; i += 500) {
        const some = hashes.slice(i, i + 500);
        const rows = await pool.query(
          `SELECT id, path_hash FROM cryoem_rd_datasets WHERE loose = 0 AND gone_since IS NULL AND path_hash IN (${some.map(() => '?').join(',')})`, some);
        rows.forEach(r => found.set(r.path_hash, { id: Number(r.id) }));
      }
      return found;
    }
  };
}

module.exports = { createEpuStore, hash };
