// The exports MFF has asked cryoSPARC for (cryoem_cs_exports), the sharing that
// waits for their jobs (cryoem_cs_export_shares) and the e-mails they send
// (cryoem_cs_export_mails). MFF's own row is the first record of an export; the
// mark in cryoSPARC's descriptions is the fallback. Times are milliseconds
// since 1970.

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
  // creating, stopped, unknown, created, closed, failed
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

const toMail = r => ({
  exportId: Number(r.export_id),
  mark: r.mark,
  toUser: Number(r.to_user),
  state: r.state,
  title: r.title || '',
  message: r.message || '',
  tries: Number(r.tries),
  notified: Number(r.notified),
  emailed: Number(r.emailed),
  error: r.error || '',
  createdAt: Number(r.created_at),
  updatedAt: Number(r.updated_at),
  // who it was for, [{ name, address, as }]; [] where not written down
  recipients: json(r.recipients, []) || []
});
const MAIL_SAVED = {
  state: 'state', title: 'title', message: 'message', tries: 'tries', notified: 'notified', emailed: 'emailed',
  error: 'error', updatedAt: 'updated_at'
};

// the column each field is kept in
const SAVED = {
  status: 'status', step: 'step', detail: 'detail', request: 'request', progress: 'progress', state: 'state',
  stateJob: 'state_job',
  stateAt: 'state_at', notified: 'notified', updatedAt: 'updated_at'
};

function createExportStore(pool) {
  // the table of extra addresses may not be there yet (Apply Schema): then there are none
  const extraTable = async () => {
    try {
      await pool.query('SELECT 1 FROM cryoem_cs_export_mail_extra LIMIT 1');
      return true;
    } catch (err) {
      if (err.errno === 1146) return false;
      throw err;
    }
  };
  const many = async (where, values = []) =>
    (await pool.query(`SELECT * FROM cryoem_cs_exports ${where} ORDER BY created_at DESC, id DESC`, values)).map(toExport);

  return {
    async createShare(exportId, at) {
      await pool.query('INSERT INTO cryoem_cs_export_shares (export_id, updated_at) VALUES (?, ?)', [exportId, at]);
    },

    // of an export that made nothing: there is nothing to share
    async dropShare(exportId) {
      await pool.query('DELETE FROM cryoem_cs_export_shares WHERE export_id = ?', [exportId]);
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

    // An export into a project that was there already is to share it again: its
    // row waits from now, with nothing done yet. One being shared is left as it is.
    // Resolves false then
    async resetShare(exportId, at) {
      await pool.query('INSERT IGNORE INTO cryoem_cs_export_shares (export_id, updated_at) VALUES (?, ?)', [exportId, at]);
      const result = await pool.query(
        `UPDATE cryoem_cs_export_shares SET state = 'pending', why = '', detail = '', results = '[]', shared_by = NULL,
         shared_by_name = '', shared_at = NULL, updated_at = ? WHERE export_id = ? AND state <> 'sharing'`,
        [at, exportId]
      );
      return result.affectedRows > 0;
    },

    // who an e-mail was for, as it is shown. Before the schema has the column
    // (Apply Schema) it is not kept, and nothing else changes
    async setMailRecipients(exportId, mark, list) {
      try {
        await pool.query('UPDATE cryoem_cs_export_mails SET recipients = ? WHERE export_id = ? AND mark = ?',
          [JSON.stringify(list), exportId, mark]);
      } catch (err) {
        if (err.errno !== 1054) throw err;
      }
    },

    // one that is there already is left as it is
    async addMail({ exportId, mark, toUser, at }) {
      await pool.query(
        `INSERT IGNORE INTO cryoem_cs_export_mails (export_id, mark, to_user, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)`,
        [exportId, mark, toUser, at, at]
      );
    },

    async dropMail(exportId, mark) {
      await pool.query('DELETE FROM cryoem_cs_export_mail_people WHERE export_id = ? AND mark = ?', [exportId, mark]);
      if (await extraTable()) await pool.query('DELETE FROM cryoem_cs_export_mail_extra WHERE export_id = ? AND mark = ?', [exportId, mark]);
      await pool.query('DELETE FROM cryoem_cs_export_mails WHERE export_id = ? AND mark = ?', [exportId, mark]);
    },

    async mailOf(exportId, mark) {
      const rows = await pool.query('SELECT * FROM cryoem_cs_export_mails WHERE export_id = ? AND mark = ?',
        [exportId, mark]);
      return rows.length ? toMail(rows[0]) : null;
    },

    async mails() {
      // fails here, early, where the table of people is not there
      await pool.query('SELECT 1 FROM cryoem_cs_export_mail_people LIMIT 1');
      return (await pool.query('SELECT * FROM cryoem_cs_export_mails ORDER BY export_id, created_at')).map(toMail);
    },

    // who an e-mail is for: { to: [user ids], cc: [user ids] }
    async setMailPeople(exportId, mark, { to, cc, extra = [] }) {
      await pool.query('DELETE FROM cryoem_cs_export_mail_people WHERE export_id = ? AND mark = ?', [exportId, mark]);
      if (extra.length && !(await extraTable())) {
        throw new Error('The table of extra e-mail addresses is not there: apply the schema of the CryoEM module.');
      }
      if (extra.length || await extraTable()) {
        await pool.query('DELETE FROM cryoem_cs_export_mail_extra WHERE export_id = ? AND mark = ?', [exportId, mark]);
        if (extra.length) {
          await pool.batch('INSERT INTO cryoem_cs_export_mail_extra (export_id, mark, email) VALUES (?, ?, ?)',
            extra.map(email => [exportId, mark, email]));
        }
      }
      const rows = [...to.map(id => [exportId, mark, id, 0]), ...cc.map(id => [exportId, mark, id, 1])];
      if (rows.length) {
        await pool.batch('INSERT INTO cryoem_cs_export_mail_people (export_id, mark, user_id, is_cc) VALUES (?, ?, ?, ?)', rows);
      }
    },

    async mailPeople(exportId, mark) {
      const rows = await pool.query(
        'SELECT user_id, is_cc FROM cryoem_cs_export_mail_people WHERE export_id = ? AND mark = ? ORDER BY is_cc, user_id',
        [exportId, mark]);
      const extra = (await extraTable())
        ? (await pool.query('SELECT email FROM cryoem_cs_export_mail_extra WHERE export_id = ? AND mark = ? ORDER BY email',
          [exportId, mark])).map(r => r.email)
        : [];
      return {
        to: rows.filter(r => !r.is_cc).map(r => Number(r.user_id)), cc: rows.filter(r => r.is_cc).map(r => Number(r.user_id)), extra
      };
    },

    // as moveShare: only while the row is still in the state `from`
    async moveMail(exportId, mark, from, fields) {
      const names = Object.keys(fields).filter(name => MAIL_SAVED[name]);
      const result = await pool.query(
        `UPDATE cryoem_cs_export_mails SET ${names.map(n => `${MAIL_SAVED[n]} = ?`).join(', ')}
         WHERE export_id = ? AND mark = ? AND state = ?`,
        [...names.map(n => fields[n]), exportId, mark, from]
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
        [...names.map(n => (n === 'progress' || n === 'request' ? JSON.stringify(fields[n]) : fields[n])), id]
      );
    }
  };
}

module.exports = { createExportStore };
