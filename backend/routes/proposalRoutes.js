// BAG time-request proposals (Northern cryo-EM BAG form): a user keeps
// drafts of their own proposals, edits them, attaches pictures (atlas,
// micrographs, 2D classes, 3D maps - stored in cryoem_proposal_images, not in
// the page state) and exports the filled form as a .docx. Experimental first
// step - each user only ever sees their own proposals. Everything this module needs from core comes through coreApi -
// see docs/MFF-Core_module-core-api.md.
const express = require('express');
const { SECTIONS, IMAGE_SECTIONS, GRID_OPTIONS, buildProposalDocx } = require('../utils/proposalDocx');
const { imageInfo } = require('../utils/imageInfo');

const FIELD_KEYS = SECTIONS.map(s => s.key);
const MAX_FIELD_LENGTH = 20000;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_PER_SECTION = 12;

// Short text fields of the safety declaration (eBIC / Diamond): column -> max length
const SAFETY_KEYS = { protein_acronym: 100, protein_function: 500, expression_organism: 200 };
const NUMBER_KEYS = ['particle_size_angstrom', 'particle_mass_kda'];
// Short values of the "particles / micrographs / tomograms" question
const COLLECTION_KEYS = ['particles_per_grid', 'micrographs_requested', 'tomograms_requested'];
// Point groups accepted by RELION / cryoSPARC: C1, Cn, Dn, T, O, I
const SYMMETRY_RE = /^(C([2-9]|[1-9]\d)|D([2-9]|[1-9]\d)|T|O|I)$/;
// The applicant: a core user (applicant_user_id; applicant_name is the
// "First Last" name, filled in by the server from coreApi.listUsers),
// who may also be someone who is not in the app: then there is no id and
// applicant_name is the name as typed. Job status and group are each picked
// from core's own values (id kept: applicant_job_position_id,
// applicant_group_id) or typed freely; the text as typed is what is printed.
// The page prefills them from the picked person's core record and never locks
// them.
const APPLICANT_KEYS = [
  'applicant_user_id', 'applicant_name',
  'applicant_job_position_id', 'applicant_job_position',
  'applicant_group_id', 'applicant_group'
];
const EXTRA_KEYS = [...Object.keys(SAFETY_KEYS), ...NUMBER_KEYS, 'symmetry', ...Object.keys(GRID_OPTIONS), ...COLLECTION_KEYS, ...APPLICANT_KEYS];
const ALL_KEYS = [...FIELD_KEYS, ...EXTRA_KEYS];

function isEmpty(v) {
  return v === undefined || v === null || String(v).trim() === '';
}

