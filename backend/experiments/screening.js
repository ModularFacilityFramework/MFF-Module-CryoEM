// Tundra screening of an experiment: which grids were looked at, and what was
// kept to document it: an atlas screenshot, square and hole images, and the
// magnification for acquiring particles. Added by hand for now; TemControl will
// send the same through Nucleo later (`source` will then say so). The processing
// of a screening dataset is the dataset's own result (the Results part): a
// screening can point to that dataset to show it here.
const express = require('express');
const { isDay } = require('./model');
const { imageInfo } = require('../utils/imageInfo');

const KINDS = ['atlas', 'square', 'hole', 'other'];
const OUTCOMES = ['', 'suitable', 'not_suitable', 'unclear'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGES = 24;
const ID = /^\d{1,15}$/;
const FIELDS = ['line_id', 'box_id', 'box_label', 'grid_position', 'dataset_id', 'screened_on', 'magnification', 'outcome', 'notes'];

// control characters other than a new line and a tab are never kept
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const text = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(/\r\n?/g, '\n').replace(UNPRINTABLE, '').trim().slice(0, max);
const line = (value, max) => text(value, max).replace(/\s+/g, ' ');
const optionalId = value => (value === null || value === undefined || value === '' ? null : Number(value));

// the request body -> { screening } or { error }
function screeningFrom(body) {
  const given = body || {};
  const screening = {
    line_id: optionalId(given.line_id),
    box_id: optionalId(given.box_id),
    grid_position: optionalId(given.grid_position),
    dataset_id: optionalId(given.dataset_id),
    screened_on: String(given.screened_on || ''),
    magnification: line(given.magnification, 60),
    outcome: String(given.outcome || ''),
    notes: text(given.notes, 4000)
  };
  for (const key of ['line_id', 'box_id', 'dataset_id']) {
    if (screening[key] !== null && !(Number.isInteger(screening[key]) && screening[key] > 0)) return { error: 'Choose the sample, the grid box and the dataset from the lists.' };
  }
  if (screening.grid_position !== null && ![1, 2, 3, 4].includes(screening.grid_position)) return { error: 'A grid position is 1 to 4.' };
  if (screening.grid_position !== null && screening.box_id === null) return { error: 'Choose the grid box that position is in.' };
  if (!isDay(screening.screened_on)) return { error: 'Give the day of the screening as a date.' };
  if (!OUTCOMES.includes(screening.outcome)) return { error: 'Choose how the grid looked from the list.' };
  return { screening };
}

function addScreeningRoutes(router, { manage, view, handle, oneRow, touch, stale, linesOf }) {
  const noScreening = res => res.status(404).json({ error: 'That screening is not there any more.' });
  const noExperiment = res => res.status(404).json({ error: 'That experiment is not there any more.' });

  async function screeningOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_screenings', req.params.sid);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }

  // everything the screening part shows
  async function listOf(conn, req, experimentId) {
    const rows = await conn.query('SELECT * FROM cryoem_screenings WHERE experiment_id = ? ORDER BY COALESCE(NULLIF(screened_on, \'\'), \'9999\') DESC, id DESC', [experimentId]);
    const images = rows.length
      ? await conn.query(
        `SELECT id, screening_id, kind, caption, filename, mime_type, width_px, height_px, size_bytes FROM cryoem_screening_images
          WHERE screening_id IN (${rows.map(() => '?').join(', ')}) ORDER BY id`, rows.map(r => r.id)
      ) : [];
    const lines = await linesOf(conn, experimentId, req.user);
    const boxes = await conn.query(
      `SELECT DISTINCT b.id, b.number FROM cryoem_grid_boxes b
         JOIN cryoem_experiment_line_boxes lb ON lb.box_id = b.id
         JOIN cryoem_experiment_lines l ON l.id = lb.line_id WHERE l.experiment_id = ? ORDER BY b.number`, [experimentId]
    );
    const datasets = await conn.query(
      `SELECT d.id, d.label, d.line_id, p.job_uid, p.job_title, p.job_type, p.project_uid
         FROM cryoem_experiment_datasets d LEFT JOIN cryoem_experiment_processing p ON p.dataset_id = d.id
        WHERE d.experiment_id = ? AND d.kind = 'screening' ORDER BY d.id`, [experimentId]
    );
    return {
      screenings: rows.map(r => {
        const ds = r.dataset_id ? datasets.find(d => Number(d.id) === Number(r.dataset_id)) : null;
        const box = r.box_id ? boxes.find(b => Number(b.id) === Number(r.box_id)) : null;
        return {
          id: Number(r.id), line_id: r.line_id === null ? null : Number(r.line_id), box_id: r.box_id === null ? null : Number(r.box_id),
          box_label: r.box_label || (box ? box.number : ''), grid_position: r.grid_position, dataset_id: r.dataset_id === null ? null : Number(r.dataset_id),
          screened_on: r.screened_on, magnification: r.magnification, outcome: r.outcome, notes: r.notes || '', source: r.source, version: r.version,
          sample_name: (lines.find(l => l.id === r.line_id) || {}).name || '',
          result: ds && ds.job_uid ? { job_uid: ds.job_uid, job_title: ds.job_title, job_type: ds.job_type, project_uid: ds.project_uid } : null,
          images: images.filter(i => Number(i.screening_id) === Number(r.id)).map(i => ({ ...i, id: Number(i.id) }))
        };
      }),
      lines: lines.map(l => ({ id: l.id, name: l.name })),
      boxes: boxes.map(b => ({ id: Number(b.id), number: b.number })),
      datasets: datasets.map(d => ({ id: Number(d.id), label: d.label, line_id: d.line_id === null ? null : Number(d.line_id) }))
    };
  }

  router.get('/experiments/:id/screenings', view, handle('list the screenings', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return noExperiment(res);
    return res.json(await listOf(conn, req, Number(req.params.id)));
  }));

  // the line, box and dataset must belong to this experiment
  async function problemOf(conn, experimentId, s) {
    if (s.line_id !== null) {
      const [l] = await conn.query('SELECT id FROM cryoem_experiment_lines WHERE id = ? AND experiment_id = ?', [s.line_id, experimentId]);
      if (!l) return 'That sample is not in this experiment.';
    }
    if (s.box_id !== null) {
      const [b] = await conn.query('SELECT id, number FROM cryoem_grid_boxes WHERE id = ?', [s.box_id]);
      if (!b) return 'That grid box is not there.';
      s.box_label = b.number;
    } else s.box_label = '';
    if (s.dataset_id !== null) {
      const [d] = await conn.query('SELECT id FROM cryoem_experiment_datasets WHERE id = ? AND experiment_id = ?', [s.dataset_id, experimentId]);
      if (!d) return 'That dataset is not in this experiment.';
    }
    return '';
  }

  router.post('/experiments/:id/screenings', manage, handle('add the screening', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const made = screeningFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const problem = await problemOf(conn, experiment.id, made.screening);
    if (problem) return res.status(400).json({ error: problem });
    const result = await conn.query(
      `INSERT INTO cryoem_screenings (experiment_id, ${FIELDS.join(', ')}, owner_id) VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?)`,
      [experiment.id, ...FIELDS.map(k => made.screening[k]), req.user.id]
    );
    await touch(conn, experiment.id);
    return res.status(201).json({ id: Number(result.insertId), ...(await listOf(conn, req, experiment.id)) });
  }));

  router.put('/experiments/:id/screenings/:sid', manage, handle('save the screening', async (req, res, conn) => {
    const existing = await screeningOf(conn, req);
    if (!existing) return noScreening(res);
    const made = screeningFrom(req.body);
    if (made.error) return res.status(400).json({ error: made.error });
    const problem = await problemOf(conn, existing.experiment_id, made.screening);
    if (problem) return res.status(400).json({ error: problem });
    const done = await conn.query(
      `UPDATE cryoem_screenings SET ${FIELDS.map(k => `${k} = ?`).join(', ')}, version = version + 1 WHERE id = ? AND version = ?`,
      [...FIELDS.map(k => made.screening[k]), existing.id, Number.isInteger(Number(req.body.version)) ? Number(req.body.version) : -1]
    );
    if (!done.affectedRows) return res.status(409).json(stale('screening'));
    await touch(conn, existing.experiment_id);
    return res.json(await listOf(conn, req, existing.experiment_id));
  }));

  router.delete('/experiments/:id/screenings/:sid', manage, handle('delete the screening', async (req, res, conn) => {
    const existing = await screeningOf(conn, req);
    if (!existing) return noScreening(res);
    await conn.query('DELETE FROM cryoem_screenings WHERE id = ?', [existing.id]);
    await touch(conn, existing.experiment_id);
    return res.json(await listOf(conn, req, existing.experiment_id));
  }));

  // ---- the pictures of a screening: the raw file in the body, at most 8 MB ----

  router.post('/experiments/:id/screenings/:sid/images', manage, express.raw({ type: ['image/*', 'application/octet-stream'], limit: MAX_IMAGE_BYTES }),
    handle('store the picture', async (req, res, conn) => {
      const existing = await screeningOf(conn, req);
      if (!existing) return noScreening(res);
      const kind = String(req.query.kind || '');
      if (!KINDS.includes(kind)) return res.status(400).json({ error: `kind must be one of ${KINDS.join(', ')}` });
      if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'The request body must be the image file' });
      const info = imageInfo(req.body);
      if (!info) return res.status(400).json({ error: 'Only PNG, JPEG and GIF images are supported' });
      const [{ n }] = await conn.query('SELECT COUNT(*) AS n FROM cryoem_screening_images WHERE screening_id = ?', [existing.id]);
      if (Number(n) >= MAX_IMAGES) return res.status(400).json({ error: `At most ${MAX_IMAGES} pictures per screening` });
      const filename = line(req.query.name || `pasted-image.${info.ext}`, 255) || `image.${info.ext}`;
      const result = await conn.query(
        `INSERT INTO cryoem_screening_images (screening_id, kind, caption, filename, mime_type, width_px, height_px, size_bytes, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [existing.id, kind, line(req.query.caption, 200), filename, info.mime, info.width, info.height, req.body.length, req.body]
      );
      await touch(conn, existing.experiment_id);
      return res.status(201).json({
        id: Number(result.insertId), kind, caption: line(req.query.caption, 200), filename, mime_type: info.mime,
        width_px: info.width, height_px: info.height, size_bytes: req.body.length
      });
    }));

  router.get('/experiments/:id/screenings/:sid/images/:imageId', view, handle('read the picture', async (req, res, conn) => {
    const existing = await screeningOf(conn, req);
    if (!existing || !ID.test(req.params.imageId)) return noScreening(res);
    const [row] = await conn.query('SELECT mime_type, data FROM cryoem_screening_images WHERE id = ? AND screening_id = ?', [req.params.imageId, existing.id]);
    if (!row) return res.status(404).json({ error: 'Image not found' });
    // somebody's upload on MFF's own origin: the browser must neither guess another type nor run anything in it
    res.set({
      'Content-Type': row.mime_type, 'Cache-Control': 'private, max-age=3600',
      'Content-Security-Policy': 'sandbox', 'X-Content-Type-Options': 'nosniff'
    });
    return res.send(Buffer.from(row.data));
  }));

  router.delete('/experiments/:id/screenings/:sid/images/:imageId', manage, handle('remove the picture', async (req, res, conn) => {
    const existing = await screeningOf(conn, req);
    if (!existing || !ID.test(req.params.imageId)) return noScreening(res);
    const result = await conn.query('DELETE FROM cryoem_screening_images WHERE id = ? AND screening_id = ?', [req.params.imageId, existing.id]);
    if (!result.affectedRows) return res.status(404).json({ error: 'Image not found' });
    return res.json({ success: true });
  }));

  // too large a picture
  router.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'The picture is larger than 8 MB' });
    return next(err);
  });
}

module.exports = { addScreeningRoutes, screeningFrom, KINDS, OUTCOMES };
