// Moves this module's old samples (cryoem_samples and cryoem_sample_components)
// into Science, which is now the one place for sample information. Each sample is
// sent as the person who owned it, with its date, through Science's import call,
// which does nothing a second time for a sample it already has (so a repeat is
// safe). Nothing is deleted here: the old rows stay as the safe copy. What
// pointed at an old sample (an experiment's lines, the grid boxes) then points at
// the Science sample as well.
//
// Runs in the background a minute after the module starts, and again every
// quarter of an hour while something is left (Science may not be updated yet).
const { SCIENCE } = require('./science');

const FIRST_MS = 60 * 1000;
const EVERY_MS = 15 * 60 * 1000;
const CALL_MS = 60 * 1000;
const ROUTE = '/external/sample-imports';

const textOf = value => (value === null || value === undefined ? undefined : String(value));
const isoOf = value => (value ? new Date(value).toISOString() : undefined);

// an old sample and its components -> Science's import body
function importBody(row, components) {
  const body = {
    old_id: String(row.id),
    created_at: isoOf(row.created_at),
    sample_name: row.acronym,
    assembly_size_angstrom: textOf(row.assembly_size_angstrom === null ? null : Number(row.assembly_size_angstrom)),
    symmetry: textOf(row.symmetry),
    nomenclature_override: textOf(row.nomenclature_override),
    buffer: textOf(row.buffer_description),
    ph: textOf(row.ph === null ? null : Number(row.ph)),
    quantity: textOf(row.quantity_amount === null ? null : Number(row.quantity_amount)),
    quantity_unit: textOf(row.quantity_unit),
    concentration: textOf(row.concentration_amount === null ? null : Number(row.concentration_amount)),
    concentration_unit: textOf(row.concentration_unit),
    leftover: row.leftover_disposition || undefined,
    leftover_notes: textOf(row.leftover_notes),
    scientific_question: textOf(row.scientific_question),
    tundra_expectation: textOf(row.tundra_expectation),
    components: components.map(c => ({
      kind: c.component_type,
      name: c.name,
      function: textOf(c.function_description),
      kda: textOf(c.kda === null ? null : Number(c.kda)),
      copies: Number(c.copies) || 1,
      sequence: textOf(c.sequence)
    }))
  };
  // a sample from before projects (none, or the template) is sent with no project
  if (row.project_id && !row.in_template) body.project_id = Number(row.project_id);
  return JSON.parse(JSON.stringify(body));
}

// one pass: -> { moved, left, failed: [message] }
async function moveOnce(coreApi, pool) {
  const rows = await pool.query(
    'SELECT s.* FROM cryoem_samples s LEFT JOIN cryoem_sample_moves m ON m.old_id = s.id WHERE m.old_id IS NULL ORDER BY s.id'
  );
  const result = { moved: 0, left: 0, failed: [] };
  let inARow = 0;
  for (const row of rows) {
    const components = await pool.query('SELECT * FROM cryoem_sample_components WHERE sample_id = ? ORDER BY sort_order, id', [row.id]);
    const answer = await coreApi.callModuleAsUser(Number(row.owner_id), SCIENCE, 'POST', ROUTE, { body: importBody(row, components), timeoutMs: CALL_MS });
    const id = answer && answer.ok && answer.data ? Number(answer.data.id) : 0;
    if (!id) {
      result.left += 1;
      if (result.failed.length < 5) result.failed.push(`${row.acronym}: ${(answer && answer.error) || 'no answer'}`);
      // Science is not there, or not updated: the rest would fail the same way. One sample
      // refused for its own reason (a project that is gone, say) does not stop the others
      inARow += 1;
      if (!answer || answer.status === 0 || inARow >= 3) {
        result.left += rows.length - rows.indexOf(row) - 1;
        break;
      }
      continue;
    }
    inARow = 0;
    await pool.query('INSERT INTO cryoem_sample_moves (old_id, science_id) VALUES (?, ?) ON DUPLICATE KEY UPDATE science_id = VALUES(science_id)', [row.id, id]);
    result.moved += 1;
  }
  // what pointed at an old sample points at the Science sample too
  await pool.query(
    `UPDATE cryoem_experiment_lines l JOIN cryoem_sample_moves m ON m.old_id = l.sample_id
        SET l.science_sample_id = m.science_id WHERE l.science_sample_id IS NULL AND l.sample_id > 0`
  );
  await pool.query(
    `UPDATE cryoem_grid_boxes b JOIN cryoem_sample_moves m ON m.old_id = b.sample_id
        SET b.science_sample_id = m.science_id, b.sample_id = NULL WHERE b.science_sample_id IS NULL AND b.sample_id IS NOT NULL`
  );
  return result;
}

function startMoving(coreApi, pool) {
  let timer = null;
  let running = false;
  async function run() {
    if (running) return;
    running = true;
    let again = true;
    try {
      const result = await moveOnce(coreApi, pool);
      if (result.moved) console.log(`[cryoem] ${result.moved} sample(s) moved to Science`);
      if (result.left) console.warn(`[cryoem] ${result.left} sample(s) not moved to Science yet: ${result.failed.join('; ')}`);
      again = result.left > 0;
    } catch (err) {
      console.warn(`[cryoem] samples not moved to Science: ${err.message}`);
    } finally {
      running = false;
      if (again) {
        timer = setTimeout(run, EVERY_MS);
        if (timer.unref) timer.unref();
      }
    }
  }
  timer = setTimeout(run, FIRST_MS);
  if (timer.unref) timer.unref();
  return () => { if (timer) clearTimeout(timer); };
}

module.exports = { startMoving, moveOnce, importBody };
