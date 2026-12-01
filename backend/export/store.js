// The exports MFF has asked cryoSPARC for (cryoem_cs_exports), the sharing that
// waits for their jobs (cryoem_cs_export_shares), and the switch that lets MFF
// ask for anything at all (cryoem_cs_export_switch). MFF's own row is the first
// record of an export; the mark in cryoSPARC's descriptions is the fallback.
// Times are milliseconds since 1970.

const json = (value, empty) => {
  try {
    return JSON.parse(value);
  } catch (e) {
    return empty;
  }
};
const time = value => (value === null || value === undefined ? null : Number(value));

const toExport = r => ({
  id: Number(r.id),
  marker: r.marker,
  datasetId: Number(r.dataset_id),
  datasetPath: r.dataset_path,
  createdBy: Number(r.created_by),
  createdByName: r.created_by_name,
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  // creating, stopped, unknown, created, closed
  status: r.status,
  step: r.step || '',
  detail: r.detail || '',
  // { settings, files, disc }: what was asked for, as it was asked
  request: json(r.request, {}),
  // what exists in cryoSPARC so far
  progress: json(r.progress, {}),
  // what the jobs add up to, as last read
  state: r.state || '',
  stateJob: r.state_job || '',
  stateAt: time(r.state_at),
  notified: r.notified || ''
});

const toShare = r => ({
  exportId: Number(r.export_id),
  state: r.state,
  why: r.why || '',
  detail: r.detail || '',
  // an empty column reads as null, not as a failure to read
  results: json(r.results, []) || [],
  sharedBy: r.shared_by === null || r.shared_by === undefined ? null : Number(r.shared_by),
  sharedByName: r.shared_by_name || '',
  sharedAt: time(r.shared_at),
  updatedAt: Number(r.updated_at)
});
const SHARE_SAVED = {
  state: 'state', why: 'why', detail: 'detail', results: 'results', sharedBy: 'shared_by',
  sharedByName: 'shared_by_name', sharedAt: 'shared_at', updatedAt: 'updated_at'
};

// the column each field is kept in
const SAVED = {
  status: 'status', step: 'step', detail: 'detail', progress: 'progress', state: 'state', stateJob: 'state_job',
  stateAt: 'state_at', notified: 'notified', updatedAt: 'updated_at'
};

function createExportStore(pool) {
  const many = async (where, values = []) =>
    (await pool.query(`SELECT * FROM cryoem_cs_exports ${where} ORDER BY id DESC`, values)).map(toExport);

  return {
    // off until somebody switches it on in the app
    async readSwitch() {
      const rows = await pool.query('SELECT * FROM cryoem_cs_export_switch WHERE id = 1');
      const row = rows[0];
      return row ? {
        on: Number(row.writes_on) === 1, account: row.account, changedByName: row.changed_by_name,
        changedAt: Number(row.changed_at)
      } : { on: false, account: '', changedByName: '', changedAt: null };
    },

    async setSwitch({ on, account, userId, userName, at }) {
      await pool.query(
        `INSERT INTO cryoem_cs_export_switch (id, writes_on, account, changed_by, changed_by_name, changed_at)
         VALUES (1, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE writes_on = VALUES(writes_on), account = VALUES(account),
           changed_by = VALUES(changed_by), changed_by_name = VALUES(changed_by_name), changed_at = VALUES(changed_at)`,
        [on ? 1 : 0, account, userId, String(userName || '').slice(0, 200), at]
      );
    },

    async createShare(exportId, at) {
      await pool.query('INSERT INTO cryoem_cs_export_shares (export_id, updated_at) VALUES (?, ?)', [exportId, at]);
    },

    // by export number
    async shares() {
      const rows = await pool.query('SELECT * FROM cryoem_cs_export_shares');
      return new Map(rows.map(toShare).map(s => [s.exportId, s]));
    },

    async shareOf(exportId) {
      const rows = await pool.query('SELECT * FROM cryoem_cs_export_shares WHERE export_id = ?', [exportId]);
      return rows.length ? toShare(rows[0]) : null;
    },

    // saves only while the row is still in the state `from`; false if it is not.
    // So two askers never both start sharing
    async moveShare(exportId, from, fields) {
      const names = Object.keys(fields).filter(name => SHARE_SAVED[name]);
      const result = await pool.query(
        `UPDATE cryoem_cs_export_shares SET ${names.map(n => `${SHARE_SAVED[n]} = ?`).join(', ')}
         WHERE export_id = ? AND state = ?`,
        [...names.map(n => (n === 'results' ? JSON.stringify(fields[n]) : fields[n])), exportId, from]
      );
      return result.affectedRows > 0;
    },

    async create({ marker, datasetId, datasetPath, userId, userName, at, request, progress }) {
      const result = await pool.query(
        `INSERT INTO cryoem_cs_exports (marker, dataset_id, dataset_path, created_by, created_by_name, created_at,
           updated_at, status, step, request, progress)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'creating', 'preflight', ?, ?)`,
        [marker, datasetId, datasetPath, userId, String(userName || '').slice(0, 200), at, at, JSON.stringify(request),
          JSON.stringify(progress)]
      );
      return Number(result.insertId);
    },

    async get(id) {
      return (await many('WHERE id = ?', [id]))[0] || null;
    },

    ofDataset: datasetId => many('WHERE dataset_id = ?', [datasetId]),

    all: () => many(''),

    async save(id, fields) {
      const names = Object.keys(fields).filter(name => SAVED[name]);
      if (!names.length) return;
      await pool.query(
        `UPDATE cryoem_cs_exports SET ${names.map(n => `${SAVED[n]} = ?`).join(', ')} WHERE id = ?`,
        [...names.map(n => (n === 'progress' ? JSON.stringify(fields[n]) : fields[n])), id]
      );
    }
  };
}

module.exports = { createExportStore };
