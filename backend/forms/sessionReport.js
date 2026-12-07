// The "eBIC session report" form: what is saved of a report, and the report as
// it is printed (the title line, the data table, then each sample's paragraph
// and pictures). The .docx (reportDocx.js) and the page's preview both come from
// layout(), so they cannot differ. The data table's rows are reportRows.json,
// which the page reads too. Pure functions.
const ROWS = require('./reportRows.json');

const STATUSES = ['draft', 'ready', 'submitted'];
const MICROSCOPES = ['Krios I', 'Krios II', 'Krios III', 'Krios IV'];
const IMAGE_KINDS = ['class2d', 'fsc', 'map', 'micrograph', 'other'];
const MAX_SAMPLES = 20;
const SAMPLE_KEY = /^[a-z0-9]{4,24}$/;
// a day and time with no zone: the local time at the microscope, as typed
const WHEN = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// control characters other than a new line and a tab are never kept
// eslint-disable-next-line no-control-regex
const UNPRINTABLE = /[\u0000-\u0008\u000B-\u001F\u007F￾￿]/g;
const clean = (value, max) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(/\r\n?/g, '\n').replace(UNPRINTABLE, '').trim().slice(0, max);
const line = (value, max) => clean(value, max).replace(/\s+/g, ' ');

function when(value) {
  const found = WHEN.exec(String(value || ''));
  if (!found) return null;
  const [year, month, day] = [Number(found[1]), Number(found[2]), Number(found[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return { text: found[0], date, year, month, day, time: `${found[4]}:${found[5]}` };
}

// "09:00 Mon 15 Jun 2026"
const spoken = at => `${at.time} ${WEEKDAYS[at.date.getUTCDay()]} ${at.day} ${MONTHS[at.month - 1]} ${at.year}`;

const idOf = value => (Number.isInteger(Number(value)) && Number(value) > 0 ? Number(value) : null);

function sampleFrom(given, seen) {
  if (!given || typeof given !== 'object') return { error: 'A sample is not readable.' };
  const key = String(given.key || '');
  if (!SAMPLE_KEY.test(key) || seen.has(key)) return { error: 'Each sample needs its own key.' };
  seen.add(key);
  const values = {};
  for (const row of ROWS) values[row.key] = line((given.values || {})[row.key], 200);
  return {
    sample: {
      key,
      name: line(given.name, 200),
      owner_user_id: idOf(given.owner_user_id),
      owner_name: line(given.owner_name, 200),
      group_id: idOf(given.group_id),
      group_name: line(given.group_name, 200),
      paragraph: clean(given.paragraph, 5000),
      values
    }
  };
}

// the request body -> { report } or { error }
function reportFrom(body) {
  const given = body || {};
  const report = {
    title: line(given.title, 200),
    bag_session: line(given.bag_session, 40),
    microscope: line(given.microscope, 40),
    start_at: String(given.start_at || ''),
    end_at: String(given.end_at || ''),
    people: line(given.people, 500),
    magnification_note: line(given.magnification_note, 200),
    notes: clean(given.notes, 10000),
    status: String(given.status || 'draft')
  };
  for (const key of ['start_at', 'end_at']) {
    if (report[key] && !when(report[key])) return { error: 'Give the start and the end as a day and a time.' };
  }
  if (report.start_at && report.end_at && report.end_at < report.start_at) return { error: 'The session ends before it starts.' };
  if (!STATUSES.includes(report.status)) return { error: `The status is one of: ${STATUSES.join(', ')}.` };
  const list = given.samples === undefined ? [] : given.samples;
  if (!Array.isArray(list) || list.length > MAX_SAMPLES) return { error: `A report holds at most ${MAX_SAMPLES} samples.` };
  const seen = new Set();
  report.samples = [];
  for (const one of list) {
    const made = sampleFrom(one, seen);
    if (made.error) return { error: made.error };
    report.samples.push(made.sample);
  }
  return { report };
}

// the stored JSON of the samples, or none
function samplesOf(text) {
  try {
    const list = JSON.parse(text || '[]');
    return Array.isArray(list) ? list.filter(s => s && typeof s.key === 'string') : [];
  } catch (err) {
    return [];
  }
}

// what a report is listed as, where no title was typed
function shownTitle(row) {
  if (row.title) return row.title;
  const names = (row.samples || []).map(s => s.name).filter(Boolean);
  if (names.length) return names.slice(0, 4).join(', ') + (names.length > 4 ? ', …' : '');
  return row.bag_session ? `Session report ${row.bag_session}` : 'Session report';
}

// "BI00000-1: On Krios I: Titan Krios I at Diamond from 09:00 Mon 15 Jun 2026
// until 09:00 Wed 17 Jun 2026. A Person: apoferritin. High magnification."
// What is not filled in is left out
function titleLine(report) {
  const start = when(report.start_at);
  const end = when(report.end_at);
  const microscope = report.microscope || '';
  let where = microscope ? `On ${microscope}: ${/^krios/i.test(microscope) ? `Titan ${microscope} at Diamond` : microscope}` : '';
  const times = [start ? `from ${spoken(start)}` : '', end ? `until ${spoken(end)}` : ''].filter(Boolean).join(' ');
  where = [where, times].filter(Boolean).join(' ');
  const head = [report.bag_session, where].filter(Boolean).join(': ');
  const stop = text => (/[.!?:]$/.test(text) ? text : `${text}.`);
  return [head, report.people, report.magnification_note].filter(Boolean).map(stop).join(' ') || 'Session report';
}

const sampleName = (sample, index) => sample.name || `Dataset ${index + 1}`;

function sampleHeading(sample, index) {
  const owner = sample.owner_name
    ? `${sample.owner_name}${sample.group_name ? ` (${sample.group_name})` : ''}`
    : sample.group_name;
  return [owner, sampleName(sample, index)].filter(Boolean).join(': ');
}

// images: [{ id, sample_key, position, caption, ... }]
// -> { title, notes: [paragraphs], table: { head, rows }, samples: [{ key, heading,
//      paragraphs, images }] }. Pictures are numbered through the whole report
function layout(report, images = []) {
  const paragraphs = text => String(text || '').split('\n').map(t => t.trim()).filter(Boolean);
  let figure = 0;
  const ordered = [...images].sort((a, b) => a.position - b.position || a.id - b.id);
  return {
    title: titleLine(report),
    notes: paragraphs(report.notes),
    table: report.samples.length ? {
      head: ['', ...report.samples.map(sampleName)],
      rows: ROWS.map(row => [row.label, ...report.samples.map(s => (s.values || {})[row.key] || '')])
    } : null,
    samples: report.samples.map((sample, index) => ({
      key: sample.key,
      heading: sampleHeading(sample, index),
      paragraphs: paragraphs(sample.paragraph),
      images: ordered.filter(i => i.sample_key === sample.key).map(image => {
        figure += 1;
        return { ...image, caption: `Figure ${figure}.${image.caption ? ` ${image.caption}` : ''}` };
      })
    }))
  };
}

module.exports = {
  ROWS, STATUSES, MICROSCOPES, IMAGE_KINDS, MAX_SAMPLES, SAMPLE_KEY, reportFrom, samplesOf, shownTitle, titleLine, layout, when
};
