// The folders added in MFF (table cryoem_added_folders), for both tabs. A
// removed folder keeps its row, so that adding it again brings back what was
// recorded about it. Times are milliseconds since 1970.
const { createHash } = require('crypto');

const hash = value => createHash('sha256').update(value).digest('hex');

const toFolder = r => ({
  id: Number(r.id),
  tab: r.tab,
  path: r.path,
  discPoint: r.disc_point,
  discSource: r.disc_source,
  addedBy: Number(r.added_by),
  addedByName: r.added_by_name,
  addedAt: Number(r.added_at),
  listedAt: r.listed_at === null ? null : Number(r.listed_at),
  listProblem: r.list_problem || ''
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
           removed_at = NULL, listed_at = NULL, list_problem = NULL`,
        [tab, hash(path), path, discPoint, discSource, userId, String(userName || '').slice(0, 200), at]
      );
      const rows = await pool.query('SELECT * FROM cryoem_added_folders WHERE tab = ? AND path_hash = ?', [tab, hash(path)]);
      return toFolder(rows[0]);
    },

    // takes it off MFF's list; touches nothing on disc
    async remove(tab, id, at) {
      const result = await pool.query(
        'UPDATE cryoem_added_folders SET removed_at = ? WHERE id = ? AND tab = ? AND removed_at IS NULL', [at, id, tab]
      );
      return result.affectedRows > 0;
    },

    async listed(id, at, problem) {
      await pool.query(
        'UPDATE cryoem_added_folders SET listed_at = ?, list_problem = ? WHERE id = ?',
        [at, String(problem || '').slice(0, 2000) || null, id]
      );
    }
  };
}

module.exports = { createFolderStore };
