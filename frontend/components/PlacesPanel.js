// "Allowed places" and "Excluded places", on the cryoSPARC and Raw data tabs.
// One pair of lists for both tabs, kept by the server, which decides what may be
// put on them. Changing them touches nothing on disc. As in FoldersPanel, only
// the list opens and closes: the box and button always show. Whether a list is
// open, what has been typed and each table's sort are page state.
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
const within = (child, parent) => child === parent || child.startsWith(`${parent}/`);

const KINDS = {
  allowed: {
    title: 'Allowed places',
    about: 'A folder can be added only if it is an allowed place or inside one, and it is looked at only while it is.',
    box: 'Place to allow',
    button: 'Allow place',
    empty: 'Type the full path of the place in the box first.',
    done: path => `${path} is allowed.`,
    gone: path => `${path} is no longer an allowed place. Nothing on disc was changed.`,
    confirm: 'Remove from the allowed places'
  },
  excluded: {
    title: 'Excluded places',
    about: 'MFF never looks at these, not even to see whether they exist. Give the real path: if the one given goes ' +
      'through a link, the place it leads to is not excluded.',
    box: 'Place to exclude',
    button: 'Exclude place',
    empty: 'Type the full path of the place in the box first.',
    done: path => `${path} is excluded.`,
    gone: path => `${path} is no longer excluded. Nothing on disc was changed.`,
    confirm: 'Stop excluding it'
  }
};

// what removing a place from its list will mean
function Warning({ kind, place, lists, folders }) {
  if (kind === 'excluded') {
    return (
      <>
        MFF may then look inside {place.path} again, in folder searches, link checks and scans, on both tabs. Folders
        counted before this are counted again before any files can be removed.
      </>
    );
  }
  const others = lists.allowed.filter(p => p.id !== place.id);
  const left = folders.filter(f => within(f.path, place.path) && !others.some(p => within(f.path, p.path)));
  return (
    <>
      Added folders inside it, on this tab and the other, stay listed but are no longer looked at until an allowed place
      covers them again. On this tab: {left.length ? left.map(f => f.path).join(', ') : 'none'}. Links in cryoSPARC
      projects that are no longer looked at stop files being removed until their folder is taken off the list.
    </>
  );
}

//   tab        'cryosparc' | 'rawdata': names the page state
//   kind       'allowed' | 'excluded'
//   lists      { allowed, excluded }: [{ id, path, addedByName, addedAt }]
//   folders    this tab's added folders
//   canManage  may change the places (either tab's manage permission)
//   canAdd     may add folders on this tab
function PlacesPanel({ coreApi, tab, kind, lists, folders = NONE, canManage, canAdd, reload }) {
  const text = KINDS[kind];
  const items = (lists && lists[kind]) || NONE;
  const [open, setOpen] = usePageState(coreApi, `${tab}.${kind}.open`, null, v => v === null || typeof v === 'boolean');
  const [typed, setTyped] = usePageState(coreApi, `${tab}.${kind}.typed`, '',
    v => typeof v === 'string' && v.length <= 4096);
  const [message, setMessage] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [working, setWorking] = useState(false);
  const input = useRef(null);
  const table = useTableSort(coreApi, items, COLUMNS, `cryoem.${tab}.places.${kind}`);
  const asked = items.find(p => p.id === removing);
  // until the user chooses: the allowed list is open while it is empty
  const shown = open === null ? kind === 'allowed' && !items.length : open;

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
    send('/cryoem/places', { kind, path: typed }, res => {
      setTyped('');
      setMessage({ text: text.done(res.data.added) });
    });
  };

  const remove = place => send(`/cryoem/places/${place.id}/remove`, {}, () => {
    setRemoving(null);
    setMessage({ text: text.gone(place.path) });
  });

  // saves typing the same path twice
  const addable = place => kind === 'allowed' && canAdd &&
    !folders.some(f => within(place.path, f.path) || within(f.path, place.path));
  const addFolder = place => send(`/cryoem/${tab}/folders`, { path: place.path },
    res => setMessage({ text: `Added the folder ${res.data.added}.` }));

  return (
    <div style={styles.section} data-places={kind}>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}>
        {shown ? '▾' : '▸'} {text.title} ({items.length})
      </button>
      <div style={{ marginTop: '8px' }}>
        {shown && <p style={{ ...styles.hint, marginTop: 0 }}>{text.about} Both tabs use this list.</p>}
        {shown && items.length > 0 && (
          <div style={styles.scroll}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <SortTh coreApi={coreApi} table={table} column="place" style={styles.th}>Place</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="by" style={styles.th}>Added by</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="added" style={styles.th}>Added</SortTh>
                  {canManage && <th style={styles.th} />}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(place => (
                  <tr key={place.id}>
                    <td style={styles.td}><span style={styles.path}>{place.path}</span></td>
                    <td style={styles.td}>{place.addedByName || ''}</td>
                    <td style={styles.td}>{formatWhen(place.addedAt)}</td>
                    {canManage && (
                      <td style={styles.td}>
                        {removing !== place.id && (
                          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}>
                            {addable(place) && (
                              <button type="button" style={styles.smallButton} disabled={working}
                                onClick={() => addFolder(place)}>Add as folder</button>
                            )}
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
            <Warning kind={kind} place={asked} lists={lists} folders={folders} />
            <div style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button type="button" style={styles.smallButton} disabled={working}
                onClick={() => remove(asked)}>{text.confirm}</button>
              <button type="button" style={styles.smallButton} onClick={() => setRemoving(null)}>Keep it</button>
            </div>
          </div>
        )}
        {canManage && (
          <form onSubmit={add} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            <input ref={input} type="text" aria-label={text.box} placeholder="Full path of a place" value={typed}
              onChange={e => setTyped(e.target.value)} spellCheck="false"
              style={{ ...styles.input, flex: '1 1 260px', fontFamily: 'monospace' }} />
            <button type="submit" style={styles.button} disabled={working}>{text.button}</button>
          </form>
        )}
        {!canManage && shown && (
          <p style={styles.hint}>
            Changing this list needs the permission “cryoSPARC: manage” or “Raw data: manage” (Setup → Preferences →
            Access).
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
