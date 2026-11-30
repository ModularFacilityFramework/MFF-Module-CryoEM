// The places a manager sets in the cryoSPARC or Raw data tab (table
// cryoem_places), shared by both:
//   allowed    a folder can be added only if it is one of these or inside one,
//              and an added folder is looked at only while it still is
//   excluded   MFF must not look at them in any way
// Whatever reads a disc takes the lists from here, read again before it starts.
// Until they have been read, nothing is looked at.
//
// Exclusions used to be a server setting. What it still holds is put on the list
// once, so that an update cannot drop a protection; the lists here are the only
// ones used, and a place removed from them stays removed.
const { createHash } = require('crypto');
const { pathList, settingIn } = require('../cryosparc/config');

const KINDS = ['allowed', 'excluded'];
const OLD_SETTING = 'CRYOSPARC_EXCLUDE';
const CARRIED = 'Carried over from the old server setting';
const NOT_READ = 'The allowed and excluded places have not been read yet, so nothing is looked at.';

const hash = value => createHash('sha256').update(value).digest('hex');
const toPlace = r => ({
  id: Number(r.id), kind: r.kind, path: r.path, addedByName: r.added_by_name, addedAt: Number(r.added_at)
});

function createRules(coreApi, { now = Date.now, log = console } = {}) {
  let state = null;
  let carried = false;
  let oldBad = [];
  // reads and changes take turns, so that an older reading never replaces a
  // newer one
  let queue = Promise.resolve();
  const listeners = new Set();
  const inTurn = task => {
    const done = queue.then(task);
    queue = done.catch(() => {});
    return done;
  };

  const insert = (kind, path, userId, userName, at, again) => coreApi.pool.query(
    `INSERT ${again ? '' : 'IGNORE '}INTO cryoem_places (kind, path_hash, path, added_by, added_by_name, added_at)
     VALUES (?, ?, ?, ?, ?, ?)${again ? ` ON DUPLICATE KEY UPDATE added_by = VALUES(added_by),
       added_by_name = VALUES(added_by_name), added_at = VALUES(added_at), removed_at = NULL, removed_by = NULL` : ''}`,
    [kind, hash(path), path, userId, String(userName || '').slice(0, 200), at]
  );

  async function carryOver() {
    let old = '';
    try {
      old = ((coreApi.getModuleConfig && coreApi.getModuleConfig()) || {})[OLD_SETTING];
    } catch (err) {
      old = '';
    }
    const bad = [];
    // INSERT IGNORE: a place already known, removed ones too, is left as it is
    for (const path of pathList(old, bad, OLD_SETTING)) await insert('excluded', path, 0, CARRIED, now(), false);
    oldBad = bad.map(({ entry }) => `The old setting ${settingIn(OLD_SETTING)} has an entry that is not a usable ` +
      `folder path ("${entry}"), so it cannot be carried over. While it is there, nothing is looked at.`);
    carried = true;
  }

  async function read() {
    if (!carried) await carryOver();
    const rows = await coreApi.pool.query('SELECT * FROM cryoem_places ORDER BY path');
    const active = rows.filter(r => r.removed_at === null).map(toPlace);
    const of = kind => active.filter(p => p.kind === kind);
    state = {
      allowed: of('allowed'),
      excluded: of('excluded'),
      places: of('allowed').map(p => p.path),
      exclude: of('excluded').map(p => p.path),
      // when an exclusion was last lifted: earlier link counts saw less
      reopenedAt: rows.reduce((last, r) => (r.kind === 'excluded' && r.removed_at !== null
        ? Math.max(last, Number(r.removed_at)) : last), 0)
    };
    return state;
  }

  // `narrower`: MFF may now look at less than before
  function tell(change) {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (err) {
        log.error(`[cryoem] places: ${err.stack || err.message}`);
      }
    }
  }

  return {
    load: () => inTurn(read),

    // resolves false if that place is on the list already
    add(kind, path, { userId, userName, at = now() }) {
      return inTurn(async () => {
        const before = await read();
        if (before[kind].some(p => p.path === path)) return false;
        await insert(kind, path, userId, userName, at, true);
        await read();
        tell({ kind, added: true, narrower: kind === 'excluded' });
        return true;
      });
    },

    // takes a place off its list; resolves the place, or null if it was not on it
    remove(id, { userId, at = now() }) {
      return inTurn(async () => {
        const before = await read();
        const place = KINDS.flatMap(kind => before[kind]).find(p => p.id === id);
        if (!place) return null;
        await coreApi.pool.query(
          'UPDATE cryoem_places SET removed_at = ?, removed_by = ? WHERE id = ?', [at, userId, id]
        );
        await read();
        tell({ kind: place.kind, added: false, narrower: place.kind === 'allowed' });
        return place;
      });
    },

    onChange(listener) {
      listeners.add(listener);
    },

    places: () => (state ? state.places : []),
    exclude: () => (state ? state.exclude : []),
    reopenedAt: () => (state ? state.reopenedAt : 0),
    unsafe: () => !state || oldBad.length > 0,
    problems: () => (state ? oldBad : [NOT_READ]),
    lists() {
      const shown = list => list.map(({ id, path, addedByName, addedAt }) => ({ id, path, addedByName, addedAt }));
      return { allowed: shown(state ? state.allowed : []), excluded: shown(state ? state.excluded : []) };
    }
  };
}

// The server's settings (cryosparc/config.js) with the lists as they are at the
// moment they are asked for.
//   blocking   why nothing may be looked at, if so
function withRules(settings, rules) {
  const unsafe = () => settings.unsafe || rules.unsafe();
  const live = get => ({ enumerable: true, get });
  return Object.defineProperties({ ...settings }, {
    places: live(() => (unsafe() ? [] : rules.places())),
    exclude: live(() => rules.exclude()),
    unsafe: live(unsafe),
    roots: live(() => (unsafe() ? [] : settings.roots)),
    problems: live(() => [...rules.problems(), ...settings.problems]),
    blocking: live(() => [...rules.problems(), ...settings.badPaths])
  });
}

// one set of rules for the whole module, so that a change reaches both tabs
const shared = new WeakMap();
function rulesFor(coreApi) {
  if (!shared.has(coreApi.pool)) shared.set(coreApi.pool, createRules(coreApi));
  return shared.get(coreApi.pool);
}

module.exports = { createRules, withRules, rulesFor, KINDS, CARRIED };
