// Puts cryoSPARC's records, the folders found on disc and what MFF has seen
// before together into one row per folder. Pure: it reads nothing itself.
//
// Matching is by the folder's real path, never by project number: the same
// number sits in the files of several folders.
const path = require('path').posix;
const { cleanPath, closest } = require('./paths');
const { sameDisc } = require('./mounts');
const { compareDates } = require('../utils/sortDates');

// put in front of what a count was made for: a count made by earlier rules
// (before 0.1.59 places could be left out of it) is made again
const COUNT_RULES = 'r2|';
// said of a folder MFF cannot judge because it knows no disc for it
const NEVER_SEEN = 'MFF has never seen cryoSPARC\'s files in it, or found them in a folder beside it on the disc ' +
  'mounted there now, so it cannot tell whether it is gone or its disc is not mounted';

// Why a folder without cryoSPARC's files in it cannot be judged, or ''. A missing
// disc leaves an empty folder or none, so what is not there counts only if the
// disc under the path is the one known for it:
//   - MFF has seen cryoSPARC's files in this folder: the disc they were on;
//   - it never has, and nothing at all is there: the disc of a project folder
//     beside it, seen now or before
function cannotJudge({ key, kept, mount, exists, folders, looks, stored, mountOf }) {
  if (kept && kept.share) {
    return sameDisc(mount, kept) ? ''
      : `the disc it was on (${kept.share}${kept.discPoint ? ` at ${kept.discPoint}` : ''}) is not mounted there now`;
  }
  if (exists) return NEVER_SEEN;
  const parent = path.dirname(key);
  const beside = other => other.path !== key && path.dirname(other.path) === parent;
  // seen in this reading: found by a search, or at a recorded folder
  const now = [...folders, ...Object.entries(looks)
    .filter(([, seen]) => seen.marks)
    .map(([dir, seen]) => ({ path: seen.realPath || dir }))];
  const known = now.some(f => beside(f) && mountOf(f.path) === mount) ||
    stored.some(s => beside(s) && s.share && sameDisc(mount, s));
  return known ? '' : NEVER_SEEN;
}

const BUSY = ['deleting', 'detaching', 'attaching', 'clearing', 'moving', 'archiving'];

const text = value => (typeof value === 'string' ? value : '');

const idList = value => (Array.isArray(value) ? value.filter(v => typeof v === 'string').slice(0, 500) : []);

