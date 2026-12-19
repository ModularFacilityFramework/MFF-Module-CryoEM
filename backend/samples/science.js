// Samples are Science's: the one place for sample information. This module asks
// Science for them as the person (their rights are Science's: project access
// decides) and never keeps a copy except what an experiment needs to show when a
// sample is gone (its name). 'science' is in this module's manifest "requires".
//
// A sample is returned in the shape the rest of this module has always used
// (acronym, owner_id, components with component_type and function_description,
// ...), so that the forms, the nomenclature and the Methods text read it as before.
const SCIENCE = 'science';
const CALL_MS = 30000;

const asList = data => (Array.isArray(data) ? data : (data && (data.samples || data.items || data.rows)) || []);
const text = value => (value === null || value === undefined ? '' : String(value));
const nullable = value => (value === null || value === undefined || value === '' ? null : value);
const numberOrNull = value => {
  const n = Number(value);
  return nullable(value) !== null && Number.isFinite(n) ? n : null;
};
const first = (record, keys) => {
  for (const key of keys) if (record[key] !== undefined && record[key] !== null && record[key] !== '') return record[key];
  return null;
};

function component(c, index) {
  return {
    id: c.id === undefined ? null : c.id,
    component_type: String(c.kind || c.component_type || '').toLowerCase(),
    name: text(c.name),
    function_description: text(first(c, ['function', 'function_description'])) || null,
    kda: numberOrNull(c.kda),
    sequence: text(c.sequence) || null,
    copies: numberOrNull(c.copies) || 1,
    sort_order: index
  };
}

// Science's record -> the shape of this module's old sample
function sampleOf(record) {
  if (!record || typeof record !== 'object') return null;
  const components = (Array.isArray(record.components) ? record.components : []).map(component);
  const ownerId = first(record, ['created_by', 'created_by_id', 'maker_id', 'owner_id']);
  return {
    id: Number(record.id),
    acronym: text(first(record, ['sample_name', 'acronym', 'name'])),
    owner_id: ownerId === null ? null : Number(ownerId),
    owner_label: text(record.created_by_label),
    project_id: first(record, ['project_id']) !== null ? Number(record.project_id) : (record.project && record.project.id ? Number(record.project.id) : null),
    project_label: text((record.project && record.project.label) || first(record, ['project_label', 'project_name'])),
    in_template: false,
    can_change: record.can_change === undefined ? null : !!record.can_change,
    symmetry: text(record.symmetry),
    assembly_size_angstrom: nullable(record.assembly_size_angstrom),
    nomenclature_override: text(record.nomenclature_override),
    buffer_description: text(record.buffer),
    ph: nullable(record.ph),
    concentration_amount: nullable(record.concentration),
    concentration_unit: text(record.concentration_unit),
    quantity_amount: nullable(record.quantity),
    quantity_unit: text(record.quantity_unit),
    leftover_disposition: nullable(record.leftover),
    leftover_notes: text(record.leftover_notes),
    scientific_question: text(record.scientific_question),
    tundra_expectation: text(record.tundra_expectation),
    construct_notes: text(record.construct_notes),
    updated_at: record.updated_at || record.created_at || null,
    components,
    // components has what Science returned: an answer with none is a light one
    light: !Array.isArray(record.components)
  };
}

function createScience(coreApi) {
  // as the person (their id: Science's rights for them apply), whatever call it is made in
  const asUser = user => (method, path, opts) => coreApi.callModuleAsUser(Number(user.id), SCIENCE, method, path, { timeoutMs: CALL_MS, ...opts });

  // -> { ok, samples } or { ok: false, error }; the samples this person may see
  async function list(user, params = {}) {
    const answer = await asUser(user)('GET', '/external/samples', { params });
    if (!answer.ok) return { ok: false, status: answer.status, error: scienceError(answer) };
    return { ok: true, samples: asList(answer.data).map(sampleOf).filter(Boolean) };
  }

  // one sample, with its components: null where it is not there or not visible
  async function one(user, id) {
    const answer = await asUser(user)('GET', `/external/samples/${Number(id)}`);
    if (answer.status === 404 || answer.status === 403) return { ok: true, sample: null };
    if (!answer.ok) return { ok: false, status: answer.status, error: scienceError(answer) };
    return { ok: true, sample: sampleOf(answer.data && answer.data.sample ? answer.data.sample : answer.data) };
  }

  return { list, one };
}

function scienceError(answer) {
  if (answer.status === 0) return 'Science did not answer. Samples are kept in Science, so this needs the Science module to be installed and running.';
  if (answer.status === 404) return 'Science does not have the sample calls yet. Update Science (0.1.52 or later).';
  return answer.error || 'Science refused the call.';
}

module.exports = { createScience, sampleOf, scienceError, SCIENCE };