// Returns { fields } or { error }.
function fieldsFromBody(body) {
  const fields = { title: String(body.title || '').trim().slice(0, 200) };
  for (const key of FIELD_KEYS) {
    const value = body[key];
    fields[key] = value === undefined || value === null || value === '' ? null : String(value).slice(0, MAX_FIELD_LENGTH);
  }
  for (const [key, max] of Object.entries(SAFETY_KEYS)) {
    fields[key] = isEmpty(body[key]) ? null : String(body[key]).trim().slice(0, max);
  }
  for (const key of NUMBER_KEYS) {
    if (isEmpty(body[key])) { fields[key] = null; continue; }
    const n = Number(String(body[key]).trim().replace(',', '.'));
    if (!Number.isFinite(n) || n < 0 || n > 1e9) return { error: `${key} must be a positive number` };
    fields[key] = n;
  }
  for (const [key, allowed] of Object.entries(GRID_OPTIONS)) {
    if (isEmpty(body[key])) { fields[key] = null; continue; }
    const v = String(body[key]).trim();
    if (!allowed.includes(v)) return { error: `${key} must be one of ${allowed.join(', ')}` };
    fields[key] = v;
  }
  for (const key of COLLECTION_KEYS) fields[key] = isEmpty(body[key]) ? null : String(body[key]).trim().slice(0, 20);
  // once the short fields are used, the old free-text answer is superseded
  if (COLLECTION_KEYS.some(k => fields[k] !== null)) fields.collection_request = null;
  // UltrAuFoil grids are gold only (gold foil on a gold mesh)
  if (fields.grid_foil === 'UltrAuFoil') fields.grid_metal = 'Au';
  // once the menus are used, the old free-text grid type is superseded
  if (Object.keys(GRID_OPTIONS).some(k => fields[k] !== null)) fields.grid_type = null;
  for (const key of ['applicant_job_position_id', 'applicant_group_id']) {
    const id = isEmpty(body[key]) ? null : Number(body[key]);
    if (id !== null && (!Number.isInteger(id) || id <= 0)) return { error: `${key} must be an id` };
    fields[key] = id;
  }
  fields.applicant_job_position = isEmpty(body.applicant_job_position) ? null : String(body.applicant_job_position).trim().slice(0, 100);
  fields.applicant_group = isEmpty(body.applicant_group) ? null : String(body.applicant_group).trim().slice(0, 200);
  fields.applicant_name = isEmpty(body.applicant_name) ? null : String(body.applicant_name).trim().slice(0, 200); // typed name; the label of a picked user replaces it
  if (isEmpty(body.applicant_user_id)) {
    fields.applicant_user_id = null;
  } else {
    const id = Number(body.applicant_user_id);
    if (!Number.isInteger(id) || id <= 0) return { error: 'applicant_user_id must be a user id' };
    fields.applicant_user_id = id;
  }
  if (isEmpty(body.symmetry)) {
    fields.symmetry = null;
  } else {
    const sym = String(body.symmetry).trim().toUpperCase();
    if (sym !== 'C1' && !SYMMETRY_RE.test(sym)) return { error: 'symmetry must be C1, Cn, Dn (n = 2 or more), T, O or I' };
    fields.symmetry = sym;
  }
  return { fields };
}

// The person's name as printed: first and last name, never the login username
// (the username only stands in when core has no name for the person).
function userLabel(u) {
  return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.username;
}

// A proposal saved before the username was dropped holds "First Last (username)".
function withoutUsername(name) {
  return typeof name === 'string' ? name.replace(/\s*\([^()]*\)\s*$/, '') : name;
}

// Checks the chosen applicant against core's user list and fills applicant_name.
// Returns an error message or null.
// Core's own job positions / groups (older core without the function: none).
async function listJobPositionsOf(coreApi) {
  return typeof coreApi.listJobPositions === 'function' ? coreApi.listJobPositions() : [];
}
async function listGroupsOf(coreApi) {
  return typeof coreApi.listGroups === 'function' ? coreApi.listGroups() : [];
}

// A user's job position and group as core records them: { job_position_id,
// job_position, group_id, group } (null where core has none). Looked up
// without a status filter, so an applicant stored earlier stays valid if they
// have since been set inactive. Returns null for an unknown user.
async function applicantRecord(coreApi, userId) {
  const [users, positions, groups] = await Promise.all([coreApi.listUsers(), listJobPositionsOf(coreApi), listGroupsOf(coreApi)]);
  const user = users.find(u => Number(u.id) === Number(userId));
  if (!user) return null;
  const position = user.job_position ? positions.find(p => p.name === user.job_position) : null;
  const group = user.group_id == null ? null : groups.find(g => Number(g.id) === Number(user.group_id));
  return {
    user,
    positions,
    groups,
    job_position_id: position ? Number(position.id) : null,
    job_position: user.job_position || null,
    group_id: group ? Number(group.id) : null,
    group: group ? group.group_name : null
  };
}

