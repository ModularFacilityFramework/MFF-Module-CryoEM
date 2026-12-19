// The forms of an experiment: each sample's eBIC sample proposal and the visit's
// eBIC session report. They stay ordinary forms of the Forms page, in their
// projects; the experiment only points to them. Everyone who sees the experiment
// sees that a form is there and its status; its title and contents need the
// Forms right and access to its project.
const crypto = require('crypto');
const { recordRights, targetProject } = require('../utils/projects');
const { writes, onlyReading } = require('../utils/access');
const { syncItem } = require('../utils/projectItems');
const { computeNomenclature } = require('../utils/nomenclature');
const report = require('../forms/sessionReport');
const REPORT_ROWS = require('../forms/reportRows.json');
const { FIELDS: REPORT_FIELDS } = require('../routes/formRoutes');
const { fieldsFromBody, resolveApplicant, applicantRecord, ALL_KEYS } = require('../routes/proposalRoutes');
const { namesOf, PAGE: FORMS_PAGE } = require('../forms/access');
const { GRID_OPTIONS } = require('../utils/proposalDocx');
const { reportValues } = require('./collection');
const { boxesOfLines } = require('./gridboxes');
const sampleSource = require('../utils/sampleSource');

const MAX_PICTURES_PER_SECTION = 12;
const SYMMETRY = /^(C([1-9]|[1-9]\d)|D([2-9]|[1-9]\d)|T|O|I)$/;

// a form from before projects is its owner's own, as on the Forms page
const formRights = (coreApi, user) => onlyReading(coreApi, user, 'forms', recordRights(coreApi, user, row => {
  const own = Number(row.owner_id) === Number(user.id);
  return { canRead: own, canWrite: own, reason: null };
}));

const mayUseForms = async (coreApi, user) => !!(await coreApi.hasPage(user, FORMS_PAGE));

// what the experiment shows of a form: `title` and where it is only to those who
// may open it
async function shown(rights, mayOpen, row, title) {
  if (!row) return null;
  const r = mayOpen ? await rights(row) : { canRead: false };
  const made = { id: row.id, status: row.status || 'draft', can_open: !!r.canRead };
  if (!r.canRead) return made;
  return {
    ...made, title, project_id: row.project_id, in_template: !!row.in_template, project_label: r.label || '', can_write: !!r.canWrite
  };
}

// puts each line's `proposal` on it, and -> { may_open, may_make, report }
async function formsOf(coreApi, conn, user, experiment, lines) {
  const mayOpen = await mayUseForms(coreApi, user);
  const rights = formRights(coreApi, user);
  for (const line of lines) {
    const [row] = line.proposal_id
      ? await conn.query(
        'SELECT id, title, status, project_id, in_template, owner_id FROM cryoem_proposals WHERE id = ?', [line.proposal_id]
      )
      : [];
    line.proposal = await shown(rights, mayOpen, row, row && row.title);
  }
  const [row] = experiment.report_id
    ? await conn.query('SELECT * FROM cryoem_session_reports WHERE id = ?', [experiment.report_id])
    : [];
  const title = row && report.shownTitle({ ...row, samples: report.samplesOf(row.samples) });
  const mayMake = mayOpen && await writes(coreApi, user, FORMS_PAGE);
  return { may_open: mayOpen, may_make: mayMake, report: await shown(rights, mayOpen, row, title) };
}

// the grid menus of the proposal, from the grid boxes the sample used: what the
// boxes agree on is filled in, what they differ in is left for the person
function gridChoices(boxes) {
  const same = values => { const one = [...new Set(values)]; return one.length === 1 ? one[0] : ''; };
  const list = boxes || [];
  const foil = same(list.map(b => ({ quantifoil: 'Quantifoil', ultrafoil: 'UltrAuFoil' }[b.grid_make] || '')));
  const metal = same(list.map(b => b.grid_metal));
  const mesh = same(list.map(b => b.mesh));
  const holes = same(list.map(b => (b.hole_size && b.spacing ? `R${b.hole_size}/${b.spacing}` : '')));
  return {
    ...(GRID_OPTIONS.grid_foil.includes(foil) ? { grid_foil: foil } : {}),
    ...(GRID_OPTIONS.grid_metal.includes(metal) ? { grid_metal: metal } : {}),
    ...(GRID_OPTIONS.grid_mesh.includes(mesh) ? { grid_mesh: mesh } : {}),
    ...(GRID_OPTIONS.grid_holes.includes(holes) ? { grid_holes: holes } : {})
  };
}

