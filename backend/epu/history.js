// The past events of the old CREMP, as a person gives them to the EPU tab: a
// small JSON file of the import and copy jobs (display only, nothing is run from
// it). { format: 'cryoem_epu_history', version: 1, events: [{ project, job, kind,
// state, started, ended, source, dest, files, failed, bytes, error }] }.
// started and ended are ISO 8601 times; source is the import's folder (for a copy,
// that of the import it came from); dest is where a copy wrote.
const { cleanPath } = require('../cryosparc/paths');

const FORMAT = 'cryoem_epu_history';
const MOST = 5000;
const KINDS = ['import', 'copy'];
const STATES = ['succeeded', 'failed', 'cancelled'];

const small = (v, max) => (typeof v === 'string' && v.length <= max && !/\p{Cc}/u.test(v) ? v : null);
const count = v => (Number.isFinite(v) && v >= 0 && v <= Number.MAX_SAFE_INTEGER ? Math.floor(v) : null);
const when = v => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : null;
};

// { events } or { problem }
function readHistory(json) {
  if (!json || typeof json !== 'object' || json.format !== FORMAT || json.version !== 1 || !Array.isArray(json.events)) {
    return { problem: `This is not a ${FORMAT} file (version 1).` };
  }
  if (json.events.length > MOST) return { problem: `There are more than ${MOST} events in it.` };
  const events = [];
  const seen = new Set();
  let skipped = 0;
  for (const e of json.events) {
    const project = small(e && e.project, 20);
    const job = small(e && e.job, 20);
    const source = e && e.source ? cleanPath(e.source) : null;
    const dest = e && e.dest ? cleanPath(e.dest) : null;
    const ok = project && job && KINDS.includes(e.kind) && STATES.includes(e.state) && !seen.has(`${project} ${job}`) &&
      (!e.source || source) && (!e.dest || dest) && (e.kind !== 'copy' || dest);
    if (!ok) { skipped += 1; continue; }
    seen.add(`${project} ${job}`);
    events.push({
      oldProject: project, oldJob: job, kind: e.kind, state: e.state, startedAt: when(e.started), endedAt: when(e.ended),
      sourcePath: source, destPath: dest, files: count(e.files), failed: count(e.failed), bytes: count(e.bytes),
      error: small(e.error, 1000) || ''
    });
  }
  return { events, skipped };
}

module.exports = { readHistory, FORMAT };