// Settles the applicant fields before saving.
// - A picked user (applicant_user_id) must exist in core; the stored name is
//   then that user's "First Last" name. With no picked user the
//   name is the text as typed (or none).
// - Job status and group: the text as typed is what is stored and printed. A
//   picked core id is kept only if it is one of core's own job positions /
//   groups; with no text, a valid id supplies core's name. Nothing is taken
//   from the user's core record here (the page prefills from it, and the user
//   may change it), so clearing a field stays cleared.
// Returns an error message or null.
async function resolveApplicant(coreApi, fields) {
  const [users, positions, groups] = await Promise.all([
    fields.applicant_user_id === null ? [] : coreApi.listUsers(),
    listJobPositionsOf(coreApi),
    listGroupsOf(coreApi)
  ]);

  if (fields.applicant_user_id !== null) {
    const user = users.find(u => Number(u.id) === fields.applicant_user_id);
    if (!user) return 'applicant is not a known user';
    fields.applicant_name = userLabel(user);
  }

  const position = positions.find(p => Number(p.id) === fields.applicant_job_position_id);
  fields.applicant_job_position_id = position ? Number(position.id) : null;
  if (!fields.applicant_job_position && position) fields.applicant_job_position = position.name;

  const group = groups.find(g => Number(g.id) === fields.applicant_group_id);
  fields.applicant_group_id = group ? Number(group.id) : null;
  if (!fields.applicant_group && group) fields.applicant_group = group.group_name;
  return null;
}

function exportFilename(title) {
  const slug = String(title || 'proposal').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'proposal';
  return `BAG_time_request_${slug}.docx`;
}