// a new sample proposal, with what the sample record already holds
function proposalFromSample(experiment, sample, components, applicant, boxes = []) {
  const masses = components.map(c => (c.kda === null ? NaN : Number(c.kda) * (c.copies || 1)));
  const mass = masses.length && masses.every(Number.isFinite) ? Number(masses.reduce((a, b) => a + b, 0).toFixed(2)) : '';
  const { compositionSummary, term, stoichiometryCode } = computeNomenclature(components);
  const nature = [
    components.length ? `${sample.acronym}: ${compositionSummary}${term ? `, ${sample.nomenclature_override || term} (${stoichiometryCode})` : ''}` : sample.acronym,
    sample.buffer_description ? `Buffer: ${sample.buffer_description}${sample.ph ? `, pH ${sample.ph}` : ''}` : '',
    sample.concentration_amount ? `Concentration: ${sample.concentration_amount} ${sample.concentration_unit}`.trim() : ''
  ].filter(Boolean).join('\n');
  const symmetry = String(sample.symmetry || '').trim().toUpperCase();
  return {
    title: [sample.acronym, experiment.visit || experiment.title].filter(Boolean).join(' - '),
    nature_of_sample: nature,
    protein_acronym: sample.acronym,
    protein_function: components.map(c => c.function_description).filter(Boolean).join('; '),
    particle_size_angstrom: Number.isFinite(Number(sample.assembly_size_angstrom)) && sample.assembly_size_angstrom !== null && sample.assembly_size_angstrom !== '' ? Number(sample.assembly_size_angstrom) : '',
    particle_mass_kda: mass,
    symmetry: SYMMETRY.test(symmetry) ? symmetry : '',
    bag_session: experiment.visit,
    ...gridChoices(boxes),
    ...(applicant ? {
      applicant_user_id: sample.owner_id || null,
      applicant_job_position_id: applicant.job_position_id,
      applicant_job_position: applicant.job_position,
      applicant_group_id: applicant.group_id,
      applicant_group: applicant.group
    } : {})
  };
}

// a new session report, with what the experiment already holds: one column per
// dataset, with the values known of it; while there is none, one per sample taken
// forward (all that are not ruled out, while none is). `datasets`: as the Data
// part shows them to this person
function reportFromExperiment(experiment, lines, datasets = []) {
  const taken = lines.filter(l => l.decision === 'taken');
  const wanted = datasets.length
    ? datasets.map(d => ({ line: lines.find(l => l.id === d.line_id) || null, label: d.label, values: reportValues(d.values || {}) }))
    : (taken.length ? taken : lines.filter(l => l.decision !== 'not_taken')).map(line => ({ line, values: {} }));
  const presets = Object.fromEntries(REPORT_ROWS.map(r => [r.key, r.preset || '']));
  const column = ({ line, label, values }) => ({
    key: crypto.randomBytes(5).toString('hex'),
    name: (line && line.name) || label || '',
    owner_user_id: line ? line.owner_id : null,
    owner_name: line ? line.owner_name : '',
    values: { ...presets, microscope: experiment.microscope, ...values }
  });
  return {
    title: experiment.title,
    bag_session: experiment.visit,
    microscope: experiment.microscope,
    start_at: experiment.start_at,
    end_at: experiment.end_at,
    people: experiment.led_by,
    samples: wanted.length ? wanted.slice(0, report.MAX_SAMPLES).map(column) : [column({ line: null, values: {} })]
  };
}

