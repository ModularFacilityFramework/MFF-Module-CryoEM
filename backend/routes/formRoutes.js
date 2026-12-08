// "eBIC session report" forms of the Forms page: one report per microscope
// session, with its samples, their pictures, a preview and a .docx. A report is
// in a project (read access shows it, write access changes it, as a proposal),
// and the Forms page right on core's Access page is needed for every call (the
// proposals of the same page: proposalRoutes.js). See ../forms/.
const express = require('express');
const report = require('../forms/sessionReport');
const { buildReportDocx } = require('../forms/reportDocx');
const { imageInfo } = require('../utils/imageInfo');
const { recordRights, withRights, targetProject } = require('../utils/projects');
const { onlyReading } = require('../utils/access');
const { syncItem, removeItem } = require('../utils/projectItems');
const { formsGuard, namesOf } = require('../forms/access');

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES_PER_SAMPLE = 12;
const MAX_CAPTION = 500;
const FIELDS = ['title', 'bag_session', 'microscope', 'start_at', 'end_at', 'people', 'magnification_note', 'notes', 'status'];
const IMAGE_FIELDS = 'id, sample_key, position, kind, caption, filename, mime_type, width_px, height_px, size_bytes';
const ID = /^\d{1,15}$/;

const caption = value => String(value || '').replace(/\p{Cc}/gu, ' ').trim().slice(0, MAX_CAPTION);
const parsed = row => ({ ...row, notes: row.notes || '', samples: report.samplesOf(row.samples) });
const filenameOf = row => {
  const slug = String(row.bag_session || row.title || 'session').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60);
  return `${slug || 'session'}_session_report.docx`;
};

