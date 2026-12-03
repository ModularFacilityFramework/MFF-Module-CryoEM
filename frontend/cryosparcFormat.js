// Words, numbers and styles shared by the cryoSPARC page's parts.
import { formatDateTime } from './dates';

export const STATES = {
  attached: { label: 'Attached', tone: 'good' },
  attached_problem: { label: 'Attached, problem', tone: 'bad' },
  deleting: { label: 'Deleting', tone: 'busy' },
  detaching: { label: 'Detaching', tone: 'busy' },
  attaching: { label: 'Attaching', tone: 'busy' },
  clearing: { label: 'Clearing', tone: 'busy' },
  moving: { label: 'Moving', tone: 'busy' },
  archiving: { label: 'Archiving', tone: 'busy' },
  detached: { label: 'Detached', tone: 'plain' },
  detached_missing: { label: 'Detached, folder not found', tone: 'warn' },
  archived: { label: 'Archived', tone: 'plain' },
  import_failed: { label: 'Import failed', tone: 'bad' },
  deleted: { label: 'Deleted', tone: 'gone' },
  no_record: { label: 'No record', tone: 'warn' },
  records_unknown: { label: 'Unknown, cryoSPARC not read', tone: 'warn' },
  unavailable: { label: 'Unknown, not available', tone: 'warn' }
};

export const stateLabel = state => (STATES[state] ? STATES[state].label : state);

const TONES = {
  good: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-ok) 18%, var(--surface))', borderColor: 'var(--status-ok)' },
  bad: { color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', borderColor: 'var(--danger)' },
  busy: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', borderColor: 'var(--info)' },
  warn: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', borderColor: 'color-mix(in srgb, var(--status-warn) 35%, var(--surface))' },
  plain: { color: 'var(--ink)', backgroundColor: 'var(--line)', borderColor: 'var(--line)' },
  gone: { color: 'var(--ink-muted)', backgroundColor: 'var(--surface-alt)', borderColor: 'var(--line)' }
};

export const stateStyle = state => ({
  display: 'inline-block', padding: '1px 8px', borderRadius: '10px', fontSize: '11px', border: '1px solid',
  ...TONES[(STATES[state] || {}).tone || 'plain']
});

const UNITS = ['B', 'kB', 'MB', 'GB', 'TB', 'PB'];

// decimal units, as cryoSPARC and df -H show them
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined) return '';
  let value = bytes;
  let unit = 0;
  while (value >= 999.5 && unit < UNITS.length - 1) { value /= 1000; unit += 1; }
  const digits = unit === 0 || value >= 100 ? 0 : 1;
  return `${value.toFixed(digits)} ${UNITS[unit]}`;
}

export const formatNumber = n => (n === null || n === undefined ? '' : n.toLocaleString('en-GB'));

// dd/MM/yyyy HH:mm, as every date and time here
export const formatWhen = at => (at ? formatDateTime(at) : '');

export function age(at, now) {
  const minutes = Math.max(0, Math.round((now - at) / 60000));
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return `${Math.round(minutes / (24 * 60))} days ago`;
}

export const NO_GROUP = 'none';

// "Not assigned" first, then the groups by name. A folder whose group is not
// known any more shows as not assigned.
export function byGroup(rows, groups) {
  const known = new Map(groups.map(g => [g.id, g]));
  const sections = new Map([[NO_GROUP, { key: NO_GROUP, name: 'Not assigned', rows: [] }]]);
  const ordered = [...groups].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  for (const group of ordered) {
    sections.set(String(group.id), {
      key: String(group.id), name: group.archived ? `${group.name} (archived)` : group.name, rows: []
    });
  }
  for (const row of rows) {
    const key = row.groupId !== null && known.has(row.groupId) ? String(row.groupId) : NO_GROUP;
    sections.get(key).rows.push(row);
  }
  return [...sections.values()].filter(s => s.rows.length);
}

// What is said of one person a project is shared with (backend
// cryosparc/groupLinks.js, checkSharing). `hasGroup`: the project has a group
export const outsideGroup = (person, hasGroup) => hasGroup &&
  (person.result === 'not_member' || person.result === 'no_account');

export const personName = person => (person.name && person.name !== person.login
  ? `${person.name} (${person.login})` : person.login);

export function personResult(person) {
  let text = 'no group to check against';
  if (person.result === 'member') text = 'in the group';
  else if (person.result === 'not_member') {
    text = `not in the group in MFF${person.theirGroup ? ` (their group: ${person.theirGroup})` : ' (they have none there)'}`;
  } else if (person.result === 'no_account') {
    text = person.unknown ? 'cryoSPARC could not say who this is' : 'no MFF account matches';
  }
  const more = [
    person.matchedBy === 'email' && 'MFF account found by e-mail address',
    person.inactive && 'MFF account disabled'
  ].filter(Boolean);
  return more.length ? `${text}; ${more.join('; ')}` : text;
}

// a row's sharing in figures, or null when it could not be looked at
export function sharingOf(row) {
  if (!row.sharing) return null;
  const outside = row.sharing.filter(p => outsideGroup(p, row.groupId !== null));
  return { total: row.sharing.length, outside };
}

// whether a folder's size belongs in a total: it was counted, may still be on
// disc, and is not already inside another folder listed
export const inTotals = row => row.bytes !== null && row.hasFolder !== false && !row.insideAnother;

export function totals(rows) {
  const sum = { folders: rows.length, counted: 0, files: 0, links: 0, brokenLinks: 0, bytes: 0 };
  for (const row of rows.filter(inTotals)) {
    sum.counted += 1;
    sum.files += row.files;
    sum.links += row.links;
    sum.brokenLinks += row.brokenLinks;
    sum.bytes += row.bytes;
  }
  return sum;
}

export const rowName = row => row.title || row.path.split('/').pop();

export const styles = {
  section: { border: '1px solid var(--line)', borderRadius: '4px', padding: '12px 16px', marginBottom: '16px' },
  heading: { margin: '0 0 10px', fontSize: '14px' },
  hint: { fontSize: '11px', color: 'var(--ink-muted)', margin: '4px 0 0' },
  warn: { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', margin: '0 0 8px', overflowWrap: 'anywhere' },
  error: { fontSize: '12px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', border: '1px solid var(--danger)', borderRadius: '4px', padding: '8px 12px', margin: '0 0 8px', overflowWrap: 'anywhere' },
  info: { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', border: '1px solid var(--info)', borderRadius: '4px', padding: '8px 12px', margin: '0 0 8px' },
  toolbar: { display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '12px', fontSize: '12px' },
  input: { padding: '6px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px', boxSizing: 'border-box', maxWidth: '100%' },
  button: { padding: '6px 14px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '13px', backgroundColor: 'var(--brand)' },
  smallButton: { padding: '2px 8px', fontSize: '11px', border: '1px solid var(--line)', borderRadius: '4px', cursor: 'pointer', backgroundColor: 'var(--surface)' },
  scroll: { overflowX: 'auto', border: '1px solid var(--line)', borderRadius: '4px' },
  table: { width: '100%', borderCollapse: 'collapse' },
  th: { padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '12px', backgroundColor: 'var(--surface-alt)', whiteSpace: 'nowrap' },
  td: { padding: '6px 8px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '12px', verticalAlign: 'top' },
  number: { padding: '6px 8px', textAlign: 'right', borderBottom: '1px solid var(--line)', fontSize: '12px', verticalAlign: 'top', whiteSpace: 'nowrap' },
  path: { fontSize: '11px', color: 'var(--ink-muted)', overflowWrap: 'anywhere', fontFamily: 'monospace' }
};
