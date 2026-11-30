// The places a manager sets in the tabs (table cryoem_places). Folders may be
// chosen anywhere in /home (folders.js). The first list is shared by the
// cryoSPARC and Raw data tabs, the others are the cryoSPARC tab's:
//   excluded   MFF must not look at them in any way
//   root       searched for project folders, and the only places where files may
//              be removed
//   mount      discs that must be mounted: while one is not, nothing on it is
//              judged or acted on
// Whatever reads a disc takes the lists from here, read again before it starts.
// Until they have been read, nothing is looked at. A scanner outside this module
// reads the table too: the "places" row of cryoem_rd_state tells it whether the
// lists can be relied on.
//
// These used to be server settings. What those still hold is put on its list
// once, so that an update cannot drop a protection; the lists here are the only
// ones used, and a place removed from them stays removed.
//
// Modules 0.1.48 to 0.1.53 also had a list of "allowed" places, and the scanner
// looks only inside one. Nothing here reads such rows, but one for all of /home
// is kept in the table for the scanner.
const { createHash } = require('crypto');
const { pathList, settingIn } = require('../cryosparc/config');
const { isWithin } = require('../cryosparc/paths');
const { HOME } = require('./folders');

const KINDS = ['excluded', 'root', 'mount'];
const OLD_SETTINGS = [['CRYOSPARC_EXCLUDE', 'excluded'], ['CRYOSPARC_ROOTS', 'root'], ['CRYOSPARC_MOUNTS', 'mount']];
// the changes after which MFF may look at, or judge, less than before
const narrows = (kind, added) => (added ? ['excluded', 'mount'] : ['root']).includes(kind);
const CARRIED = 'Carried over from the old server setting';
const FOR_SCANNER = 'Kept by MFF for the scanner';
const NOT_READ = 'The excluded places have not been read yet, so nothing is looked at.';

const hash = value => createHash('sha256').update(value).digest('hex');
const toPlace = r => ({
  id: Number(r.id), kind: r.kind, path: r.path, addedByName: r.added_by_name, addedAt: Number(r.added_at)
});

