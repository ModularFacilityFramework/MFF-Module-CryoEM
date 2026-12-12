// The cryoSPARC jobs the AI chat queued for people (cryoem_cs_ai_jobs): who
// asked, what they confirmed, and what became of the call. A row is written
// before anything is made, so that nothing in cryoSPARC is without one. Times
// are milliseconds since 1970.
//   status  creating  the calls are being made
//           queued    cryoSPARC took it
//           failed    it was not queued (a job may be left, not queued)
//           unknown   it is not known whether cryoSPARC did the last call
//           ended     queued once, and since completed, failed, killed or gone

const SAVED = { status: 'status', detail: 'detail', jobUid: 'job_uid', updatedAt: 'updated_at' };
const toRow = r => ({
  id: Number(r.id),
  userId: Number(r.user_id),
  createdAt: Number(r.created_at),
  projectUid: r.project_uid,
  workspaceUid: r.workspace_uid,
  jobUid: r.job_uid || '',
  typeKey: r.type_key,
  status: r.status
});

function createAiJobStore(pool) {
  return {
    async add({ userId, userName, at, projectUid, workspaceUid, typeKey, jobType, confirmation, planId, clickedAt, answerId, request }) {
      const result = await pool.query(
        `INSERT INTO cryoem_cs_ai_jobs (user_id, user_name, created_at, updated_at, project_uid, workspace_uid, type_key,
           job_type, origin, status, confirmation, plan_id, clicked_at, answer_id, request)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ai', 'creating', ?, ?, ?, ?, ?)`,
        [userId, String(userName || '').slice(0, 200), at, at, projectUid, workspaceUid, typeKey, jobType,
          confirmation, planId, clickedAt, String(answerId || '').slice(0, 80), JSON.stringify(request)]
      );
      return Number(result.insertId);
    },

    async save(id, fields) {
      const names = Object.keys(fields).filter(name => SAVED[name]);
      if (!names.length) return;
      await pool.query(
        `UPDATE cryoem_cs_ai_jobs SET ${names.map(n => `${SAVED[n]} = ?`).join(', ')} WHERE id = ?`,
        [...names.map(n => (n === 'detail' ? String(fields[n]).slice(0, 1000) : fields[n])), id]
      );
    },

    // the jobs a person's AI chat made, newest first
    async madeBy(userId) {
      return (await pool.query(
        `SELECT * FROM cryoem_cs_ai_jobs WHERE user_id = ? AND job_uid IS NOT NULL AND job_uid <> '' ORDER BY created_at DESC, id DESC LIMIT 500`,
        [userId]
      )).map(toRow);
    },

    // the row of a job the person's AI chat made, or null
    async byJob(userId, projectUid, jobUid) {
      const rows = await pool.query(
        'SELECT * FROM cryoem_cs_ai_jobs WHERE user_id = ? AND project_uid = ? AND job_uid = ? ORDER BY id DESC LIMIT 1',
        [userId, projectUid, jobUid]
      );
      return rows.length ? toRow(rows[0]) : null;
    },

    // those of a person that may still be queued or running
    async openOf(userId) {
      return (await pool.query(
        `SELECT * FROM cryoem_cs_ai_jobs WHERE user_id = ? AND status IN ('creating', 'queued', 'unknown') ORDER BY id`,
        [userId]
      )).map(toRow);
    }
  };
}

module.exports = { createAiJobStore };
