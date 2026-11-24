// BAG time-request proposals (Northern cryo-EM BAG form): a user keeps
// drafts of their own proposals, edits them, and exports the filled form as
// a .docx. Experimental first step - each user only ever sees their own
// proposals. Everything this module needs from core comes through coreApi -
// see docs/MFF-Core_module-core-api.md.
const express = require('express');
const { SECTIONS, buildProposalDocx } = require('../utils/proposalDocx');

const FIELD_KEYS = SECTIONS.map(s => s.key);
const MAX_FIELD_LENGTH = 20000;

function fieldsFromBody(body) {
  const fields = { title: String(body.title || '').trim().slice(0, 200) };
  for (const key of FIELD_KEYS) {
    const value = body[key];
    fields[key] = value === undefined || value === null || value === '' ? null : String(value).slice(0, MAX_FIELD_LENGTH);
  }
  return fields;
}

function exportFilename(title) {
  const slug = String(title || 'proposal').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'proposal';
  return `BAG_time_request_${slug}.docx`;
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();

  // GET /api/cryoem/proposals - the caller's own proposals, newest edit first
  router.get('/proposals', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const rows = await conn.query('SELECT * FROM cryoem_proposals WHERE owner_id = ? ORDER BY updated_at DESC, id DESC', [req.user.id]);
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch proposals', message: err.message });
    } finally {
      conn.release();
    }
  });

  // POST /api/cryoem/proposals
  router.post('/proposals', coreApi.authenticateToken, async (req, res) => {
    const fields = fieldsFromBody(req.body || {});
    if (!fields.title) return res.status(400).json({ error: 'title is required' });
    const conn = await coreApi.pool.getConnection();
    try {
      const result = await conn.query(
        `INSERT INTO cryoem_proposals (title, ${FIELD_KEYS.join(', ')}, owner_id)
         VALUES (?, ${FIELD_KEYS.map(() => '?').join(', ')}, ?)`,
        [fields.title, ...FIELD_KEYS.map(k => fields[k]), req.user.id]
      );
      const [row] = await conn.query('SELECT * FROM cryoem_proposals WHERE id = ?', [result.insertId]);
      res.status(201).json(row);
    } catch (err) {
      res.status(500).json({ error: 'Failed to create proposal', message: err.message });
    } finally {
      conn.release();
    }
  });

  // PUT /api/cryoem/proposals/:id - owner only
  router.put('/proposals/:id', coreApi.authenticateToken, async (req, res) => {
    const fields = fieldsFromBody(req.body || {});
    if (!fields.title) return res.status(400).json({ error: 'title is required' });
    const conn = await coreApi.pool.getConnection();
    try {
      const result = await conn.query(
        `UPDATE cryoem_proposals SET title = ?, ${FIELD_KEYS.map(k => `${k} = ?`).join(', ')}
         WHERE id = ? AND owner_id = ?`,
        [fields.title, ...FIELD_KEYS.map(k => fields[k]), req.params.id, req.user.id]
      );
      if (!result.affectedRows) return res.status(404).json({ error: 'Proposal not found' });
      const [row] = await conn.query('SELECT * FROM cryoem_proposals WHERE id = ?', [req.params.id]);
      res.json(row);
    } catch (err) {
      res.status(500).json({ error: 'Failed to update proposal', message: err.message });
    } finally {
      conn.release();
    }
  });

  // DELETE /api/cryoem/proposals/:id - owner only
  router.delete('/proposals/:id', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const result = await conn.query('DELETE FROM cryoem_proposals WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Proposal not found' });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete proposal', message: err.message });
    } finally {
      conn.release();
    }
  });

  // GET /api/cryoem/proposals/:id/export - the filled-in BAG form as .docx, owner only
  router.get('/proposals/:id/export', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      const [row] = await conn.query('SELECT * FROM cryoem_proposals WHERE id = ? AND owner_id = ?', [req.params.id, req.user.id]);
      if (!row) return res.status(404).json({ error: 'Proposal not found' });
      const buffer = await buildProposalDocx(row);
      res.set({
        'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'Content-Disposition': `attachment; filename="${exportFilename(row.title)}"`
      });
      res.send(buffer);
    } catch (err) {
      res.status(500).json({ error: 'Failed to export proposal', message: err.message });
    } finally {
      conn.release();
    }
  });

  return router;
};
