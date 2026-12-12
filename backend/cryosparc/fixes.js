// The Classification view's corrections (tables cryoem_cs_project_fixes and
// cryoem_cs_account_fixes, see ../db/schema.sql), made by administrators and
// developers. They are put over what MFF matched by itself (./classify.js,
// applyFixes); nothing in cryoSPARC is changed by them. Times are milliseconds
// since 1970.
//
// A project's row: datasetIds (a list of dataset ids, [] for none) or null when
// the datasets are not corrected; ownerUserId (an MFF account) or null when the
// owner is not corrected; validatedAt when the project was marked validated;
// projectName, the MFF project it will go into (with its owner), or null;
// mffProjectId, the existing MFF project picked (projectName is then its
// title), or null for a new name.
// Taking the owner set by hand away takes the name away too.
// An account's row: mffUserId, or null for "no MFF account". Without a row the
// automatic match stands.

const ids = text => {
  if (text === null || text === undefined) return null;
  try {
    const list = JSON.parse(text);
    return Array.isArray(list) ? list.map(Number).filter(Number.isInteger) : null;
  } catch {
    return null;
  }
};

const projectRow = r => ({
  uid: r.project_uid,
  datasetIds: ids(r.dataset_ids),
  ownerUserId: r.owner_user_id === null ? null : Number(r.owner_user_id),
  validatedAt: r.validated_at === null ? null : Number(r.validated_at),
  validatedByName: r.validated_by_name || '',
  updatedAt: Number(r.updated_at),
  updatedByName: r.updated_by_name || '',
  projectName: r.project_name || null,
  projectNameAt: r.project_name_at === null || r.project_name_at === undefined ? null : Number(r.project_name_at),
  projectNameByName: r.project_name_by_name || '',
  mffProjectId: r.mff_project_id === null || r.mff_project_id === undefined ? null : Number(r.mff_project_id)
});

const accountRow = r => ({
  csId: r.cs_user_id,
  mffUserId: r.mff_user_id === null ? null : Number(r.mff_user_id),
  updatedAt: Number(r.updated_at),
  updatedByName: r.updated_by_name || ''
});

const empty = row => row.datasetIds === null && row.ownerUserId === null && row.validatedAt === null && !row.projectName;

function createFixStore(pool) {
  return {
    // { projects: Map uid -> row, accounts: Map csId -> row }
    async list() {
      // core's pool is the mariadb driver: a SELECT gives the rows themselves
      const [projects, accounts] = await Promise.all([
        pool.query('SELECT * FROM cryoem_cs_project_fixes'),
        pool.query('SELECT * FROM cryoem_cs_account_fixes')
      ]);
      return {
        projects: new Map(projects.map(r => [r.project_uid, projectRow(r)])),
        accounts: new Map(accounts.map(r => [r.cs_user_id, accountRow(r)]))
      };
    },

    // change: any of { datasetIds: [ids] | null, ownerUserId: id | null, validated: boolean,
    // projectName: text | null, mffProjectId: id | null (with projectName) }
    // where null puts the automatic value back. by: { id, name }. The row, or null
    // when nothing is corrected any more.
    async setProject(uid, change, by, at) {
      const [found] = await pool.query('SELECT * FROM cryoem_cs_project_fixes WHERE project_uid = ?', [uid]);
      const row = found ? projectRow(found)
        : { uid, datasetIds: null, ownerUserId: null, validatedAt: null, validatedByName: '', projectName: null, projectNameAt: null, projectNameByName: '', mffProjectId: null };
      let validatedBy = found ? found.validated_by : null;
      if ('datasetIds' in change) row.datasetIds = change.datasetIds;
      if ('ownerUserId' in change) row.ownerUserId = change.ownerUserId;
      const name = 'projectName' in change ? change.projectName : (row.ownerUserId === null ? null : row.projectName);
      const projectId = name ? ('projectName' in change ? (change.mffProjectId || null) : row.mffProjectId) : null;
      if (name !== row.projectName || projectId !== row.mffProjectId) {
        row.projectName = name || null;
        row.projectNameAt = name ? at : null;
        row.projectNameByName = name ? by.name : '';
        row.mffProjectId = projectId;
      }
      if ('validated' in change) {
        row.validatedAt = change.validated ? at : null;
        row.validatedByName = change.validated ? by.name : '';
        validatedBy = change.validated ? by.id : null;
      }
      if (empty(row)) {
        await pool.query('DELETE FROM cryoem_cs_project_fixes WHERE project_uid = ?', [uid]);
        return null;
      }
      await pool.query(
        `INSERT INTO cryoem_cs_project_fixes (project_uid, dataset_ids, owner_user_id, validated_at, validated_by,
           validated_by_name, updated_at, updated_by, updated_by_name, project_name, project_name_at, project_name_by_name, mff_project_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE dataset_ids = VALUES(dataset_ids), owner_user_id = VALUES(owner_user_id),
           validated_at = VALUES(validated_at), validated_by = VALUES(validated_by), validated_by_name = VALUES(validated_by_name),
           updated_at = VALUES(updated_at), updated_by = VALUES(updated_by), updated_by_name = VALUES(updated_by_name),
           project_name = VALUES(project_name), project_name_at = VALUES(project_name_at), project_name_by_name = VALUES(project_name_by_name),
           mff_project_id = VALUES(mff_project_id)`,
        [uid, row.datasetIds === null ? null : JSON.stringify(row.datasetIds), row.ownerUserId, row.validatedAt, validatedBy,
          String(row.validatedByName).slice(0, 200), at, by.id, String(by.name).slice(0, 200),
          row.projectName, row.projectNameAt, String(row.projectNameByName).slice(0, 200), row.mffProjectId]
      );
      return { ...row, updatedAt: at, updatedByName: by.name };
    },

    // mffUserId: an MFF account, or null for "no MFF account"; automatic: true
    // drops the correction
    async setAccount(csId, login, { mffUserId = null, automatic = false }, by, at) {
      if (automatic) {
        await pool.query('DELETE FROM cryoem_cs_account_fixes WHERE cs_user_id = ?', [csId]);
        return null;
      }
      await pool.query(
        `INSERT INTO cryoem_cs_account_fixes (cs_user_id, cs_login, mff_user_id, updated_at, updated_by, updated_by_name)
         VALUES (?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE cs_login = VALUES(cs_login), mff_user_id = VALUES(mff_user_id),
           updated_at = VALUES(updated_at), updated_by = VALUES(updated_by), updated_by_name = VALUES(updated_by_name)`,
        [csId, String(login || '').slice(0, 120), mffUserId, at, by.id, String(by.name).slice(0, 200)]
      );
      return { csId, mffUserId, updatedAt: at, updatedByName: by.name };
    }
  };
}

module.exports = { createFixStore };
