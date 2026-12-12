// The records of raw data (tables cryoem_rd_*, see ../db/schema.sql). A scanner
// outside this module writes them; the module only reads them, and writes
// nothing in them but the fields people type over a dataset's guessed ones. What
// "Rescan" waits for is in the module's own cryoem_rd_rescans. Nothing here
// touches a disc. Times are milliseconds since 1970.
const { KINDS } = require('./kinds');
const { NO_SUCH_TABLE } = require('../cryosparc/config');

const marks = list => list.map(() => '?').join(',');
const parse = (value, otherwise) => {
  if (value === null || value === undefined) return otherwise;
  try {
    return JSON.parse(value);
  } catch (e) {
    return otherwise;
  }
};
const num = value => (value === null || value === undefined ? null : Number(value));
const text = value => (Buffer.isBuffer(value) ? value.toString('utf8') : value);
// the longest a search or a very large listing may take in the database
const SLOW_S = 60;
const COUNT_CAP = 100000;

const toDataset = r => ({
  id: Number(r.id),
  folderId: Number(r.folder_id),
  path: r.path,
  container: r.container,
  name: r.name,
  folderYear: num(r.folder_year),
  loose: !!r.loose,
  yearEdit: num(r.year_edit),
  placeEdit: r.place_edit,
  sampleEdit: r.sample_edit,
  dateEdit: r.date_edit,
  firstSeen: num(r.first_seen),
  goneSince: num(r.gone_since),
  // the scanner's number for the latest scan it started, and whether it has that
  // scan open
  run: Number(r.run),
  runOpen: !!r.run_open,
  scanState: r.scan_state,
  scannedAt: num(r.scanned_at),
  scanSeconds: num(r.scan_seconds),
  files: num(r.files),
  links: num(r.links),
  bytes: num(r.bytes),
  dirs: num(r.dirs),
  goneFiles: num(r.gone_files),
  kinds: parse(r.kinds, {}),
  unknownExt: parse(r.unknown_ext, []),
  problems: parse(r.problems, [])
});

const toDir = r => ({
  id: Number(r.id),
  parentId: Number(r.parent_id),
  name: text(r.name),
  rel: r.rel,
  mtime: num(r.mtime),
  state: r.state,
  goneSince: num(r.gone_since),
  files: Number(r.files),
  links: Number(r.links),
  bytes: Number(r.bytes)
});

const toFile = r => ({
  name: text(r.name),
  size: Number(r.size),
  mtime: Number(r.mtime),
  kind: Number(r.kind),
  goneSince: num(r.gone_since)
});

// for the server's own sorting; the second column keeps equal rows steady
const KIND_ORDER = [...KINDS].sort((a, b) => a.label.localeCompare(b.label)).map(k => k.code);
const FILE_SORTS = {
  name: 'f.name_key', kind: `FIELD(f.kind, ${KIND_ORDER.join(',')})`, size: 'f.size', changed: 'f.mtime'
};
const SEARCH_SORTS = { ...FILE_SORTS, folder: 's.path_key {dir}, d.path_key', dataset: 's.path_key' };

function orderBy(sorts, sort) {
  const direction = sort && sort.direction === 'desc' ? 'DESC' : 'ASC';
  if (!sort || !Object.prototype.hasOwnProperty.call(sorts, sort.column)) return '';
  const column = sorts[sort.column].replace('{dir}', direction);
  return `${column} ${direction}, `;
}

// an EPU grid square's folder
const GRID_SQUARE = /^GridSquare_\d+$/;

const likeText = value => `%${String(value).replace(/[\\%_]/g, c => `\\${c}`)}%`;
const NAME_LIKE = 'CONVERT(f.name USING utf8mb4) COLLATE utf8mb4_unicode_ci LIKE ?';

