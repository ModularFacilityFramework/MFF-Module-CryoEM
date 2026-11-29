// What MFF keeps about raw data (tables cryoem_rd_*, see ../db/schema.sql).
// Nothing here touches a disc. Times are milliseconds since 1970.
const { createHash } = require('crypto');
const { naturalKey } = require('./names');
const { KINDS, CODE } = require('./kinds');

const hash = value => createHash('sha256').update(value).digest('hex');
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
const CHUNK = 1000;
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
  scanWanted: r.scan_wanted,
  wantedAt: num(r.wanted_at),
  run: Number(r.run),
  runOpen: !!r.run_open,
  runMode: r.run_mode,
  runStarted: num(r.run_started),
  scanState: r.scan_state,
  scannedAt: num(r.scanned_at),
  scanSeconds: num(r.scan_seconds),
  scannedMode: r.scanned_mode,
  rulesVersion: num(r.rules_version),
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
  mtimeNs: r.mtime_ns,
  mtime: num(r.mtime),
  run: Number(r.run),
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

const likeText = value => `%${String(value).replace(/[\\%_]/g, c => `\\${c}`)}%`;
const NAME_LIKE = 'CONVERT(f.name USING utf8mb4) COLLATE utf8mb4_unicode_ci LIKE ?';

function createRawStore(pool) {
  async function transaction(work) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      const result = await work(connection);
      await connection.commit();
      return result;
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  async function inChunks(connection, sql, rows) {
    for (let i = 0; i < rows.length; i += CHUNK) await connection.batch(sql, rows.slice(i, i + CHUNK));
  }

  return {
    // ---- datasets ----
    async listDatasets(folderIds) {
      if (!folderIds.length) return [];
      const rows = await pool.query(`SELECT * FROM cryoem_rd_datasets WHERE folder_id IN (${marks(folderIds)})`, folderIds);
      return rows.map(toDataset);
    },

    async getDataset(id) {
      const rows = await pool.query('SELECT * FROM cryoem_rd_datasets WHERE id = ?', [id]);
      return rows.length ? toDataset(rows[0]) : null;
    },

    // a dataset folder that is there; what a person typed about it stays. The
    // row for a folder's loose files is its own: the same folder may have been a
    // dataset before it was added as a data folder.
    async seen({ folderId, path, container, name, folderYear, loose, at }) {
      const pathHash = hash(loose ? `loose\0${path}` : path);
      await pool.query(
        `INSERT INTO cryoem_rd_datasets (folder_id, path_hash, path, container, name, path_key, folder_year, loose, first_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE folder_id = VALUES(folder_id), container = VALUES(container), name = VALUES(name),
           folder_year = VALUES(folder_year), loose = VALUES(loose), gone_since = NULL`,
        [folderId, pathHash, path, container, name, naturalKey(path, 1500), folderYear, loose ? 1 : 0, at]
      );
    },

    async markGone(ids, at) {
      if (!ids.length) return;
      await pool.query(
        `UPDATE cryoem_rd_datasets SET gone_since = COALESCE(gone_since, ?), scan_wanted = NULL, run_open = 0
           WHERE id IN (${marks(ids)})`, [at, ...ids]
      );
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

    // ---- scans ----
    // a full scan asked for stays full
    async want(ids, mode, at) {
      if (!ids.length) return;
      await pool.query(
        `UPDATE cryoem_rd_datasets SET wanted_at = COALESCE(IF(scan_wanted IS NULL, NULL, wanted_at), ?),
           scan_wanted = IF(scan_wanted = 'full' OR ? = 'full', 'full', 'quick') WHERE id IN (${marks(ids)})`,
        [at, mode, ...ids]
      );
    },

    async wanted() {
      const rows = await pool.query('SELECT * FROM cryoem_rd_datasets WHERE scan_wanted IS NOT NULL ORDER BY wanted_at, id');
      return rows.map(toDataset);
    },

    async unwant(ids) {
      if (!ids.length) return;
      await pool.query(`UPDATE cryoem_rd_datasets SET scan_wanted = NULL, run_open = 0 WHERE id IN (${marks(ids)})`, ids);
    },

    async startRun(id, run, mode, at) {
      await pool.query(
        'UPDATE cryoem_rd_datasets SET run = ?, run_open = 1, run_mode = ?, run_started = ? WHERE id = ?',
        [run, mode, at, id]
      );
    },

    // a scan that stopped before its end: what was done stays
    async failRun(id, problems) {
      await pool.query(
        `UPDATE cryoem_rd_datasets SET scan_wanted = NULL, run_open = 0,
           scan_state = 'incomplete', problems = ? WHERE id = ?`,
        [JSON.stringify(problems), id]
      );
    },

    // `again` keeps a scan asked for while this one ran
    async finishRun(id, { state, at, seconds, mode, rulesVersion, problems, again }) {
      await pool.query(
        `UPDATE cryoem_rd_datasets SET run_open = 0, scan_wanted = ?, wanted_at = IF(? IS NULL, NULL, ?),
           scan_state = ?, scanned_at = ?, scan_seconds = ?, scanned_mode = ?, rules_version = ?, problems = ? WHERE id = ?`,
        [again, again, at, state, at, seconds, mode, rulesVersion, JSON.stringify(problems), id]
      );
    },

    // ---- directories and files ----
    async dirs(datasetId) {
      return (await pool.query('SELECT * FROM cryoem_rd_dirs WHERE dataset_id = ?', [datasetId])).map(toDir);
    },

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

    async addDir(connection, datasetId, parent, name) {
      const rel = !parent ? '' : (parent.rel ? `${parent.rel}/${name}` : name);
      const dir = {
        parentId: parent ? parent.id : 0, name, rel, mtimeNs: null, mtime: null, run: 0, state: 'new', goneSince: null,
        files: 0, links: 0, bytes: 0
      };
      const result = await (connection || pool).query(
        'INSERT INTO cryoem_rd_dirs (dataset_id, parent_id, name, rel, name_key, path_key) VALUES (?, ?, ?, ?, ?, ?)',
        [datasetId, dir.parentId, Buffer.from(name, 'utf8'), rel, naturalKey(name), naturalKey(rel, 1500)]
      );
      return { ...dir, id: Number(result.insertId) };
    },

    async dirFiles(dirId) {
      return (await pool.query('SELECT name, size, mtime, kind, gone_since FROM cryoem_rd_files WHERE dir_id = ?', [dirId]))
        .map(toFile);
    },

    transaction,

    // the changes to one directory's files
    async writeFiles(connection, dirId, { added, changed, gone }, at) {
      await inChunks(connection,
        'INSERT INTO cryoem_rd_files (dir_id, name, name_key, size, mtime, kind) VALUES (?, ?, ?, ?, ?, ?)',
        added.map(f => [dirId, Buffer.from(f.name, 'utf8'), naturalKey(f.name), f.size, f.mtime, f.kind]));
      await inChunks(connection,
        'UPDATE cryoem_rd_files SET size = ?, mtime = ?, kind = ?, gone_since = NULL WHERE dir_id = ? AND name = ?',
        changed.map(f => [f.size, f.mtime, f.kind, dirId, Buffer.from(f.name, 'utf8')]));
      await inChunks(connection,
        'UPDATE cryoem_rd_files SET gone_since = ? WHERE dir_id = ? AND name = ?',
        gone.map(name => [at, dirId, Buffer.from(name, 'utf8')]));
    },

    async dirListed(connection, id, { run, mtimeNs, mtime }) {
      await connection.query(
        "UPDATE cryoem_rd_dirs SET run = ?, mtime_ns = ?, mtime = ?, state = 'ok', gone_since = NULL WHERE id = ?",
        [run, mtimeNs, mtime, id]
      );
    },

    async dirUnchanged(connection, id, run) {
      await connection.query("UPDATE cryoem_rd_dirs SET run = ?, state = 'ok' WHERE id = ?", [run, id]);
    },

    // its records stay as they were; listed again next time
    async dirUnreadable(connection, id) {
      await connection.query("UPDATE cryoem_rd_dirs SET state = 'unreadable', mtime_ns = NULL WHERE id = ?", [id]);
    },

    // directories that have disappeared, with all that was in them
    async dirsGone(connection, ids, at) {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const some = ids.slice(i, i + CHUNK);
        await connection.query(
          `UPDATE cryoem_rd_dirs SET gone_since = ?, mtime_ns = NULL WHERE gone_since IS NULL AND id IN (${marks(some)})`,
          [at, ...some]
        );
        await connection.query(
          `UPDATE cryoem_rd_files SET gone_since = ? WHERE gone_since IS NULL AND dir_id IN (${marks(some)})`,
          [at, ...some]
        );
      }
    },

    async dirsBack(connection, ids) {
      if (!ids.length) return;
      await connection.query(
        `UPDATE cryoem_rd_dirs SET gone_since = NULL, mtime_ns = NULL WHERE id IN (${marks(ids)})`, ids
      );
    },

    // works the totals of a dataset and of each of its directories out again
    async totals(datasetId) {
      const dirs = await this.dirs(datasetId);
      const sums = await pool.query(
        `SELECT f.dir_id, f.kind, COUNT(*) AS n, SUM(f.size) AS bytes FROM cryoem_rd_files f
           JOIN cryoem_rd_dirs d ON d.id = f.dir_id
          WHERE d.dataset_id = ? AND f.gone_since IS NULL GROUP BY f.dir_id, f.kind`, [datasetId]
      );
      const own = new Map(dirs.map(d => [d.id, { files: 0, links: 0, bytes: 0 }]));
      const kinds = {};
      for (const row of sums) {
        const entry = own.get(Number(row.dir_id));
        if (!entry) continue;
        const kind = Number(row.kind);
        const count = Number(row.n);
        const bytes = Number(row.bytes);
        const key = (KINDS.find(k => k.code === kind) || KINDS[KINDS.length - 1]).key;
        if (!kinds[key]) kinds[key] = [0, 0];
        kinds[key][0] += count;
        // a link's own few bytes are not data
        if (kind === CODE.link) entry.links += count;
        else {
          entry.files += count;
          entry.bytes += bytes;
          kinds[key][1] += bytes;
        }
      }
      // deepest first, each adding to its parent
      const live = dirs.filter(d => d.goneSince === null);
      const depth = d => (d.rel ? d.rel.split('/').length : 0);
      const all = new Map(dirs.map(d => [d.id, { files: 0, links: 0, bytes: 0 }]));
      for (const d of [...live].sort((a, b) => depth(b) - depth(a))) {
        const mine = all.get(d.id);
        for (const key of ['files', 'links', 'bytes']) mine[key] += own.get(d.id)[key];
        const parent = all.get(d.parentId);
        if (parent) for (const key of ['files', 'links', 'bytes']) parent[key] += mine[key];
      }
      const gone = await pool.query(
        `SELECT COUNT(*) AS n FROM cryoem_rd_files f JOIN cryoem_rd_dirs d ON d.id = f.dir_id
          WHERE d.dataset_id = ? AND f.gone_since IS NOT NULL`, [datasetId]
      );
      const unknown = await pool.query(
        `SELECT IF(LOCATE('.', CONVERT(f.name USING utf8mb4)) > 1,
             LOWER(CONCAT('.', SUBSTRING_INDEX(CONVERT(f.name USING utf8mb4), '.', -1))), '') AS ext, COUNT(*) AS n
           FROM cryoem_rd_files f JOIN cryoem_rd_dirs d ON d.id = f.dir_id
          WHERE d.dataset_id = ? AND f.gone_since IS NULL AND f.kind = ? GROUP BY ext ORDER BY n DESC LIMIT 20`,
        [datasetId, CODE.other]
      );
      const root = dirs.find(d => d.parentId === 0);
      const total = (root && all.get(root.id)) || { files: 0, links: 0, bytes: 0 };
      await transaction(async connection => {
        const changed = dirs.filter(d => ['files', 'links', 'bytes'].some(k => d[k] !== all.get(d.id)[k]));
        await inChunks(connection, 'UPDATE cryoem_rd_dirs SET files = ?, links = ?, bytes = ? WHERE id = ?',
          changed.map(d => [all.get(d.id).files, all.get(d.id).links, all.get(d.id).bytes, d.id]));
        await connection.query(
          `UPDATE cryoem_rd_datasets SET files = ?, links = ?, bytes = ?, dirs = ?, gone_files = ?, kinds = ?,
             unknown_ext = ? WHERE id = ?`,
          [total.files, total.links, total.bytes, live.length, Number(gone[0].n), JSON.stringify(kinds),
            JSON.stringify(unknown.map(r => [String(r.ext).slice(0, 40), Number(r.n)])), datasetId]
        );
      });
    },

    // kinds worked out again from the stored names, after the rules changed
    async reclassify(datasetId, classify, version) {
      for (const dir of await this.dirs(datasetId)) {
        const folders = dir.rel ? dir.rel.split('/') : [];
        const wrong = (await this.dirFiles(dir.id))
          .map(f => ({ ...f, now: classify(f.name, folders, f.kind === CODE.link) }))
          .filter(f => f.now !== f.kind);
        if (wrong.length) {
          await transaction(connection => inChunks(connection,
            'UPDATE cryoem_rd_files SET kind = ? WHERE dir_id = ? AND name = ?',
            wrong.map(f => [f.now, dir.id, Buffer.from(f.name, 'utf8')])));
        }
      }
      await pool.query('UPDATE cryoem_rd_datasets SET rules_version = ? WHERE id = ?', [version, datasetId]);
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
    },

    // ---- small values ----
    async getValue(name) {
      const rows = await pool.query('SELECT value FROM cryoem_rd_state WHERE name = ?', [name]);
      return rows.length ? parse(rows[0].value, null) : null;
    },

    async setValue(name, value) {
      await pool.query(
        'INSERT INTO cryoem_rd_state (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
        [name, JSON.stringify(value)]
      );
    }
  };
}

module.exports = { createRawStore };