function addFormRoutes(router, { coreApi, manage, need, handle, oneRow, linesOf, sendExperiment, data }) {
  const withForms = [...manage, need([FORMS_PAGE])];

  // the atlas and the screening pictures of the sample's screenings (in any experiment) go into the
  // proposal's pictures (atlas; square and hole images as screening micrographs),
  // as many as the proposal takes
  async function copyScreeningPictures(conn, line, proposalId) {
    const rows = await conn.query(
      `SELECT i.kind, i.filename, i.mime_type, i.width_px, i.height_px, i.size_bytes, i.data
         FROM cryoem_screening_images i JOIN cryoem_screenings s ON s.id = i.screening_id
         JOIN cryoem_experiment_lines l ON l.id = s.line_id
        WHERE l.science_sample_id = ? AND i.kind IN ('atlas', 'square', 'hole') ORDER BY i.id`, [line.science_sample_id]
    );
    const taken = { atlas: 0, micrograph: 0 };
    for (const row of rows) {
      const section = row.kind === 'atlas' ? 'atlas' : 'micrograph';
      if (taken[section] >= MAX_PICTURES_PER_SECTION) continue;
      taken[section] += 1;
      await conn.query(
        `INSERT INTO cryoem_proposal_images (proposal_id, section, filename, mime_type, width_px, height_px, size_bytes, data)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [proposalId, section, row.filename, row.mime_type, row.width_px, row.height_px, row.size_bytes, row.data]
      );
    }
  }
  const gone = res => res.status(404).json({ error: 'That experiment is not there any more.' });

  async function lineOf(conn, req) {
    const row = await oneRow(conn, 'cryoem_experiment_lines', req.params.lineId);
    return row && String(row.experiment_id) === String(req.params.id) ? row : null;
  }

  // a form the person may open, or null
  async function readable(conn, req, table, id) {
    if (!await mayUseForms(coreApi, req.user)) return null;
    const row = await oneRow(conn, table, id);
    return row && (await formRights(coreApi, req.user)(row)).canRead ? row : null;
  }

  // the forms that can be attached: those the person may open
  router.get('/experiments/:id/form-choices', withForms, handle('list the forms', async (req, res, conn) => {
    if (!await oneRow(conn, 'cryoem_experiments', req.params.id)) return gone(res);
    const rights = formRights(coreApi, req.user);
    const names = await namesOf(coreApi);
    const visible = async (rows, make) => {
      const made = [];
      for (const row of rows) {
        const r = await rights(row);
        if (r.canRead) made.push({ id: row.id, status: row.status || 'draft', project_label: r.label || '', owner_name: names(row.owner_id), ...make(row) });
      }
      return made;
    };
    return res.json({
      proposals: await visible(
        await conn.query(`SELECT id, title, status, bag_session, protein_acronym, project_id, in_template, owner_id
                            FROM cryoem_proposals ORDER BY updated_at DESC, id DESC`),
        row => ({ title: row.title, bag_session: row.bag_session || '', protein_acronym: row.protein_acronym || '' })
      ),
      reports: await visible(
        await conn.query('SELECT * FROM cryoem_session_reports ORDER BY updated_at DESC, id DESC'),
        row => ({ title: report.shownTitle({ ...row, samples: report.samplesOf(row.samples) }), bag_session: row.bag_session })
      )
    });
  }));

  // attach (proposal_id) or detach (null) a sample's proposal: the form itself is untouched
  router.put('/experiments/:id/lines/:lineId/proposal', manage, handle('attach the proposal', async (req, res, conn) => {
    const line = await lineOf(conn, req);
    if (!line) return res.status(404).json({ error: 'That sample is not in this experiment any more.' });
    const id = (req.body || {}).proposal_id;
    if (id !== null && !await readable(conn, req, 'cryoem_proposals', id)) return res.status(404).json({ error: 'Proposal not found' });
    await conn.query('UPDATE cryoem_experiment_lines SET proposal_id = ? WHERE id = ?', [id === null ? null : Number(id), line.id]);
    return sendExperiment(req, res, conn, line.experiment_id);
  }));

  // a new proposal for the sample, in the sample's project unless another is given
  router.post('/experiments/:id/lines/:lineId/proposal', withForms, handle('make the proposal', async (req, res, conn) => {
    const line = await lineOf(conn, req);
    if (!line) return res.status(404).json({ error: 'That sample is not in this experiment any more.' });
    const experiment = await oneRow(conn, 'cryoem_experiments', line.experiment_id);
    // the sample is Science's: read as this person, with its components
    const found = line.science_sample_id ? await sampleSource.one(coreApi, req.user, line.science_sample_id) : { ok: true, sample: null };
    if (!found.ok) return res.status(502).json({ error: found.error });
    const sample = found.sample;
    if (!sample) {
      return res.status(403).json({ error: line.science_sample_id
        ? 'You cannot see this sample, so a form cannot be made from it.'
        : 'This sample has not been moved to Science yet, so a form cannot be made from it. Try again in a few minutes.' });
    }
    const components = sample.components;
    const wanted = (req.body || {}).project_id || (sample.in_template ? null : sample.project_id);
    const target = await targetProject(coreApi, req, wanted, null);
    if (target.error) return res.status(target.status).json({ error: target.error });
    const applicant = await applicantRecord(coreApi, sample.owner_id || req.user.id);
    const boxes = (await boxesOfLines(conn, experiment.id)).get(Number(line.id)) || [];
    const { fields, error } = fieldsFromBody(proposalFromSample(experiment, sample, components, applicant, boxes));
    if (error) return res.status(400).json({ error });
    const problem = await resolveApplicant(coreApi, fields);
    if (problem) return res.status(400).json({ error: problem });
    const result = await conn.query(
      `INSERT INTO cryoem_proposals (title, ${ALL_KEYS.join(', ')}, project_id, owner_id)
       VALUES (?, ${ALL_KEYS.map(() => '?').join(', ')}, ?, ?)`,
      [fields.title, ...ALL_KEYS.map(k => fields[k]), target.projectId, req.user.id]
    );
    await conn.query('UPDATE cryoem_experiment_lines SET proposal_id = ? WHERE id = ?', [Number(result.insertId), line.id]);
    await copyScreeningPictures(conn, line, Number(result.insertId));
    const saved = await oneRow(conn, 'cryoem_proposals', Number(result.insertId));
    const warning = await syncItem(coreApi, conn, req.headers.authorization, 'proposal', saved);
    return sendExperiment(req, res, conn, experiment.id, 201, { project_item_warning: warning });
  }));

  router.put('/experiments/:id/report', manage, handle('attach the report', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return gone(res);
    const id = (req.body || {}).report_id;
    if (id !== null && !await readable(conn, req, 'cryoem_session_reports', id)) return res.status(404).json({ error: 'Report not found' });
    await conn.query('UPDATE cryoem_experiments SET report_id = ? WHERE id = ?', [id === null ? null : Number(id), experiment.id]);
    return sendExperiment(req, res, conn, experiment.id);
  }));

  // a new session report in the chosen project, filled from the experiment
  router.post('/experiments/:id/report', withForms, handle('make the report', async (req, res, conn) => {
    const experiment = await oneRow(conn, 'cryoem_experiments', req.params.id);
    if (!experiment) return gone(res);
    if (experiment.report_id && await oneRow(conn, 'cryoem_session_reports', experiment.report_id)) {
      return res.status(409).json({ error: 'This experiment has a session report already.' });
    }
    const target = await targetProject(coreApi, req, (req.body || {}).project_id, null);
    if (target.error) return res.status(target.status).json({ error: target.error });
    const lines = await linesOf(conn, experiment.id, req.user);
    const datasets = await data.datasetsOf(conn, experiment.id, lines, req.user, true);
    const made = report.reportFrom(reportFromExperiment(experiment, lines, datasets));
    if (made.error) return res.status(400).json({ error: made.error });
    const result = await conn.query(
      `INSERT INTO cryoem_session_reports (${REPORT_FIELDS.join(', ')}, samples, project_id, owner_id)
       VALUES (${REPORT_FIELDS.map(() => '?').join(', ')}, ?, ?, ?)`,
      [...REPORT_FIELDS.map(k => made.report[k]), JSON.stringify(made.report.samples), target.projectId, req.user.id]
    );
    await conn.query('UPDATE cryoem_experiments SET report_id = ? WHERE id = ?', [Number(result.insertId), experiment.id]);
    const saved = await oneRow(conn, 'cryoem_session_reports', Number(result.insertId));
    const warning = await syncItem(coreApi, conn, req.headers.authorization, 'session_report', saved);
    return sendExperiment(req, res, conn, experiment.id, 201, { project_item_warning: warning });
  }));
}

module.exports = { addFormRoutes, formsOf, gridChoices };
