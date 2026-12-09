// What MFF keeps about cryoSPARC's folders (see ../db/schema.sql). Nothing here
// is ever written to cryoSPARC or to its folders. Times are milliseconds since
// 1970.
const { createHash } = require('crypto');

const hash = value => createHash('sha256').update(value).digest('hex');
const parse = value => {
  if (value === null || value === undefined) return null;
  try {
    return JSON.parse(value);
  } catch (e) {
    return null;
  }
};
const marks = list => list.map(() => '?').join(',');

const DEADLOCK = 1213;

function createStore(pool) {
  // Counts finish side by side, and replacing their links side by side can
  // deadlock in the database: the writes take turns.
  let writing = Promise.resolve();
  function inTurn(task) {
    const done = writing.then(async () => {
      for (let attempt = 1; ; attempt += 1) {
        try {
          return await task();
        } catch (err) {
          // another server process on the same database may still collide
          if (err.errno !== DEADLOCK || attempt >= 3) throw err;
        }
      }
    });
    writing = done.catch(() => {});
    return done;
  }

  async function replaceCount(folderId, { state, countedAt, signature, figures, linksComplete, places }) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      await connection.query('DELETE FROM cryoem_cs_links WHERE folder_id = ?', [folderId]);
      if (places.length) {
        await connection.batch(
          'INSERT INTO cryoem_cs_links (folder_id, target, links, example) VALUES (?, ?, ?, ?)',
          places.map(p => [folderId, p.target, p.links, p.example])
        );
      }
      await connection.query(
        `UPDATE cryoem_cs_folders SET count_state = ?, counted_at = ?, count_signature = ?, figures = ?,
           links_complete = ? WHERE id = ?`,
        [state, countedAt, signature, JSON.stringify(figures), linksComplete ? 1 : 0, folderId]
      );
      await connection.commit();
    } catch (err) {
      await connection.rollback();
      throw err;
    } finally {
      connection.release();
    }
  }

  const toFolder = r => ({
    id: r.id,
    path: r.path,
    groupId: r.group_id,
    // the disc cryoSPARC's files were last seen on in this folder: its source
    // and mount point (the latter NULL in rows of earlier versions)
    share: r.share,
    discPoint: r.disc_point,
    inode: r.inode,
    lastRecord: parse(r.last_record),
    deletedAt: r.deleted_at,
    hidden: !!r.hidden,
    countState: r.count_state,
    countedAt: r.counted_at,
    countSignature: r.count_signature,
    figures: parse(r.figures),
    linksComplete: !!r.links_complete
  });

  const toAction = r => ({
    id: r.id,
    kind: r.kind,
    recordId: r.record_id,
    projectUid: r.project_uid,
    path: r.path,
    title: r.title,
    userId: r.user_id,
    userName: r.user_name,
    requestedAt: r.requested_at,
    sentAt: r.sent_at,
    finishedAt: r.finished_at,
    status: r.status,
    detail: r.detail,
    before: parse(r.before_figures),
    resolvedBy: r.resolved_by,
    resolvedAt: r.resolved_at
  });
  const COLUMNS = {
    status: 'status', detail: 'detail', sentAt: 'sent_at', finishedAt: 'finished_at',
    resolvedBy: 'resolved_by', resolvedAt: 'resolved_at'
  };

  return {
    // the action log: a row is written before its request is sent
    async addAction(a) {
      const result = await pool.query(
        `INSERT INTO cryoem_cs_actions (kind, record_id, project_uid, path_hash, path, title, user_id, user_name,
           requested_at, finished_at, status, detail, before_figures)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [a.kind, a.recordId, a.projectUid, hash(a.path), a.path, String(a.title || '').slice(0, 500), a.userId,
          String(a.userName || '').slice(0, 200), a.requestedAt, a.status === 'refused' ? a.requestedAt : null,
          a.status, String(a.detail || '').slice(0, 4000), a.before ? JSON.stringify(a.before) : null]
      );
      return Number(result.insertId);
    },

    async updateAction(id, changes) {
      const keys = Object.keys(changes).filter(k => COLUMNS[k]);
      await pool.query(
        `UPDATE cryoem_cs_actions SET ${keys.map(k => `${COLUMNS[k]} = ?`).join(', ')} WHERE id = ?`,
        [...keys.map(k => (k === 'detail' ? String(changes[k]).slice(0, 4000) : changes[k])), id]
      );
    },

    // being sent, running or of unknown outcome
    async unresolvedActions() {
      const rows = await pool.query(
        "SELECT * FROM cryoem_cs_actions WHERE status IN ('sending', 'running', 'unknown') ORDER BY id"
      );
      return rows.map(toAction);
    },

    // a folder's own log, newest first
    async actionsFor(path) {
      const rows = await pool.query(
        'SELECT * FROM cryoem_cs_actions WHERE path_hash = ? ORDER BY requested_at DESC, id DESC LIMIT 50', [hash(path)]
      );
      return rows.map(toAction);
    },

    async listFolders() {
      return (await pool.query('SELECT * FROM cryoem_cs_folders')).map(toFolder);
    },

    // creates the folder's row or updates where it was last seen; returns its id
    // share and discPoint are given only when cryoSPARC's files were seen there;
    // otherwise what was kept stays
    async saveSeen({ path, share, discPoint, inode, lastRecord, deletedAt, hidden }) {
      const values = [share, discPoint, inode, lastRecord ? JSON.stringify(lastRecord) : null, deletedAt, hidden ? 1 : 0];
      await pool.query(
        `INSERT INTO cryoem_cs_folders (path_hash, path, share, disc_point, inode, last_record, deleted_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE share = COALESCE(VALUES(share), share),
           disc_point = IF(VALUES(share) IS NULL, disc_point, VALUES(disc_point)),
           inode = COALESCE(VALUES(inode), inode),
           last_record = VALUES(last_record), deleted_at = VALUES(deleted_at), hidden = VALUES(hidden)`,
        [hash(path), path, ...values]
      );
      const rows = await pool.query('SELECT id FROM cryoem_cs_folders WHERE path_hash = ?', [hash(path)]);
      return rows[0].id;
    },

    async forgetRecord(ids) {
      if (!ids.length) return;
      await pool.query(`UPDATE cryoem_cs_folders SET last_record = NULL WHERE id IN (${marks(ids)})`, ids);
    },

    // A finished count with what it found leading outside the folder. `places`
    // null keeps the earlier figures and links (the count could not run).
    async saveCount(folderId, count) {
      if (count.places === null) {
        await pool.query(
          'UPDATE cryoem_cs_folders SET count_state = ?, count_signature = ?, links_complete = 0, counted_at = ? WHERE id = ?',
          [count.state, count.signature, count.countedAt, folderId]
        );
        return;
      }
      await inTurn(() => replaceCount(folderId, count));
    },

    // links in other folders that lead into `target`
    async linksInto(target, ownId) {
      const rows = await pool.query(
        `SELECT l.folder_id, f.path, l.target, l.links, l.example FROM cryoem_cs_links l
           JOIN cryoem_cs_folders f ON f.id = l.folder_id
          WHERE l.folder_id <> ? AND (l.target = ? OR LEFT(l.target, CHAR_LENGTH(?) + 1) = CONCAT(?, '/'))
          ORDER BY f.path, l.target`,
        [ownId, target, target, target]
      );
      return rows.map(r => ({ folderId: r.folder_id, path: r.path, target: r.target, links: r.links, example: r.example }));
    },

    async linksFrom(folderId) {
      return pool.query(
        'SELECT target, links, example FROM cryoem_cs_links WHERE folder_id = ? ORDER BY target', [folderId]
      );
    },

    // the folders last seen on the disc mounted at `point` no longer know it;
    // returns how many did
    async forgetDisc(point) {
      const result = await pool.query(
        'UPDATE cryoem_cs_folders SET share = NULL, disc_point = NULL WHERE disc_point = ?', [point]
      );
      return Number(result.affectedRows);
    },

    async setGroup(ids, groupId) {
      if (!ids.length) return;
      await pool.query(`UPDATE cryoem_cs_folders SET group_id = ? WHERE id IN (${marks(ids)})`, [groupId, ...ids]);
    },

    async setHidden(id) {
      await pool.query('UPDATE cryoem_cs_folders SET hidden = 1 WHERE id = ?', [id]);
    },

    async getValue(name) {
      const rows = await pool.query('SELECT value FROM cryoem_cs_state WHERE name = ?', [name]);
      return rows.length ? parse(rows[0].value) : null;
    },

    async setValue(name, value) {
      await pool.query(
        'INSERT INTO cryoem_cs_state (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
        [name, JSON.stringify(value)]
      );
    }
  };
}

module.exports = { createStore };