function createRawStore(pool) {
  return {
    // ---- datasets ----
    async listDatasets(folderIds) {
      if (!folderIds.length) return [];
      const rows = await pool.query(`SELECT * FROM cryoem_rd_datasets WHERE folder_id IN (${marks(folderIds)})`, folderIds);
      return rows.map(toDataset);
    },

    // the grid squares of these datasets: how many GridSquare_<n> folders (by
    // name) are still there in each. Map(id -> count)
    async gridSquareCounts(datasetIds) {
      const counts = new Map(datasetIds.map(id => [Number(id), 0]));
      if (!datasetIds.length) return counts;
      const rows = await pool.query(
        `SELECT DISTINCT dataset_id, name FROM cryoem_rd_dirs
         WHERE dataset_id IN (${marks(datasetIds)}) AND gone_since IS NULL AND name LIKE ?`,
        [...datasetIds, 'GridSquare\\_%']
      );
      for (const r of rows) {
        const id = Number(r.dataset_id);
        if (GRID_SQUARE.test(text(r.name)) && counts.has(id)) counts.set(id, counts.get(id) + 1);
      }
      return counts;
    },

    async getDataset(id) {
      const rows = await pool.query('SELECT * FROM cryoem_rd_datasets WHERE id = ?', [id]);
      return rows.length ? toDataset(rows[0]) : null;
    },

    // ---- "Rescan" ----
    // what each of these datasets waits for: Map(id -> { run, askedAt })
    async rescanMarks(datasetIds) {
      if (!datasetIds.length) return new Map();
      let rows;
      try {
        rows = await pool.query(
          `SELECT dataset_id, run, asked_at FROM cryoem_rd_rescans WHERE dataset_id IN (${marks(datasetIds)})`, datasetIds
        );
      } catch (err) {
        // nothing can have been asked for yet: the tab still shows, and "Rescan"
        // says that the schema has to be applied
        if (err.errno === NO_SUCH_TABLE) return new Map();
        throw err;
      }
      return new Map(rows.map(r => [Number(r.dataset_id), { run: Number(r.run), askedAt: Number(r.asked_at) }]));
    },

    // every dataset of the folder now waits for a scan later than its latest,
    // those not found now too, as they may be found again. So do the records
    // under its path that are still another folder's (one taken off the list):
    // the scanner moves them here as soon as it finds them, before it scans them.
    // Resolves to a function that puts back what was there, for when no scan was
    // asked for after all
    async markRescan(folder, at) {
      const inside = `${folder.path}/`;
      const ids = (await pool.query(
        'SELECT id FROM cryoem_rd_datasets WHERE folder_id = ? OR path = ? OR LEFT(path, ?) = ?',
        [folder.id, folder.path, [...inside].length, inside]
      )).map(r => Number(r.id));
      if (!ids.length) return async () => {};
      const before = await pool.query(
        `SELECT dataset_id, run, asked_at FROM cryoem_rd_rescans WHERE dataset_id IN (${marks(ids)})`, ids
      );
      // one statement, so that each number is the one the scanner has then
      await pool.query(
        `INSERT INTO cryoem_rd_rescans (dataset_id, run, asked_at)
         SELECT id, run, ? FROM cryoem_rd_datasets WHERE id IN (${marks(ids)})
         ON DUPLICATE KEY UPDATE run = VALUES(run), asked_at = VALUES(asked_at)`,
        [at, ...ids]
      );
      return async () => {
        await pool.query(
          `DELETE FROM cryoem_rd_rescans WHERE asked_at = ? AND dataset_id IN (${marks(ids)})`, [at, ...ids]
        );
        for (const row of before) {
          await pool.query('INSERT IGNORE INTO cryoem_rd_rescans (dataset_id, run, asked_at) VALUES (?, ?, ?)',
            [Number(row.dataset_id), Number(row.run), Number(row.asked_at)]);
        }
      };
    },

    // edit null: back to the guess
    async editDataset(id, edit, userId, at) {
      const value = edit || { year: null, place: null, sample: null, date: null };
      await pool.query(
        `UPDATE cryoem_rd_datasets SET year_edit = ?, place_edit = ?, sample_edit = ?, date_edit = ?, edited_by = ?,
           edited_at = ? WHERE id = ?`,
        [value.year, value.place, value.sample, value.date, userId, at, id]
      );
    },

    // ---- directories and files ----
    async dir(datasetId, id) {
      const rows = await pool.query('SELECT * FROM cryoem_rd_dirs WHERE dataset_id = ? AND id = ?', [datasetId, id]);
      return rows.length ? toDir(rows[0]) : null;
    },

    async rootDir(datasetId) {
      const rows = await pool.query('SELECT * FROM cryoem_rd_dirs WHERE dataset_id = ? AND parent_id = 0', [datasetId]);
      return rows.length ? toDir(rows[0]) : null;
    },

    async childDirs(datasetId, parentId) {
      const rows = await pool.query(
        'SELECT * FROM cryoem_rd_dirs WHERE dataset_id = ? AND parent_id = ? ORDER BY name_key, id', [datasetId, parentId]
      );
      return rows.map(toDir);
    },

    async dirFiles(dirId) {
      return (await pool.query('SELECT name, size, mtime, kind, gone_since FROM cryoem_rd_files WHERE dir_id = ?', [dirId]))
        .map(toFile);
    },

    // ---- browsing ----
    async countDirFiles(dirId) {
      const rows = await pool.query('SELECT COUNT(*) AS n FROM cryoem_rd_files WHERE dir_id = ?', [dirId]);
      return Number(rows[0].n);
    },

    // one page of a directory too large to send whole
    async dirPage(dirId, { sort, kind, name, offset, limit }) {
      const where = ['f.dir_id = ?'];
      const values = [dirId];
      if (kind !== null) { where.push('f.kind = ?'); values.push(kind); }
      if (name) { where.push(NAME_LIKE); values.push(likeText(name)); }
      const condition = where.join(' AND ');
      const rows = await pool.query(
        `SET STATEMENT max_statement_time = ${SLOW_S} FOR
         SELECT f.name, f.size, f.mtime, f.kind, f.gone_since FROM cryoem_rd_files f WHERE ${condition}
          ORDER BY ${orderBy(FILE_SORTS, sort)}f.name_key, f.name LIMIT ? OFFSET ?`,
        [...values, limit, offset]
      );
      const count = await pool.query(
        `SET STATEMENT max_statement_time = ${SLOW_S} FOR
         SELECT COUNT(*) AS n FROM cryoem_rd_files f WHERE ${condition}`, values
      );
      return { files: rows.map(toFile), matches: Number(count[0].n) };
    },

    // files by name and kind, in the datasets given
    async search(datasetIds, { sort, kind, name, offset, limit }) {
      if (!datasetIds.length) return { files: [], matches: 0, capped: false };
      const where = [`s.id IN (${marks(datasetIds)})`];
      const values = [...datasetIds];
      if (kind !== null) { where.push('f.kind = ?'); values.push(kind); }
      if (name) { where.push(NAME_LIKE); values.push(likeText(name)); }
      const from = `FROM cryoem_rd_files f JOIN cryoem_rd_dirs d ON d.id = f.dir_id
        JOIN cryoem_rd_datasets s ON s.id = d.dataset_id WHERE ${where.join(' AND ')}`;
      const order = orderBy(SEARCH_SORTS, sort);
      const rows = await pool.query(
        `SET STATEMENT max_statement_time = ${SLOW_S} FOR
         SELECT f.name, f.size, f.mtime, f.kind, f.gone_since, s.id AS dataset_id, d.id AS dir_id, d.rel,
           s.gone_since AS dataset_gone ${from}
          ORDER BY ${order || 's.path_key, d.path_key, '}f.name_key, d.id, f.name LIMIT ? OFFSET ?`,
        [...values, limit, offset]
      );
      const count = await pool.query(
        `SET STATEMENT max_statement_time = ${SLOW_S} FOR
         SELECT COUNT(*) AS n FROM (SELECT 1 ${from} LIMIT ${COUNT_CAP + 1}) AS found`, values
      );
      const matches = Number(count[0].n);
      return {
        files: rows.map(r => ({
          ...toFile(r), datasetId: Number(r.dataset_id), dirId: Number(r.dir_id), rel: r.rel,
          goneSince: num(r.gone_since) ?? num(r.dataset_gone)
        })),
        matches: Math.min(matches, COUNT_CAP),
        capped: matches > COUNT_CAP
      };
    }
  };
}

module.exports = { createRawStore };
