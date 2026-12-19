// The grids of an experiment: each position of each grid box the experiment's
// samples used, with where it sat in the microscope's cassette (a Krios holds
// 12), whether data was collected on it or only an atlas, the dataset (with its
// raw folder) that holds that data, and its atlas picture(s).
//
// The atlas is kept as a picture of the grid's screening record (the same store
// as the Screening part: cryoem_screening_images, kind atlas). It can be
// imported from the downloaded data: an atlas folder
//   atlas/<visit>_atlas(es)/Sample<cassette position>/
// of a Raw data dataset the experiment links; the folder is found by the
// grid's cassette position, and the pictures in it are copied (the files are
// only read).
const fs = require('fs');
const path = require('path');
const { imageInfo } = require('../utils/imageInfo');
const { boxesOfLines } = require('./gridboxes');

const RAW_PAGES = ['rawdata', 'rawdata_manage'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_ATLAS_IMAGES = 3;
const IMAGE_NAME = /\.(jpe?g|png)$/i;
const ID = /^\d{1,15}$/;
const isKrios = experiment => !experiment.microscope || /krios/i.test(experiment.microscope);

const atlasFolder = n => new RegExp(`(^|/)atlas/[^/]*_atlas(es)?/Sample0*${n}(/|$)`, 'i');

// the three or fewer pictures to take of the files found under one atlas folder:
// those named Atlas first (the whole-grid picture), else any picture
function chosenFiles(files) {
  const pictures = files.filter(f => IMAGE_NAME.test(f.name));
  const named = pictures.filter(f => /^atlas/i.test(f.name));
  return (named.length ? named : pictures).sort((a, b) => a.rel.localeCompare(b.rel, 'en', { numeric: true })).slice(0, MAX_ATLAS_IMAGES);
}

// reads one file of a dataset: inside the dataset's folder, never through a link
function readFile(root, rel, name) {
  if (!name || name.includes('/') || name.includes('\0') || name === '..') throw new Error('The file name is not usable.');
  const folder = path.resolve(root, rel);
  if (folder !== path.resolve(root) && !folder.startsWith(`${path.resolve(root)}/`)) throw new Error('The folder is outside the dataset.');
  const file = path.join(folder, name);
  const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) throw new Error('It is not a file.');
    if (stat.size > MAX_IMAGE_BYTES) throw new Error('The picture is larger than 8 MB.');
    const buffer = Buffer.alloc(stat.size);
    let done = 0;
    while (done < stat.size) {
      const n = fs.readSync(handle, buffer, done, stat.size - done, done);
      if (!n) break;
      done += n;
    }
    return buffer.subarray(0, done);
  } finally {
    fs.closeSync(handle);
  }
}