module.exports = function buildRouter(coreApi) {
  const router = express.Router();
  const may = formsGuard(coreApi);

  // a report from before projects does not exist, but the rule is the same as a proposal's
  const rightsFor = user => onlyReading(coreApi, user, 'forms', recordRights(coreApi, user, row => {
    const own = Number(row.owner_id) === Number(user.id);
    return { canRead: own, canWrite: own, reason: null };
  }));

  // one the caller cannot see answers 404, the same as one that does not exist
  async function reportFor(conn, id, user, { write = false } = {}) {
    const rows = ID.test(String(id)) ? await conn.query('SELECT * FROM cryoem_session_reports WHERE id = ?', [id]) : [];
    const row = rows[0];
    const rights = row ? await rightsFor(user)(row) : null;
    if (!rights || !rights.canRead) return { status: 404, error: 'Report not found' };
    if (write && !rights.canWrite) return { status: 403, error: rights.reason };
    return { row, rights };
  }

  // the names of the people and groups chosen from core are core's own, not what
  // the page sent; a typed one (no id) is kept as it is
  async function nameOwners(samples) {
    const names = await namesOf(coreApi);
    let groups = [];
    if (samples.some(s => s.group_id) && coreApi.listGroups) {
      groups = await coreApi.listGroups().catch(err => {
        console.warn(`[cryoem] group names not read: ${err.message}`);
        return [];
      });
    }
    for (const sample of samples) {
      if (sample.owner_user_id) sample.owner_name = names(sample.owner_user_id) || sample.owner_name;
      const group = sample.group_id ? groups.find(g => Number(g.id) === Number(sample.group_id)) : null;
      if (group) sample.group_name = group.group_name;
    }
  }

  // a database connection per request, and one answer for what goes wrong
  const handle = (name, act) => async (req, res) => {
    let conn;
    try {
      conn = await coreApi.pool.getConnection();
      await act(req, res, conn);
    } catch (err) {
      console.error(`[cryoem] session report ${name}: ${err.message}`);
      if (!res.headersSent) res.status(500).json({ error: `Failed to ${name} the report`, message: err.message });
    } finally {
      if (conn) conn.release();
    }
  };

  const touch = (conn, id) => conn.query('UPDATE cryoem_session_reports SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [id]);
  const imagesOf = (conn, id) => conn.query(
    `SELECT ${IMAGE_FIELDS} FROM cryoem_session_report_images WHERE report_id = ? ORDER BY position, id`, [id]
  );

  async function sendSaved(req, res, conn, id, status) {
    const [saved] = await conn.query('SELECT * FROM cryoem_session_reports WHERE id = ?', [id]);
    const warning = await syncItem(coreApi, conn, req.headers.authorization, 'session_report', saved);
    const names = await namesOf(coreApi);
    res.status(status).json({
      ...withRights(parsed(saved), await rightsFor(req.user)(saved)),
      owner_name: names(saved.owner_id),
      project_item_warning: warning
    });
  }

  router.get('/session-reports', may, handle('list', async (req, res, conn) => {
    const rows = await conn.query('SELECT * FROM cryoem_session_reports ORDER BY updated_at DESC, id DESC');
    const rights = rightsFor(req.user);
    const names = await namesOf(coreApi);
    const visible = [];
    for (const row of rows) {
      const r = await rights(row);
      if (!r.canRead) continue;
      const full = parsed(row);
      visible.push({
        ...withRights(full, r),
        // the list needs no paragraphs
        samples: full.samples.map(s => ({ key: s.key, name: s.name })),
        notes: undefined,
        shown_title: report.shownTitle(full),
        owner_name: names(row.owner_id)
      });
    }
    res.json(visible);
  }));

  router.get('/session-reports/:id', may, handle('open', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const names = await namesOf(coreApi);
    return res.json({ ...withRights(parsed(found.row), found.rights), owner_name: names(found.row.owner_id) });
  }));

  router.post('/session-reports', may, handle('create', async (req, res, conn) => {
    const made = report.reportFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const target = await targetProject(coreApi, req, (req.body || {}).project_id, null);
    if (target.error) return res.status(target.status).json({ error: target.error });
    await nameOwners(made.report.samples);
    const result = await conn.query(
      `INSERT INTO cryoem_session_reports (${FIELDS.join(', ')}, samples, project_id, owner_id)
       VALUES (${FIELDS.map(() => '?').join(', ')}, ?, ?, ?)`,
      [...FIELDS.map(k => made.report[k]), JSON.stringify(made.report.samples), target.projectId, req.user.id]
    );
    return sendSaved(req, res, conn, Number(result.insertId), 201);
  }));

  // `version` is the one the page opened: a save over a newer one is refused
  router.put('/session-reports/:id', may, handle('save', async (req, res, conn) => {
    const made = report.reportFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const found = await reportFor(conn, req.params.id, req.user, { write: true });
    if (found.error) return res.status(found.status).json({ error: found.error });
    const target = await targetProject(coreApi, req, (req.body || {}).project_id, found.row);
    if (target.error) return res.status(target.status).json({ error: target.error });
    const version = Number((req.body || {}).version);
    await nameOwners(made.report.samples);
    const result = await conn.query(
      `UPDATE cryoem_session_reports SET ${FIELDS.map(k => `${k} = ?`).join(', ')}, samples = ?, project_id = ?, in_template = ?,
         version = version + 1, updated_at = CURRENT_TIMESTAMP
       WHERE id = ? AND version = ?`,
      [...FIELDS.map(k => made.report[k]), JSON.stringify(made.report.samples), target.projectId, target.inTemplate ? 1 : null,
        found.row.id, Number.isInteger(version) ? version : -1]
    );
    if (!result.affectedRows) {
      return res.status(409).json({
        error: 'Someone else saved this report after you opened it. Your text is still here: copy what you need, then press "Load the saved report".',
        code: 'changed'
      });
    }
    // the pictures of a sample that was removed go with it
    const keys = made.report.samples.map(s => s.key);
    await conn.query(
      `DELETE FROM cryoem_session_report_images WHERE report_id = ?${keys.length ? ` AND sample_key NOT IN (${keys.map(() => '?').join(', ')})` : ''}`,
      [found.row.id, ...keys]
    );
    return sendSaved(req, res, conn, Number(found.row.id), 200);
  }));

  router.delete('/session-reports/:id', may, handle('delete', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user, { write: true });
    if (found.error) return res.status(found.status).json({ error: found.error });
    const failed = await removeItem(coreApi, req.headers.authorization, 'session_report', found.row);
    const warning = failed ? `Deleted, but it could not be removed from the project's item list in Science (${failed}).` : null;
    await conn.query('DELETE FROM cryoem_session_reports WHERE id = ?', [found.row.id]);
    return res.json({ success: true, project_item_warning: warning });
  }));

  // ---- pictures: seen with read access, changed with write access ----

  router.get('/session-reports/:id/images', may, handle('list the pictures of', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user);
    if (found.error) return res.status(found.status).json({ error: found.error });
    return res.json(await imagesOf(conn, found.row.id));
  }));

  // POST .../images?sample=<key>&kind=class2d&name=file.png; the body is the picture file
  router.post('/session-reports/:id/images', may,
    express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_IMAGE_BYTES }),
    handle('add a picture to', async (req, res, conn) => {
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The request body must be the image file' });
      const info = imageInfo(req.body);
      if (!info) return res.status(400).json({ error: 'Only PNG, JPEG and GIF images are supported' });
      const found = await reportFor(conn, req.params.id, req.user, { write: true });
      if (found.error) return res.status(found.status).json({ error: found.error });
      const sample = String(req.query.sample || '');
      if (!report.samplesOf(found.row.samples).some(s => s.key === sample)) {
        return res.status(400).json({ error: 'Save the report first: this sample is not in the saved report.' });
      }
      const kind = report.IMAGE_KINDS.includes(String(req.query.kind)) ? String(req.query.kind) : 'other';
      const [{ n, last }] = await conn.query(
        'SELECT COUNT(*) AS n, MAX(position) AS last FROM cryoem_session_report_images WHERE report_id = ? AND sample_key = ?',
        [found.row.id, sample]
      );
      if (Number(n) >= MAX_IMAGES_PER_SAMPLE) return res.status(400).json({ error: `At most ${MAX_IMAGES_PER_SAMPLE} pictures per sample` });
      const name = String(req.query.name || `pasted-image.${info.ext}`).replace(/\p{Cc}/gu, '').slice(0, 255) || `image.${info.ext}`;
      const position = last === null ? 0 : Number(last) + 1;
      const result = await conn.query(
        `INSERT INTO cryoem_session_report_images (report_id, sample_key, position, kind, filename, mime_type, width_px, height_px, size_bytes, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [found.row.id, sample, position, kind, name, info.mime, info.width, info.height, req.body.length, req.body]
      );
      await touch(conn, found.row.id);
      return res.status(201).json({
        id: Number(result.insertId), sample_key: sample, position, kind, caption: '', filename: name,
        mime_type: info.mime, width_px: info.width, height_px: info.height, size_bytes: req.body.length
      });
    }));

  // the caption and kind of one picture
  router.put('/session-reports/:id/images/:imageId', may, handle('change a picture of', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user, { write: true });
    if (found.error) return res.status(found.status).json({ error: found.error });
    const given = req.body || {};
    const sets = [];
    const values = [];
    if (given.caption !== undefined) { sets.push('caption = ?'); values.push(caption(given.caption)); }
    if (given.kind !== undefined) {
      if (!report.IMAGE_KINDS.includes(given.kind)) return res.status(400).json({ error: `The kind is one of: ${report.IMAGE_KINDS.join(', ')}` });
      sets.push('kind = ?');
      values.push(given.kind);
    }
    if (!sets.length || !ID.test(req.params.imageId)) return res.status(400).json({ error: 'Nothing to change' });
    const result = await conn.query(
      `UPDATE cryoem_session_report_images SET ${sets.join(', ')} WHERE id = ? AND report_id = ?`,
      [...values, req.params.imageId, found.row.id]
    );
    if (!result.affectedRows) return res.status(404).json({ error: 'Image not found' });
    await touch(conn, found.row.id);
    return res.json({ success: true });
  }));

  // the order of one sample's pictures: every one of their ids, first to last
  router.put('/session-reports/:id/image-order', may, handle('order the pictures of', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user, { write: true });
    if (found.error) return res.status(found.status).json({ error: found.error });
    const sample = String((req.body || {}).sample_key || '');
    const ids = Array.isArray((req.body || {}).ids) ? req.body.ids.map(Number) : [];
    const have = (await imagesOf(conn, found.row.id)).filter(i => i.sample_key === sample).map(i => Number(i.id));
    if (ids.length !== have.length || new Set(ids).size !== ids.length || ids.some(i => !have.includes(i))) {
      return res.status(409).json({ error: 'The pictures changed meanwhile. They are listed again.' });
    }
    for (const [position, imageId] of ids.entries()) {
      await conn.query('UPDATE cryoem_session_report_images SET position = ? WHERE id = ? AND report_id = ?', [position, imageId, found.row.id]);
    }
    await touch(conn, found.row.id);
    return res.json({ success: true });
  }));

  router.get('/session-reports/:id/images/:imageId', may, handle('read a picture of', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const rows = ID.test(req.params.imageId) ? await conn.query(
      'SELECT mime_type, data FROM cryoem_session_report_images WHERE id = ? AND report_id = ?', [req.params.imageId, found.row.id]
    ) : [];
    if (!rows[0]) return res.status(404).json({ error: 'Image not found' });
    // somebody's upload on MFF's own origin: the browser must neither guess
    // another type for it nor run anything in it
    res.set({
      'Content-Type': rows[0].mime_type, 'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff'
    });
    return res.send(Buffer.from(rows[0].data));
  }));

  router.delete('/session-reports/:id/images/:imageId', may, handle('remove a picture from', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user, { write: true });
    if (found.error) return res.status(found.status).json({ error: found.error });
    const result = ID.test(req.params.imageId) ? await conn.query(
      'DELETE FROM cryoem_session_report_images WHERE id = ? AND report_id = ?', [req.params.imageId, found.row.id]
    ) : { affectedRows: 0 };
    if (!result.affectedRows) return res.status(404).json({ error: 'Image not found' });
    await touch(conn, found.row.id);
    return res.json({ success: true });
  }));

  // ---- the report as it will be printed, from what is saved ----

  router.get('/session-reports/:id/preview', may, handle('preview', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user);
    if (found.error) return res.status(found.status).json({ error: found.error });
    return res.json(report.layout(parsed(found.row), await imagesOf(conn, found.row.id)));
  }));

  router.get('/session-reports/:id/export', may, handle('export', async (req, res, conn) => {
    const found = await reportFor(conn, req.params.id, req.user);
    if (found.error) return res.status(found.status).json({ error: found.error });
    const images = await conn.query(
      `SELECT ${IMAGE_FIELDS}, data FROM cryoem_session_report_images WHERE report_id = ? ORDER BY position, id`, [found.row.id]
    );
    const buffer = await buildReportDocx(report.layout(parsed(found.row), images.map(i => ({ ...i, data: Buffer.from(i.data) }))));
    res.set({
      'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'Content-Disposition': `attachment; filename="${filenameOf(found.row)}"`
    });
    return res.send(buffer);
  }));

  router.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'Image is larger than 8 MB' });
    return next(err);
  });

  return router;
};

// an experiment makes a report with the same columns
module.exports.FIELDS = FIELDS;
