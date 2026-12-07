// What MFF's other records say of a dataset of an experiment: the incoming EPU
// session folder (EPU import), the copy to the data store (its CREMP jobs and the
// old CREMP's events), the Raw data dataset and the exports to cryoSPARC. Read
// only.
const { createEpuStore, hash } = require('../epu/store');
const { jobRecord, eventRecord } = require('../epu/view');

const iso = ms => (ms === null || ms === undefined || !Number.isFinite(Number(ms)) ? '' : new Date(Number(ms)).toISOString());
const parsed = text => {
  try {
    return JSON.parse(text) || {};
  } catch (e) {
    return {};
  }
};
const baseName = path => String(path || '').replace(/\/+$/, '').split('/').pop();

function createDataRecords(pool, epuJobs) {
  const epu = createEpuStore(pool);

  // the copies out of one incoming folder, or into one dataset folder, that went
  // through, latest first
  async function copies(column, path) {
    const wanted = hash(path);
    const jobs = (await pool.query(
      `SELECT * FROM cryoem_epu_jobs WHERE kind = 'copy' AND ${column} = ?`, [wanted]
    )).map(r => ({
      id: Number(r.id), kind: r.kind, sourcePath: r.source_path, destPath: r.dest_path, coreJobId: Number(r.core_job_id),
      settled: r.settled ? parsed(r.settled) : null, requestedByName: r.requested_by_name, requestedAt: Number(r.requested_at)
    }));
    const open = jobs.filter(j => !j.settled && j.coreJobId).map(j => j.coreJobId);
    const asked = open.length ? await epuJobs.statuses(open) : { jobs: new Map() };
    const events = (await pool.query(
      `SELECT * FROM cryoem_epu_events WHERE kind = 'copy' AND ${column} = ?`, [wanted]
    )).map(r => eventRecord({
      id: Number(r.id), kind: r.kind, state: r.state, error: '', sourcePath: r.source_path, destPath: r.dest_path,
      startedAt: r.started_at === null ? null : Number(r.started_at), endedAt: r.ended_at === null ? null : Number(r.ended_at)
    }));
    return [...jobs.map(j => jobRecord(j, asked.jobs.get(j.coreJobId))), ...events]
      .filter(r => r.state === 'succeeded')
      .sort((a, b) => (b.endedAt || b.at) - (a.endedAt || a.at));
  }

  async function rawDataset(id, path) {
    const [row] = id
      ? await pool.query('SELECT id, name, path FROM cryoem_rd_datasets WHERE id = ?', [id])
      : await pool.query('SELECT id, name, path FROM cryoem_rd_datasets WHERE path_hash = ? AND loose = 0 AND gone_since IS NULL', [hash(path)]);
    return row ? { id: Number(row.id), name: row.name, path: row.path } : null;
  }

  async function exportsOf(dataset) {
    const rows = await pool.query(
      `SELECT * FROM cryoem_cs_exports WHERE status <> 'failed' AND (dataset_id = ? OR dataset_path = ?) ORDER BY id`,
      [dataset.id || 0, dataset.path]
    );
    return rows.map(r => {
      const progress = parsed(r.progress);
      return {
        at: iso(r.created_at),
        by: r.created_by_name,
        project: (progress.project && progress.project.uid) || '',
        workspace: (progress.workspace && progress.workspace.uid) || ''
      };
    });
  }

  // `link`: { sessionPath, datasetId }. -> { session, copy, raw, exports }, each
  // null (or empty) where MFF has no record
  async function find({ sessionPath, datasetId }) {
    let raw = datasetId ? await rawDataset(datasetId) : null;
    let copy = null;
    let source = sessionPath || '';
    if (source) {
      const found = await copies('source_hash', source);
      // the copy that made the chosen dataset, else the latest
      copy = (raw && found.find(c => c.destPath === raw.path)) || found[0] || null;
      if (!raw && copy && copy.destPath) raw = await rawDataset(null, copy.destPath);
    } else if (raw) {
      copy = (await copies('dest_hash', raw.path))[0] || null;
      source = (copy && copy.sourcePath) || '';
    }
    let session = null;
    if (source) {
      const [row] = await pool.query('SELECT * FROM cryoem_epu_sessions WHERE path_hash = ? ORDER BY id DESC', [hash(source)]);
      if (row) {
        session = {
          id: Number(row.id), name: row.name, path: row.path, is_epu: !!row.is_epu,
          first_seen: iso(row.first_seen), newest_at: iso(row.newest_at), gone: row.gone_since !== null
        };
      }
    }
    return {
      session,
      copy: copy ? {
        started: iso(copy.startedAt), ended: iso(copy.endedAt || copy.at), dest: copy.destPath || '',
        name: baseName(copy.destPath), by: copy.by || ''
      } : null,
      raw,
      exports: raw ? await exportsOf(raw) : []
    };
  }

  return { find, sessions: folderIds => epu.sessions(folderIds), sessionRow: async id => (await pool.query(
    'SELECT * FROM cryoem_epu_sessions WHERE id = ?', [id]
  ))[0] || null };
}

module.exports = { createDataRecords, iso };