function addGridRoutes(router, { coreApi, data, manage, view, handle, oneRow, touch, stale, linesOf }) {
  const noExperiment = res => res.status(404).json({ error: 'That experiment is not there any more.' });
  const holdsRaw = async user => {
    for (const page of RAW_PAGES) if (await coreApi.hasPage(user, page)) return true;
    return false;
  };

  // the grids of the experiment: one per box position, in box and position order
  async function gridsOf(conn, req, experiment) {
    const lines = await linesOf(conn, experiment.id, req.user);
    const byLine = await boxesOfLines(conn, experiment.id);
    const stored = await conn.query('SELECT * FROM cryoem_experiment_grids WHERE experiment_id = ?', [experiment.id]);
    const screenings = await conn.query('SELECT id, box_id, grid_position FROM cryoem_screenings WHERE experiment_id = ? AND box_id IS NOT NULL AND grid_position IS NOT NULL ORDER BY id', [experiment.id]);
    const images = screenings.length
      ? await conn.query(
        `SELECT id, screening_id, kind, caption, filename, width_px, height_px FROM cryoem_screening_images
          WHERE kind = 'atlas' AND screening_id IN (${screenings.map(() => '?').join(', ')}) ORDER BY id`, screenings.map(s => s.id)
      )
      : [];
    const datasets = await conn.query('SELECT id, label, line_id FROM cryoem_experiment_datasets WHERE experiment_id = ? ORDER BY id', [experiment.id]);
    const seen = new Set();
    const grids = [];
    for (const line of lines) {
      for (const box of byLine.get(Number(line.id)) || []) {
        if (seen.has(box.id)) continue;
        seen.add(box.id);
        for (const grid of [...box.grids].sort((a, b) => a.position - b.position)) {
          const mine = stored.find(s => Number(s.box_id) === Number(box.id) && Number(s.grid_position) === Number(grid.position)) || null;
          const sids = screenings.filter(s => Number(s.box_id) === Number(box.id) && Number(s.grid_position) === Number(grid.position)).map(s => s.id);
          const atlas = images.filter(i => sids.includes(i.screening_id));
          const dataset = mine && mine.data_id ? datasets.find(d => Number(d.id) === Number(mine.data_id)) : null;
          grids.push({
            box_id: box.id, box_number: box.number, position: grid.position, clipped: grid.clipped,
            line_id: line.id, sample: line.name || box.sample_name || '',
            cassette_position: mine ? mine.cassette_position : null,
            collected: mine && mine.collected !== null ? !!mine.collected : null,
            data_id: dataset ? dataset.id : null, data_label: dataset ? dataset.label : '',
            version: mine ? mine.version : 0,
            atlas: atlas.map(i => ({ id: i.id, screening_id: i.screening_id, caption: i.caption, filename: i.filename, width_px: i.width_px, height_px: i.height_px }))
          });
        }
      }
    }
    return grids;
  }

  async function send(req, res, conn, experiment, status = 200) {
    const [facility] = await conn.query('SELECT uses_pato FROM cryoem_facilities WHERE id = ?', [experiment.facility_id]);
    const datasets = await conn.query('SELECT id, label, line_id, dataset_id FROM cryoem_experiment_datasets WHERE experiment_id = ? ORDER BY id', [experiment.id]);
    return res.status(status).json({
      grids: await gridsOf(conn, req, experiment),
      datasets: datasets.map(d => ({ id: d.id, label: d.label, line_id: d.line_id, raw_id: d.dataset_id })),
      cassette: isKrios(experiment), uses_pato: !!(facility && facility.uses_pato),
      may_import: await holdsRaw(req.user)
    });
  }

  router.get('/experiments/:id/grids', view, handle('list the grids', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    return send(req, res, conn, experiment);
  }));

  // the Raw data datasets that can be linked from a grid, as on the Data part
  router.get('/experiments/:id/grids/data-choices', manage, handle('list the datasets', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const choices = await data.choices(conn, experiment, req.user);
    return res.json({ datasets: choices.datasets });
  }));

  // the grid must be one of the experiment's boxes
  async function gridProblem(conn, experimentId, boxId, position) {
    if (!ID.test(String(boxId)) || ![1, 2, 3, 4].includes(Number(position))) return 'Choose a grid from the list.';
    const [found] = await conn.query(
      `SELECT lb.box_id FROM cryoem_experiment_line_boxes lb JOIN cryoem_experiment_lines l ON l.id = lb.line_id
        WHERE l.experiment_id = ? AND lb.box_id = ? LIMIT 1`, [experimentId, boxId]
    );
    return found ? '' : 'That grid box is not used by this experiment.';
  }

  // { box_id, position, cassette_position, collected, data_id | raw_dataset_id, version }
  router.put('/experiments/:id/grids', manage, handle('save the grid', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    const body = req.body || {};
    const problem = await gridProblem(conn, experiment.id, body.box_id, body.position);
    if (problem) return res.status(400).json({ error: problem });
    const boxId = Number(body.box_id);
    const position = Number(body.position);
    let cassette = null;
    if (body.cassette_position !== null && body.cassette_position !== undefined && body.cassette_position !== '') {
      cassette = Number(body.cassette_position);
      if (!Number.isInteger(cassette) || cassette < 1 || cassette > 12) return res.status(400).json({ error: 'A cassette position is a number from 1 to 12.' });
      const [other] = await conn.query(
        `SELECT g.box_id FROM cryoem_experiment_grids g WHERE g.experiment_id = ? AND g.cassette_position = ? AND NOT (g.box_id = ? AND g.grid_position = ?)
            AND g.box_id IN (SELECT lb.box_id FROM cryoem_experiment_line_boxes lb JOIN cryoem_experiment_lines l ON l.id = lb.line_id WHERE l.experiment_id = ?) LIMIT 1`,
        [experiment.id, cassette, boxId, position, experiment.id]
      );
      if (other) return res.status(400).json({ error: `Cassette position ${cassette} is already used by another grid of this experiment.` });
    }
    const collected = body.collected === true || body.collected === 1 ? 1 : body.collected === false || body.collected === 0 ? 0 : null;
    let dataId = null;
    if (body.data_id) {
      const found = await oneRow(conn, 'cryoem_experiment_datasets', body.data_id);
      if (!found || Number(found.experiment_id) !== Number(experiment.id)) return res.status(400).json({ error: 'That dataset is not in this experiment.' });
      dataId = found.id;
    } else if (body.raw_dataset_id) {
      // a Raw data folder not yet on the experiment: put it on the Data part, as the sample's
      if (!await holdsRaw(req.user)) return res.status(403).json({ error: 'Linking a Raw data dataset needs the Raw data right.' });
      const raw = await oneRow(conn, 'cryoem_rd_datasets', body.raw_dataset_id);
      if (!raw) return res.status(404).json({ error: 'That dataset is not listed any more.' });
      const [there] = await conn.query('SELECT id FROM cryoem_experiment_datasets WHERE experiment_id = ? AND dataset_id = ? LIMIT 1', [experiment.id, raw.id]);
      if (there) dataId = there.id;
      else {
        const lineLink = await conn.query(
          `SELECT l.id FROM cryoem_experiment_lines l JOIN cryoem_experiment_line_boxes lb ON lb.line_id = l.id
            WHERE l.experiment_id = ? AND lb.box_id = ? ORDER BY l.id LIMIT 1`, [experiment.id, boxId]
        );
        const made = await conn.query(
          'INSERT INTO cryoem_experiment_datasets (experiment_id, line_id, kind, label, dataset_id) VALUES (?, ?, ?, ?, ?)',
          [experiment.id, lineLink[0] ? lineLink[0].id : null, 'spa', String(raw.name || '').slice(0, 200), raw.id]
        );
        dataId = Number(made.insertId);
      }
    }
    const [existing] = await conn.query('SELECT * FROM cryoem_experiment_grids WHERE experiment_id = ? AND box_id = ? AND grid_position = ?', [experiment.id, boxId, position]);
    if (!existing) {
      await conn.query(
        'INSERT INTO cryoem_experiment_grids (experiment_id, box_id, grid_position, cassette_position, collected, data_id) VALUES (?, ?, ?, ?, ?, ?)',
        [experiment.id, boxId, position, cassette, collected, dataId]
      ).catch(async err => { if (err.code !== 'ER_DUP_ENTRY') throw err; });
    } else {
      const done = await conn.query(
        'UPDATE cryoem_experiment_grids SET cassette_position = ?, collected = ?, data_id = ?, version = version + 1 WHERE id = ? AND version = ?',
        [cassette, collected, dataId, existing.id, Number.isInteger(Number(body.version)) ? Number(body.version) : -1]
      );
      if (!done.affectedRows) return res.status(409).json(stale('grid'));
    }
    await touch(conn, experiment.id);
    return send(req, res, conn, experiment);
  }));

  // finds or makes the screening record that holds a grid's pictures
  async function screeningOfGrid(conn, experiment, grid, user) {
    const [found] = await conn.query('SELECT id FROM cryoem_screenings WHERE experiment_id = ? AND box_id = ? AND grid_position = ? ORDER BY id LIMIT 1', [experiment.id, grid.box_id, grid.position]);
    if (found) return Number(found.id);
    const made = await conn.query(
      `INSERT INTO cryoem_screenings (experiment_id, line_id, box_id, box_label, grid_position, source, owner_id)
       VALUES (?, ?, ?, ?, ?, 'import', ?)`,
      [experiment.id, grid.line_id, grid.box_id, String(grid.box_number || '').slice(0, 40), grid.position, user.id]
    );
    return Number(made.insertId);
  }

  // the atlas pictures of the downloaded data, for the grids of the request (all
  // that have a cassette position, or one: { box_id, position })
  router.post('/experiments/:id/grids/atlas-import', manage, handle('import the atlases', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return noExperiment(res);
    if (!await holdsRaw(req.user)) return res.status(403).json({ error: 'Importing atlases needs the Raw data right.' });
    const body = req.body || {};
    const all = await gridsOf(conn, req, experiment);
    const wanted = all.filter(g => g.cassette_position && (!body.box_id || (Number(g.box_id) === Number(body.box_id) && Number(g.position) === Number(body.position))));
    if (!wanted.length) return res.status(400).json({ error: 'No grid has a cassette position yet: the atlas folder is found by it.' });
    const datasets = await conn.query(
      `SELECT DISTINCT r.id, r.path FROM cryoem_experiment_datasets d JOIN cryoem_rd_datasets r ON r.id = d.dataset_id
        WHERE d.experiment_id = ? AND r.gone_since IS NULL`, [experiment.id]
    );
    if (!datasets.length) return res.status(400).json({ error: 'The experiment has no linked Raw data dataset. Link the downloaded data on the Data part first.' });
    const dirs = await conn.query(
      `SELECT id, dataset_id, rel FROM cryoem_rd_dirs WHERE dataset_id IN (${datasets.map(() => '?').join(', ')})
          AND gone_since IS NULL AND LOWER(rel) LIKE '%atlas%'`, datasets.map(d => d.id)
    );
    const report = [];
    for (const grid of wanted) {
      const label = `Box ${grid.box_number}, position ${grid.position}`;
      const pattern = atlasFolder(grid.cassette_position);
      const folders = dirs.filter(d => pattern.test(d.rel));
      if (!folders.length) { report.push({ ...grid, label, found: 0, problem: `No atlas folder for cassette position ${grid.cassette_position}.` }); continue; }
      const dirIds = dirs.filter(d => folders.some(f => d.dataset_id === f.dataset_id && (d.rel === f.rel || d.rel.startsWith(`${f.rel}/`)))).map(d => d);
      const files = [];
      for (const dir of dirIds) {
        const rows = await conn.query('SELECT name FROM cryoem_rd_files WHERE dir_id = ? AND gone_since IS NULL', [dir.id]);
        for (const r of rows) files.push({ dataset_id: dir.dataset_id, rel: dir.rel, name: Buffer.from(r.name).toString('utf8') });
      }
      const picked = chosenFiles(files);
      if (!picked.length) { report.push({ ...grid, label, found: 0, problem: 'The atlas folder holds no picture (jpg or png).' }); continue; }
      const sid = await screeningOfGrid(conn, experiment, grid, req.user);
      let added = 0;
      let problem = '';
      for (const file of picked) {
        const caption = `${file.rel}/${file.name}`.slice(0, 200);
        const [again] = await conn.query('SELECT id FROM cryoem_screening_images WHERE screening_id = ? AND kind = ? AND caption = ?', [sid, 'atlas', caption]);
        if (again) continue;
        try {
          const root = datasets.find(d => d.id === file.dataset_id).path;
          const buffer = readFile(root, file.rel, file.name);
          const info = imageInfo(buffer);
          if (!info) { problem = `${file.name} is not a PNG or JPEG picture.`; continue; }
          await conn.query(
            `INSERT INTO cryoem_screening_images (screening_id, kind, caption, filename, mime_type, width_px, height_px, size_bytes, data)
             VALUES (?, 'atlas', ?, ?, ?, ?, ?, ?, ?)`,
            [sid, caption, file.name.slice(0, 255), info.mime, info.width, info.height, buffer.length, buffer]
          );
          added += 1;
        } catch (err) {
          problem = `${file.name}: ${err.code === 'ENOENT' ? 'the file is not there (or this server cannot see that disc)' : err.message}`;
        }
      }
      report.push({ box_id: grid.box_id, position: grid.position, label, found: picked.length, added, problem });
    }
    await touch(conn, experiment.id);
    const sent = [];
    const fake = { json: v => sent.push(v), status: () => ({ json: v => sent.push(v) }) };
    await send(req, fake, conn, experiment);
    return res.json({ ...sent[0], report });
  }));
}

module.exports = { addGridRoutes, atlasFolder, chosenFiles, isKrios };