module.exports = function buildRouter(coreApi) {
  const router = express.Router();

  // GET /api/cryoem/applicants/:userId - the person's job position and group as
  // core records them (the page locks those pickers when core has a value).
  // Who can be chosen is core's own UserPicker; nothing here lists people.
  router.get('/applicants/:userId', coreApi.authenticateToken, async (req, res) => {
    try {
      const rec = await applicantRecord(coreApi, req.params.userId);
      if (!rec) return res.status(404).json({ error: 'User not found' });
      res.json({ job_position_id: rec.job_position_id, job_position: rec.job_position, group_id: rec.group_id, group: rec.group });
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch user', message: err.message });
    }
  });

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
    const { fields, error } = fieldsFromBody(req.body || {});
    if (error) return res.status(400).json({ error });
    if (!fields.title) return res.status(400).json({ error: 'title is required' });
    const conn = await coreApi.pool.getConnection();
    try {
      const applicantError = await resolveApplicant(coreApi, fields);
      if (applicantError) return res.status(400).json({ error: applicantError });
      const result = await conn.query(
        `INSERT INTO cryoem_proposals (title, ${ALL_KEYS.join(', ')}, owner_id)
         VALUES (?, ${ALL_KEYS.map(() => '?').join(', ')}, ?)`,
        [fields.title, ...ALL_KEYS.map(k => fields[k]), req.user.id]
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
    const { fields, error } = fieldsFromBody(req.body || {});
    if (error) return res.status(400).json({ error });
    if (!fields.title) return res.status(400).json({ error: 'title is required' });
    const conn = await coreApi.pool.getConnection();
    try {
      const applicantError = await resolveApplicant(coreApi, fields);
      if (applicantError) return res.status(400).json({ error: applicantError });
      const result = await conn.query(
        `UPDATE cryoem_proposals SET title = ?, ${ALL_KEYS.map(k => `${k} = ?`).join(', ')}
         WHERE id = ? AND owner_id = ?`,
        [fields.title, ...ALL_KEYS.map(k => fields[k]), req.params.id, req.user.id]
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
      const images = await conn.query(
        `SELECT section, filename, mime_type, width_px, height_px, data
         FROM cryoem_proposal_images WHERE proposal_id = ? ORDER BY id`, [row.id]
      );
      // older saves hold "First Last (username)": print the name only
      if (row.applicant_user_id != null) row.applicant_name = withoutUsername(row.applicant_name);
      const buffer = await buildProposalDocx(row, images);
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

  // ---- pictures attached to a proposal (owner only) ----

  // Resolves to the proposal row when it exists and belongs to the caller.
  async function ownProposal(conn, id, user) {
    const [row] = await conn.query('SELECT id FROM cryoem_proposals WHERE id = ? AND owner_id = ?', [id, user.id]);
    return row || null;
  }

  // GET /api/cryoem/proposals/:id/images - list (no picture data)
  router.get('/proposals/:id/images', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      if (!await ownProposal(conn, req.params.id, req.user)) return res.status(404).json({ error: 'Proposal not found' });
      const rows = await conn.query(
        `SELECT id, section, filename, mime_type, width_px, height_px, size_bytes
         FROM cryoem_proposal_images WHERE proposal_id = ? ORDER BY id`, [req.params.id]
      );
      res.json(rows);
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch images', message: err.message });
    } finally {
      conn.release();
    }
  });

  // POST /api/cryoem/proposals/:id/images?section=atlas&name=file.png
  // The body is the raw picture file (Content-Type: image/*), at most 8 MB.
  router.post(
    '/proposals/:id/images',
    coreApi.authenticateToken,
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_IMAGE_BYTES }),
    async (req, res) => {
      const section = String(req.query.section || '');
      if (!IMAGE_SECTIONS.includes(section)) return res.status(400).json({ error: `section must be one of ${IMAGE_SECTIONS.join(', ')}` });
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The request body must be the image file' });
      const info = imageInfo(req.body);
      if (!info) return res.status(400).json({ error: 'Only PNG, JPEG and GIF images are supported' });
      // eslint-disable-next-line no-control-regex
      const filename = String(req.query.name || `pasted-image.${info.ext}`).replace(/[\u0000-\u001F\u007F]/g, '').slice(0, 255) || `image.${info.ext}`;

      const conn = await coreApi.pool.getConnection();
      try {
        if (!await ownProposal(conn, req.params.id, req.user)) return res.status(404).json({ error: 'Proposal not found' });
        const [{ n }] = await conn.query(
          'SELECT COUNT(*) AS n FROM cryoem_proposal_images WHERE proposal_id = ? AND section = ?', [req.params.id, section]
        );
        if (Number(n) >= MAX_IMAGES_PER_SECTION) return res.status(400).json({ error: `At most ${MAX_IMAGES_PER_SECTION} images per section` });
        const result = await conn.query(
          `INSERT INTO cryoem_proposal_images (proposal_id, section, filename, mime_type, width_px, height_px, size_bytes, data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [req.params.id, section, filename, info.mime, info.width, info.height, req.body.length, req.body]
        );
        res.status(201).json({
          id: Number(result.insertId), section, filename, mime_type: info.mime,
          width_px: info.width, height_px: info.height, size_bytes: req.body.length
        });
      } catch (err) {
        res.status(500).json({ error: 'Failed to store image', message: err.message });
      } finally {
        conn.release();
      }
    }
  );

  // GET /api/cryoem/proposals/:id/images/:imageId - the picture itself
  router.get('/proposals/:id/images/:imageId', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      if (!await ownProposal(conn, req.params.id, req.user)) return res.status(404).json({ error: 'Proposal not found' });
      const [row] = await conn.query(
        'SELECT mime_type, data FROM cryoem_proposal_images WHERE id = ? AND proposal_id = ?', [req.params.imageId, req.params.id]
      );
      if (!row) return res.status(404).json({ error: 'Image not found' });
      res.set({ 'Content-Type': row.mime_type, 'Cache-Control': 'private, max-age=3600' });
      res.send(Buffer.from(row.data));
    } catch (err) {
      res.status(500).json({ error: 'Failed to fetch image', message: err.message });
    } finally {
      conn.release();
    }
  });

  // DELETE /api/cryoem/proposals/:id/images/:imageId
  router.delete('/proposals/:id/images/:imageId', coreApi.authenticateToken, async (req, res) => {
    const conn = await coreApi.pool.getConnection();
    try {
      if (!await ownProposal(conn, req.params.id, req.user)) return res.status(404).json({ error: 'Proposal not found' });
      const result = await conn.query('DELETE FROM cryoem_proposal_images WHERE id = ? AND proposal_id = ?', [req.params.imageId, req.params.id]);
      if (!result.affectedRows) return res.status(404).json({ error: 'Image not found' });
      res.json({ success: true });
    } catch (err) {
      res.status(500).json({ error: 'Failed to delete image', message: err.message });
    } finally {
      conn.release();
    }
  });

  // body-parser errors from the upload route (picture over the size limit)
  router.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Image is larger than 8 MB' });
    return next(err);
  });

  return router;
};