function createRules(coreApi, { now = Date.now, log = console, home = HOME } = {}) {
  let state = null;
  let carried = false;
  // what the "places" row of cryoem_rd_state was last written as
  let told = null;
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
    let settings = {};
    try {
      settings = (coreApi.getModuleConfig && coreApi.getModuleConfig()) || {};
    } catch (err) {
      settings = {};
    }
    const unusable = [];
    for (const [key, kind] of OLD_SETTINGS) {
      const bad = [];
      // INSERT IGNORE: a place already known, removed ones too, is left as it is
      for (const path of pathList(settings[key], bad, key)) await insert(kind, path, 0, CARRIED, now(), false);
      unusable.push(...bad);
    }
    // the one place the scanner is to take as allowed (see the top)
    await insert('allowed', home, 0, FOR_SCANNER, now(), true);
    oldBad = unusable.map(({ key, entry }) => `The old setting ${settingIn(key)} has an entry that is not a usable ` +
      `folder path ("${entry}"), so it cannot be carried over. While it is there, nothing is looked at.`);
    carried = true;
  }

  // for a scanner outside this module, which cannot see what is known here
  async function tellScanner() {
    const usable = oldBad.length === 0;
    if (told === usable) return;
    await coreApi.pool.query(
      'INSERT INTO cryoem_rd_state (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
      ['places', JSON.stringify({ usable, updatedAt: now() })]
    );
    told = usable;
  }

  async function read() {
    if (!carried) await carryOver();
    const rows = await coreApi.pool.query('SELECT * FROM cryoem_places ORDER BY path');
    const active = rows.filter(r => r.removed_at === null).map(toPlace);
    const of = kind => active.filter(p => p.kind === kind);
    const paths = kind => of(kind).map(p => p.path);
    await tellScanner();
    state = {
      ...Object.fromEntries(KINDS.map(kind => [kind, of(kind)])),
      exclude: paths('excluded'),
      roots: paths('root'),
      mounts: paths('mount'),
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
    home,
    load: () => inTurn(read),

    // resolves false if that place is on the list already
    add(kind, path, { userId, userName, at = now() }) {
      return inTurn(async () => {
        const before = await read();
        if (before[kind].some(p => p.path === path)) return false;
        await insert(kind, path, userId, userName, at, true);
        await read();
        tell({ kind, added: true, narrower: narrows(kind, true) });
        return true;
      });
    },

    // takes a place off its list, if that is one of `kinds`; resolves the place,
    // or null if it was not on one of them
    remove(id, { userId, at = now(), kinds = KINDS }) {
      return inTurn(async () => {
        const before = await read();
        const place = kinds.flatMap(kind => before[kind]).find(p => p.id === id);
        if (!place) return null;
        await coreApi.pool.query(
          'UPDATE cryoem_places SET removed_at = ?, removed_by = ? WHERE id = ?', [at, userId, id]
        );
        await read();
        tell({ kind: place.kind, added: false, narrower: narrows(place.kind, false) });
        return place;
      });
    },

    onChange(listener) {
      listeners.add(listener);
    },

    exclude: () => (state ? state.exclude : []),
    roots: () => (state ? state.roots : []),
    mounts: () => (state ? state.mounts : []),
    reopenedAt: () => (state ? state.reopenedAt : 0),
    unsafe: () => !state || oldBad.length > 0,
    problems: () => (state ? oldBad : [NOT_READ]),
    lists() {
      // `unused`: why a listed place counts for nothing. An excluded place only
      // narrows what MFF does, wherever it is
      const shown = kind => (state ? state[kind] : []).map(({ id, path, addedByName, addedAt }) => ({
        id, path, addedByName, addedAt,
        ...(kind !== 'excluded' && !isWithin(path, home) ? { unused: `Not used: outside ${home}` } : {})
      }));
      return Object.fromEntries(KINDS.map(kind => [kind, shown(kind)]));
    }
  };
}

// The server's settings (cryosparc/config.js) with the lists as they are at the
// moment they are asked for.
//   blocking   why nothing may be looked at, if so
function withRules(settings, rules) {
  const live = get => ({ enumerable: true, get });
  // without the list, a missing disc under a folder where files may be removed
  // would pass for an empty one
  const noMounts = () => (rules.roots().length && !rules.mounts().length ? ['No disc is listed under "Discs that ' +
    'must be mounted": MFF cannot tell when a disc of the folders where files may be removed is not mounted. Add ' +
    'the mount points that must be there.'] : []);
  // a place listed before MFF kept to /home counts for nothing outside it
  const used = list => (rules.unsafe() ? [] : list.filter(place => isWithin(place, rules.home)));
  const outsideRoots = () => rules.roots().filter(root => !isWithin(root, rules.home));
  const unusedRoots = () => outsideRoots().map(root => `${root} is listed under "Folders where files may be ` +
    `removed" but is outside ${rules.home}, so it is not looked at. Remove it from that list.`);
  return Object.defineProperties({ ...settings, home: rules.home }, {
    exclude: live(() => rules.exclude()),
    unsafe: live(() => rules.unsafe()),
    roots: live(() => used(rules.roots())),
    outsideRoots: live(outsideRoots),
    mounts: live(() => rules.mounts().filter(point => isWithin(point, rules.home))),
    problems: live(() => [...rules.problems(), ...unusedRoots(), ...noMounts(), ...settings.problems]),
    blocking: live(() => rules.problems())
  });
}

// one set of rules for the whole module, so that a change reaches both tabs
const shared = new WeakMap();
function rulesFor(coreApi, options) {
  if (!shared.has(coreApi.pool)) shared.set(coreApi.pool, createRules(coreApi, options));
  return shared.get(coreApi.pool);
}

module.exports = { createRules, withRules, rulesFor, KINDS, CARRIED };
