// The lists of places: "Excluded places", one list for the cryoSPARC and Raw
// data tabs, and on the cryoSPARC tab also the folders where files may be
// removed and the discs that must be mounted. The server keeps them and decides
// what may be put on them. Changing them touches nothing on disc. As in
// FoldersPanel, only the list opens and closes: the box and button always show.
// Whether a list is open, what has been typed and each table's sort are page
// state.
import React, { useRef, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';

const NONE = [];
const COLUMNS = {
  place: { value: p => p.path, type: 'text' },
  by: { value: p => p.addedByName || '', type: 'text' },
  added: { value: p => p.addedAt, type: 'date' }
};

const KINDS = {
  excluded: {
    title: 'Excluded places',
    shared: true,
    about: 'MFF looks only inside /home, and never at these, not even to see whether they exist. Give the real path: ' +
      'if the one given goes through a link, the place it leads to is not excluded.',
    box: 'Place to exclude',
    button: 'Exclude place',
    empty: 'Type the full path of the place in the box first.',
    done: path => `${path} is excluded.`,
    gone: path => `${path} is no longer excluded. Nothing on disc was changed.`,
    confirm: 'Stop excluding it'
  },
  root: {
    title: 'Folders where files may be removed',
    about: 'Searched for project folders. Files are removed (Delete, Remove intermediate files) only inside these, ' +
      'never in a folder only added to be searched. Only folders in /home can be listed. Their disc is added to the ' +
      'discs that must be mounted.',
    box: 'Folder where files may be removed',
    hint: 'Full path of a folder in /home',
    button: 'Add to this list',
    empty: 'Type the full path of the folder in the box first.',
    done: (path, mount) => `${path} is on the list.${mount ? ` Its disc, ${mount}, must now be mounted.` : ''}`,
    gone: path => `${path} is off the list. Nothing on disc was changed.`,
    confirm: 'Remove from this list'
  },
  mount: {
    title: 'Discs that must be mounted',
    about: 'While one of these is not mounted, MFF judges and acts on nothing on it. Give the disc\'s mount point, ' +
      'which must be in /home.',
    box: 'Mount point of a disc',
    hint: 'Mount point of a disc',
    button: 'Add disc',
    empty: 'Type the disc\'s mount point in the box first.',
    done: path => `${path} must now be mounted.`,
    gone: path => `${path} no longer has to be mounted. Nothing on disc was changed.`,
    confirm: 'Remove from this list'
  }
};
const urlOf = kind => (KINDS[kind].shared ? '/cryoem/places' : '/cryoem/places/cryosparc');

// what removing a place from its list will mean
function Warning({ kind, place }) {
  if (kind === 'root') {
    return (
      <>
        MFF stops searching {place.path} and removes no files there. Links in its projects will no longer be checked
        before files are removed elsewhere, so that check covers less.
      </>
    );
  }
  if (kind === 'mount') {
    return (
      <>
        If the disc at {place.path} is then missing, MFF cannot tell: the empty folder left behind may be taken for the
        disc, and what was on it for gone. Remove it only if the disc is no longer used.
      </>
    );
  }
  return (
    <>
      MFF may then look inside {place.path} again, in folder searches, link checks and scans, on both tabs. Folders
      counted before this are counted again before any files can be removed.
    </>
  );
}

//   tab        'cryosparc' | 'rawdata': names the page state
//   kind       'excluded' | 'root' | 'mount'
//   lists      { excluded, root, mount }: [{ id, path, addedByName, addedAt }]
//   canManage  may change this list (excluded: either tab's manage permission;
//              root, mount: cryoSPARC's)
function PlacesPanel({ coreApi, tab, kind, lists, canManage, reload }) {
  const text = KINDS[kind];
  const items = (lists && lists[kind]) || NONE;
  const [shown, setOpen] = usePageState(coreApi, `${tab}.${kind}.open`, false, [true, false]);
  const [typed, setTyped] = usePageState(coreApi, `${tab}.${kind}.typed`, '',
    v => typeof v === 'string' && v.length <= 4096);
  const [message, setMessage] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [working, setWorking] = useState(false);
  const input = useRef(null);
  const table = useTableSort(coreApi, items, COLUMNS, `cryoem.${tab}.places.${kind}`);
  const asked = items.find(p => p.id === removing);

  const send = (url, body, done) => {
    setWorking(true);
    setMessage(null);
    coreApi.api.post(url, body, { timeout: 2 * 60 * 1000 })
      .then(done)
      .catch(err => setMessage({ bad: true, text: errorText(err) }))
      .finally(() => { setWorking(false); reload(); });
  };

  const add = event => {
    event.preventDefault();
    if (!typed.trim()) {
      setMessage({ bad: true, text: text.empty });
      input.current.focus();
      return;
    }
    setOpen(true);
    send(urlOf(kind), { kind, path: typed }, res => {
      setTyped('');
      setMessage({ text: text.done(res.data.added, res.data.mount) });
    });
  };

  const remove = place => send(`${urlOf(kind)}/${place.id}/remove`, {}, () => {
    setRemoving(null);
    setMessage({ text: text.gone(place.path) });
  });

  return (
    <div style={styles.section} data-places={kind}>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}>
        {shown ? '▾' : '▸'} {text.title} ({items.length})
      </button>
      <div style={{ marginTop: '8px' }}>
        {shown && <p style={{ ...styles.hint, marginTop: 0 }}>{text.about}{text.shared ? ' Both tabs use this list.' : ''}</p>}
        {shown && items.length > 0 && (
          <div style={styles.scroll}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <SortTh coreApi={coreApi} table={table} column="place" style={styles.th}>Place</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="by" label="added by" style={styles.th}>Added by</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="added" style={styles.th}>Added</SortTh>
                  {canManage && <th style={styles.th} />}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(place => (
                  <tr key={place.id}>
                    <td style={styles.td}>
                      <span style={styles.path}>{place.path}</span>
                      {place.unused ? <div style={{ color: '#856404' }}>{place.unused}</div> : null}
                    </td>
                    <td style={styles.td}>{place.addedByName || ''}</td>
                    <td style={styles.td}>{formatWhen(place.addedAt)}</td>
                    {canManage && (
                      <td style={styles.td}>
                        {removing !== place.id && (
                          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}>
                            <button type="button" style={styles.smallButton} onClick={() => setRemoving(place.id)}>
                              Remove
                            </button>
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {/* below the table, so that a narrow screen does not squeeze it into a column */}
        {shown && canManage && asked && (
          <div role="alertdialog" aria-label={`Remove ${asked.path}`}
            style={{ ...styles.warn, marginTop: '8px', overflowWrap: 'anywhere' }}>
            <Warning kind={kind} place={asked} />
            <div style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button type="button" style={styles.smallButton} disabled={working}
                onClick={() => remove(asked)}>{text.confirm}</button>
              <button type="button" style={styles.smallButton} onClick={() => setRemoving(null)}>Keep it</button>
            </div>
          </div>
        )}
        {canManage && (
          <form onSubmit={add} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            <input ref={input} type="text" aria-label={text.box} placeholder={text.hint || 'Full path of a place'} value={typed}
              onChange={e => setTyped(e.target.value)} spellCheck="false"
              style={{ ...styles.input, flex: '1 1 260px', fontFamily: 'monospace' }} />
            <button type="submit" style={styles.button} disabled={working}>{text.button}</button>
          </form>
        )}
        {!canManage && shown && (
          <p style={styles.hint}>
            Changing this list needs the permission {text.shared ? '“cryoSPARC: manage” or “Raw data: manage”'
              : '“cryoSPARC: manage”'} (Setup → Preferences → Access).
          </p>
        )}
        {message && (
          <div style={{ ...(message.bad ? styles.error : styles.info), marginTop: '8px' }}
            role={message.bad ? 'alert' : 'status'}>{message.text}</div>
        )}
      </div>
    </div>
  );
}

export default PlacesPanel;
