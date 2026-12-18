// Words and numbers shared by the cryoSPARC page's parts.

const STATES = {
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

// a project that is attached in cryoSPARC (live, even with a problem): the only
// ones counted in a summary number of projects. Detached, archived and the rest are not.
export const isAttached = row => row.state === 'attached' || row.state === 'attached_problem';
export const attachedCount = rows => rows.filter(isAttached).length;

export const stateLabel = state => (STATES[state] ? STATES[state].label : state);

const CHIPS = { good: 'mff-chip-ok', bad: 'mff-chip-danger', busy: 'mff-chip-info', warn: 'mff-chip-warn', plain: 'mff-chip-muted', gone: 'mff-chip-muted' };

// the class of the chip that shows a state
export const stateChip = state => `mff-chip ${CHIPS[(STATES[state] || {}).tone || 'plain']}`;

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