// cryoSPARC's record, with only what the page uses
//   readOnlyName  the setting that names read-only sharing, '' where there is none
function normaliseRecord(record, readOnlyName = '') {
  const stats = record.project_stats || {};
  return {
    id: String(record._id),
    uid: record.uid,
    title: text(record.title),
    ownerId: record.owner_user_id ? String(record.owner_user_id) : null,
    // who it is shared with, as cryoSPARC lists them (the owner can be among them)
    usersWithAccess: idList(record.users_with_access),
    readOnlyUsers: idList(readOnlyName ? record[readOnlyName] : null),
    dir: cleanPath(record.project_dir),
    deleted: record.deleted === true,
    deleting: record.deleting === true,
    detached: record.detached === true,
    detaching: record.detaching === true,
    archived: record.archived === true,
    archiving: record.archiving === true,
    moving: record.moving === true,
    clearing: record.is_cleanup_in_progress === true,
    importStatus: record.import_status || null,
    autodumpFailed: record.autodump_failed === true,
    size: Number.isFinite(record.size) ? record.size : null,
    sizeUpdatedAt: record.size_last_updated ? JSON.stringify(record.size_last_updated).replace(/"/g, '') : null,
    createdAt: record.created_at ? JSON.stringify(record.created_at).replace(/"/g, '') : '',
    jobCount: Number.isFinite(stats.job_count) ? stats.job_count : null
  };
}

// the first that applies wins
function recordState(r) {
  if (r.deleted) return 'deleted';
  if (r.deleting) return 'deleting';
  if (r.detaching) return 'detaching';
  if (r.archiving) return 'archiving';
  if (r.moving) return 'moving';
  if (r.importStatus === 'importing') return 'attaching';
  if (r.clearing) return 'clearing';
  if (r.detached) return 'detached';
  if (r.archived) return 'archived';
  if (r.importStatus === 'failed') return 'import_failed';
  return 'attached';
}

// what MFF keeps about a record once it is gone
const keptRecord = r => ({
  id: r.id, uid: r.uid, title: r.title, ownerId: r.ownerId, size: r.size, sizeUpdatedAt: r.sizeUpdatedAt
});

// when this changes, the folder's figures are probably out of date
const signature = (state, r) => COUNT_RULES + (r ? [state, r.id, r.sizeUpdatedAt, r.jobCount].join('|') : state);

// the live record before any detached one; among equals the newest
function newestFirst(a, b) {
  if (a.detached !== b.detached) return a.detached ? 1 : -1;
  return compareDates(a.createdAt, b.createdAt, 'desc') || b.uid.localeCompare(a.uid, 'en', { numeric: true });
}

// input:
//   records      normalised records, or null when they could not all be read
//   folders      project folders found: { path, inode, uid, lockUid, hasLock, hasJson }
//   looks        recorded path -> the worker's "look" answer
//   stored       MFF's folder rows: { path, lastRecord, deletedAt, hidden,
//                share, discPoint }
//   gone         ids of earlier records that cryoSPARC confirms no longer exist
//   layout       from mounts.layout()
//   unread       areas that could not be searched
//   instanceUid  this cryoSPARC's identity, or null
// Returns the rows to show. seenFiles: cryoSPARC's files were seen in the
// folder now, so the disc under it is the one to remember.
function buildRows({ records, folders, looks, stored, gone, layout, unread, instanceUid, now }) {
  const areaPaths = layout.areas.map(a => a.path);
  // '' when the place could be looked at in this pass
  const awayReason = target => {
    const away = layout.reasonAway(target);
    if (away) return away;
    const area = closest(target, areaPaths);
    return area && unread.includes(area) ? `${area} could not be searched` : '';
  };

  const folderAt = new Map(folders.map(f => [f.path, f]));
  const storedAt = new Map(stored.map(s => [s.path, s]));
  const presentIds = new Set((records || []).map(r => r.id));

  // records by the real path of their folder, where that can be told
  const recordsAt = new Map();
  const dirOf = new Map();
  for (const record of records || []) {
    const dir = record.dir || `(no folder) ${record.uid}`;
    const seen = looks[dir];
    const key = seen && seen.exists ? seen.realPath : dir;
    if (!recordsAt.has(key)) recordsAt.set(key, []);
    recordsAt.get(key).push(record);
    dirOf.set(record.id, dir);
  }

  const keys = new Set([...recordsAt.keys(), ...folderAt.keys(), ...storedAt.keys()]);
  const rows = [];
  for (const key of keys) {
    const here = (recordsAt.get(key) || []).slice().sort(newestFirst);
    const record = here[0] || null;
    const kept = storedAt.get(key) || null;
    const found = folderAt.get(key) || null;
    const recordedDir = record ? dirOf.get(record.id) : key;
    const seen = looks[recordedDir] || looks[key] || null;
    const searched = layout.searched(key);
    const marks = found || (seen && seen.marks) || null;
    const unlooked = !found && !!seen && seen.checked === false;
    let away = searched ? awayReason(key) : '';
    if (searched && !away && !marks && !unlooked) {
      away = cannotJudge({
        key, kept, mount: layout.mountOf(key), exists: !!(seen && seen.exists), folders, looks, stored,
        mountOf: layout.mountOf
      });
    }
    // true, false, or null when it cannot be told
    let hasFolder = null;
    if (searched && !away) {
      if (found || (seen && seen.exists)) hasFolder = true;
      else if (seen && seen.checked === false) hasFolder = null;
      else hasFolder = false;
    }
    const inode = (found && found.inode) || (seen && seen.inode) || null;
    const notes = [];
    let state;
    let deletedAt = null;

    if (record) {
      state = recordState(record);
      if (!searched) {
        notes.push('This folder is not inside /home: MFF does not look at it or count it.');
      } else if (away) {
        notes.push(`cryoSPARC says ${state.replace('_', ' ')}, but ${away}.`);
        state = 'unavailable';
      } else if (hasFolder === null) {
        notes.push(`cryoSPARC says ${state.replace('_', ' ')}, but the folder could not be looked at.`);
        state = 'unavailable';
      } else if (state === 'attached') {
        const wrong = [];
        if (!hasFolder) wrong.push('The folder is not there.');
        else {
          if (!marks || !marks.hasLock) wrong.push('The folder has no lock file.');
          else if (instanceUid && marks.lockUid !== instanceUid) wrong.push('The folder is locked by another cryoSPARC.');
          if (!marks || !marks.hasJson) wrong.push('The folder has no readable project.json.');
          else if (marks.uid !== record.uid) wrong.push(`The folder's project.json names ${marks.uid}.`);
        }
        if (wrong.length) {
          state = 'attached_problem';
          notes.push(...wrong);
        }
      } else if (state === 'detached' && !hasFolder) {
        state = 'detached_missing';
      }
      if (here.filter(r => !r.detached).length > 1) {
        state = 'attached_problem';
        notes.push(`More than one live record names this folder: ${here.filter(r => !r.detached).map(r => r.uid).join(', ')}.`);
      }
      if (record.dir && key !== record.dir) notes.push(`cryoSPARC records it as ${record.dir}.`);
    } else if (records === null && kept && kept.deletedAt && !found) {
      // confirmed gone earlier; stays so while the records cannot be read
      if (kept.hidden) continue;
      state = 'deleted';
      deletedAt = kept.deletedAt;
    } else if (records === null) {
      // nothing can be said about records: show what is there
      if (away) {
        state = 'unavailable';
        notes.push(`The folder cannot be looked at: ${away}.`);
      } else if (found || (kept && kept.lastRecord)) {
        state = 'records_unknown';
      } else continue;
    } else if (kept && kept.lastRecord && !presentIds.has(kept.lastRecord.id)) {
      if (away) {
        state = 'unavailable';
        notes.push(`Nothing is concluded: ${away}.`);
      } else if (kept.deletedAt || gone.has(kept.lastRecord.id)) {
        state = 'deleted';
        deletedAt = kept.deletedAt || now;
        if (kept.hidden && !found) continue;
      } else {
        state = 'unavailable';
        notes.push(`cryoSPARC no longer lists ${kept.lastRecord.uid}, but has not confirmed that it is gone.`);
      }
    } else if (found) {
      state = 'no_record';
      if (kept && kept.lastRecord) {
        const moved = records.find(r => r.id === kept.lastRecord.id);
        if (moved) notes.push(`The record of ${moved.uid}, once here, now names ${moved.dir}.`);
      }
    } else if (away && kept && kept.share) {
      state = 'unavailable';
      notes.push(`The folder cannot be looked at: ${away}.`);
    } else {
      continue; // a folder that left, with no record to speak of
    }

    let lock = null;
    if (hasFolder && marks) {
      if (!marks.hasLock) lock = 'none';
      else if (instanceUid) lock = marks.lockUid === instanceUid ? 'this' : 'another';
      else lock = 'locked';
    }
    const shownRecord = record || (kept && kept.lastRecord) || null;
    rows.push({
      path: key,
      state,
      busy: BUSY.includes(state),
      notes,
      searched,
      hasFolder,
      seenFiles: !!(hasFolder && marks),
      inode: hasFolder ? inode : null,
      lock,
      record: record || null,
      keptRecord: record ? keptRecord(record) : (records === null || state !== 'no_record') ? (kept && kept.lastRecord) || null : null,
      uid: shownRecord ? shownRecord.uid : null,
      // the number written in a folder's own file: it may be another project's
      uidInFolder: !shownRecord && marks ? marks.uid : null,
      title: shownRecord ? shownRecord.title : '',
      ownerId: shownRecord ? shownRecord.ownerId : null,
      // only a record read now says who has access
      members: record ? { full: record.usersWithAccess || [], readOnly: record.readOnlyUsers || [] } : null,
      earlier: here.slice(1).map(r => ({ uid: r.uid, state: recordState(r) })),
      deletedAt,
      signature: signature(state, record)
    });
  }
  return rows;
}

module.exports = { buildRows, normaliseRecord, recordState, newestFirst, COUNT_RULES };
