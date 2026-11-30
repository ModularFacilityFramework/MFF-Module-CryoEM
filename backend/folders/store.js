// The folders added in MFF (table cryoem_added_folders), for both tabs. A
// removed folder keeps its row, so that adding it again brings back what was
// recorded about it. Times are milliseconds since 1970.
const { createHash } = require('crypto');

const hash = value => createHash('sha256').update(value).digest('hex');

const time = value => (value === null || value === undefined ? null : Number(value));

const toFolder = r => ({
  id: Number(r.id),
  tab: r.tab,
  path: r.path,
  discPoint: r.disc_point,
  discSource: r.disc_source,
  addedBy: Number(r.added_by),
  addedByName: r.added_by_name,
  addedAt: Number(r.added_at),
  // the scanner's own account of its last look (Raw data)
  scanState: r.scan_state,
  scanStartedAt: time(r.scan_started_at),
  scanFinishedAt: time(r.scan_finished_at),
  scanError: r.scan_error || '',
  rescanRequestedAt: time(r.rescan_requested_at)
});

function createFolderStore(pool) {
  return {
    async list(tab) {
      const rows = await pool.query(
        'SELECT * FROM cryoem_added_folders WHERE tab = ? AND removed_at IS NULL ORDER BY path', [tab]
      );
      return rows.map(toFolder);
    },

    async add({ tab, path, discPoint, discSource, userId, userName, at }) {
      await pool.query(
        `INSERT INTO cryoem_added_folders (tab, path_hash, path, disc_point, disc_source, added_by, added_by_name, added_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE disc_point = VALUES(disc_point), disc_source = VALUES(disc_source),
           added_by = VALUES(added_by), added_by_name = VALUES(added_by_name), added_at = VALUES(added_at),
           removed_at = NULL, scan_state = 'never', scan_started_at = NULL, scan_finished_at = NULL, scan_error = NULL,
           rescan_requested_at = NULL`,
        [tab, hash(path), path, discPoint, discSource, userId, String(userName || '').slice(0, 200), at]
      );
      const rows = await pool.query('SELECT * FROM cryoem_added_folders WHERE tab = ? AND path_hash = ?', [tab, hash(path)]);
      return toFolder(rows[0]);
    },

    // asks the scanner, which watches this table, to scan the folder again
    async askRescan(tab, id, at) {
      await pool.query(
        'UPDATE cryoem_added_folders SET rescan_requested_at = ? WHERE id = ? AND tab = ? AND removed_at IS NULL',
        [at, id, tab]
      );
    },

    // takes it off MFF's list; touches nothing on disc
    async remove(tab, id, at) {
      const result = await pool.query(
        'UPDATE cryoem_added_folders SET removed_at = ? WHERE id = ? AND tab = ? AND removed_at IS NULL', [at, id, tab]
      );
      return result.affectedRows > 0;
    }
  };
}

module.exports = { createFolderStore };
