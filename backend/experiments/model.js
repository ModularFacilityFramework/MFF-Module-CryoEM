// What is saved of an experiment, of a sample's line in it and of a facility,
// and what an experiment still misses. Pure functions.
const { when } = require('../forms/sessionReport');

const STATUSES = ['planning', 'shipped', 'collected', 'processing', 'closed'];
const DECISIONS = ['', 'taken', 'reserve', 'not_taken'];
const GRID_FIELDS = ['grid_type', 'glow_discharge', 'device', 'blot_time', 'blot_force', 'humidity', 'temperature'];
const EXPERIMENT_FIELDS = ['facility_id', 'visit', 'title', 'start_at', 'end_at', 'microscope', 'led_by', 'status', 'notes'];
const LINE_FIELDS = ['decision', 'reason', ...GRID_FIELDS];
const FACILITY_FIELDS = ['name', 'is_own', 'microscopes', 'acknowledgement', 'uses_proposal', 'uses_report', 'uses_pato', 'retired'];
// added when there is no facility yet; staff rename, retire and add
const FIRST_FACILITIES = [
  { name: 'eBIC', microscopes: 'Krios 1\nKrios 2\nKrios 3\nKrios 4', uses_proposal: 1, uses_report: 1, uses_pato: 1 },
  { name: 'Our facility', is_own: 1 }
];

// control characters other than a new line and a tab are never kept
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u0008\u000B-\u001F\u007F]/g;
const text = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(/\r\n?/g, '\n').replace(UNPRINTABLE, '').trim().slice(0, max);
const line = (value, max) => text(value, max).replace(/\s+/g, ' ');
const flag = value => (value === true || value === 1 ? 1 : 0);

// the request body -> { experiment } or { error }
function experimentFrom(body) {
  const given = body || {};
  const experiment = {
    facility_id: Number(given.facility_id),
    visit: line(given.visit, 60),
    title: line(given.title, 200),
    start_at: String(given.start_at || ''),
    end_at: String(given.end_at || ''),
    microscope: line(given.microscope, 60),
    led_by: line(given.led_by, 500),
    status: String(given.status || 'planning'),
    notes: text(given.notes, 10000)
  };
  if (!Number.isInteger(experiment.facility_id) || experiment.facility_id <= 0) return { error: 'Choose the facility.' };
  if (!experiment.visit && !experiment.title) return { error: 'Give a title or a visit number.' };
  for (const key of ['start_at', 'end_at']) {
    if (experiment[key] && !when(experiment[key])) return { error: 'Give the start and the end as a day and a time.' };
  }
  if (experiment.start_at && experiment.end_at && experiment.end_at < experiment.start_at) return { error: 'The visit ends before it starts.' };
  if (!STATUSES.includes(experiment.status)) return { error: `The status is one of: ${STATUSES.join(', ')}.` };
  return { experiment };
}

function lineFrom(body) {
  const given = body || {};
  const made = { decision: String(given.decision || ''), reason: line(given.reason, 500) };
  if (!DECISIONS.includes(made.decision)) return { error: 'Choose taken forward, reserve or not taken.' };
  for (const key of GRID_FIELDS) made[key] = line(given[key], key === 'grid_type' || key === 'glow_discharge' || key === 'device' ? 100 : 40);
  return { line: made };
}

const microscopesOf = value => String(value || '').split('\n').map(v => v.trim()).filter(Boolean);

function facilityFrom(body) {
  const given = body || {};
  const list = Array.isArray(given.microscopes) ? given.microscopes : String(given.microscopes || '').split('\n');
  const facility = {
    name: line(given.name, 100),
    is_own: flag(given.is_own),
    microscopes: list.map(v => line(v, 60)).filter(Boolean).slice(0, 30).join('\n'),
    acknowledgement: text(given.acknowledgement, 2000),
    uses_proposal: flag(given.uses_proposal),
    uses_report: flag(given.uses_report),
    uses_pato: flag(given.uses_pato),
    retired: flag(given.retired)
  };
  if (!facility.name) return { error: 'Give the facility a name.' };
  return { facility };
}

const samples = n => `${n} sample${n === 1 ? '' : 's'}`;

// what the Summary says is still missing, as sentences
function missingOf(experiment, lines, facility, report) {
  const missing = [];
  if (!experiment.start_at || !experiment.end_at) missing.push('The start and end of the visit.');
  if (!experiment.microscope) missing.push('The microscope.');
  if (!experiment.led_by) missing.push('Who leads the visit.');
  if (!lines.length) missing.push('Samples.');
  const undecided = lines.filter(l => !l.decision).length;
  if (undecided) missing.push(`A decision for ${samples(undecided)}.`);
  const unprepared = lines.filter(l => l.decision === 'taken' && GRID_FIELDS.some(k => !l[k])).length;
  if (unprepared) missing.push(`Grid preparation for ${samples(unprepared)} taken forward.`);
  const formless = facility && facility.uses_proposal ? lines.filter(l => l.decision !== 'not_taken' && !l.proposal).length : 0;
  if (formless) missing.push(`A sample proposal for ${samples(formless)}.`);
  if (facility && facility.uses_report && !report && ['collected', 'processing'].includes(experiment.status)) missing.push('The session report.');
  return missing;
}

module.exports = {
  STATUSES, DECISIONS, GRID_FIELDS, EXPERIMENT_FIELDS, LINE_FIELDS, FACILITY_FIELDS, FIRST_FACILITIES,
  experimentFrom, lineFrom, facilityFrom, microscopesOf, missingOf
};
