// The folders a tab looks in, with "Add folder" and "Remove folder", for the
// cryoSPARC and Raw data tabs. The server decides what may be added. Removing a
// folder only takes it off MFF's list. Only the list opens and closes: the box
// and button that add a folder, and anything wrong with the settings, always
// show. Whether the list is open and what has been typed are page state. On the
// Raw data tab the list also shows what the scanner says of each folder, and
// "Rescan" asks it for another scan; MFF itself scans nothing.
import React, { useRef, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';
import { folderScan, rescanWaiting } from '../rawdataFormat';

const NONE = [];
// the permission (module.manifest.json "pages") that adding a folder needs
const MANAGE_PAGE = { cryosparc: 'cryoSPARC: manage', rawdata: 'Raw data: manage' };
const COLUMNS = {
  folder: { value: f => f.path, type: 'text' },
  by: { value: f => f.addedByName || '', type: 'text' },
  added: { value: f => f.addedAt, type: 'date' },
  state: { value: f => f.state, type: 'text' },
  scan: { value: f => folderScan(f.scanState).label, type: 'text' },
  scanned: { value: f => f.scanFinishedAt, type: 'date' }
};

// the scanner's account of one folder
function ScanCell({ folder }) {
  const { label, color } = folderScan(folder.scanState);
  return (
    <>
      <span style={{ color }}>{label}</span>
      {folder.scanState === 'running' && folder.scanStartedAt
        ? <span style={styles.hint}> since {formatWhen(folder.scanStartedAt)}</span> : null}
      {folder.scanError ? <div style={{ color, overflowWrap: 'anywhere' }}>{folder.scanError}</div> : null}
      {rescanWaiting(folder)
        ? <div style={styles.hint}>Rescan asked for {formatWhen(folder.rescanRequestedAt)}, not started yet.</div> : null}
    </>
  );
}

//   tab         'cryosparc' | 'rawdata': names the page state and the routes
//   added       [{ id, path, away, addedByName, addedAt }]
//   configured  folders set up on the server, which cannot be removed here
//   removeNote  what removing one means, shown in the confirmation
//   noPlace     true while no place is allowed, so nothing can be added
//   scans       the Raw data tab: show the scanner's account and "Rescan"
function FoldersPanel({ coreApi, tab, title, added = NONE, configured = NONE, noPlace, problems = NONE,
  canManage, removeNote, reload, scans = false }) {
  const [open, setOpen] = usePageState(coreApi, `${tab}.folders.open`, null, v => v === null || typeof v === 'boolean');
  const [typed, setTyped] = usePageState(coreApi, `${tab}.folders.typed`, '',
    v => typeof v === 'string' && v.length <= 4096);
  const [message, setMessage] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [working, setWorking] = useState(false);
  const input = useRef(null);

  const rows = [
    ...configured.map(path => ({ id: `set:${path}`, path, fixed: true, state: 'On the list of folders where files may be removed' })),
    ...added.map(f => ({ ...f, state: f.away ? `Not available: ${f.away}` : 'Added here' }))
  ];
  const table = useTableSort(coreApi, rows, COLUMNS, `cryoem.${tab}.folders`);
  const asked = added.find(f => f.id === removing);
  // until the user chooses: open while there is nothing to look in, and always
  // where the list tells how the scans went
  const shown = open === null ? scans || rows.length === 0 : open;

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
      setMessage({ bad: true, text: 'Type the full path of the folder in the box first.' });
      input.current.focus();
      return;
    }
    // once the list is not empty the panel would close by itself
    setOpen(true);
    send(`/cryoem/${tab}/folders`, { path: typed }, res => {
      setTyped('');
      setMessage({ text: `Added ${res.data.added}.` });
    });
  };

  const rescan = folder => send(`/cryoem/${tab}/folders/${folder.id}/rescan`, {},
    () => setMessage({ text: `The rescan request for ${folder.path} is noted. No scan starts yet: MFF cannot send it to Nucleo.` }));

  const remove = folder => send(`/cryoem/${tab}/folders/${folder.id}/remove`, {}, () => {
    setRemoving(null);
    setMessage({ text: `${folder.path} is off the list. Nothing on disc was changed.` });
  });

  return (
    <div style={styles.section} data-folders={tab}>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}>
        {shown ? '▾' : '▸'} {title} ({rows.length})
      </button>
      <div style={{ marginTop: '8px' }}>
        {problems.map(p => <div key={p} style={styles.error}>{p}</div>)}
        {shown && rows.length > 0 && (
          <div style={styles.scroll}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <SortTh coreApi={coreApi} table={table} column="folder" style={styles.th}>Folder</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="state" style={styles.th}>State</SortTh>
                  {scans && <SortTh coreApi={coreApi} table={table} column="scan" style={styles.th}>Scan</SortTh>}
                  {scans && <SortTh coreApi={coreApi} table={table} column="scanned" label="last scan" style={styles.th}>Last scan</SortTh>}
                  <SortTh coreApi={coreApi} table={table} column="by" label="added by" style={styles.th}>Added by</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="added" style={styles.th}>Added</SortTh>
                  {canManage && <th style={styles.th} />}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(f => (
                  <tr key={f.id}>
                    <td style={styles.td}><span style={styles.path}>{f.path}</span></td>
                    <td style={f.away ? { ...styles.td, color: '#856404' } : styles.td}>{f.state}</td>
                    {scans && <td style={{ ...styles.td, minWidth: '160px' }}><ScanCell folder={f} /></td>}
                    {scans && <td style={styles.td}>{f.scanFinishedAt ? formatWhen(f.scanFinishedAt) : (f.scanState === 'never' ? 'Never' : '—')}</td>}
                    <td style={styles.td}>{f.addedByName || ''}</td>
                    <td style={styles.td}>{f.addedAt ? formatWhen(f.addedAt) : ''}</td>
                    {canManage && (
                      <td style={styles.td}>
                        {!f.fixed && removing !== f.id && (
                          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}>
                            {scans && (
                              <button type="button" style={styles.smallButton} onClick={() => rescan(f)}
                                disabled={working || !!f.away || f.scanState === 'never' || rescanWaiting(f)}
                                title={f.scanState === 'never' ? 'A folder never scanned is waiting already.'
                                  : 'Asks the scanner to scan this folder again.'}>
                                Rescan
                              </button>
                            )}
                            <button type="button" style={styles.smallButton} onClick={() => setRemoving(f.id)}>
                              Remove folder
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
            <strong>{asked.path}</strong>: {removeNote}
            <div style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button type="button" style={styles.smallButton} disabled={working} onClick={() => remove(asked)}>
                Remove from the list
              </button>
              <button type="button" style={styles.smallButton} onClick={() => setRemoving(null)}>Keep it</button>
            </div>
          </div>
        )}
        {canManage && (
          <form onSubmit={add} style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            <input ref={input} type="text" aria-label="Folder to add" placeholder="Full path of a folder" value={typed}
              onChange={e => setTyped(e.target.value)} spellCheck="false"
              style={{ ...styles.input, flex: '1 1 260px', fontFamily: 'monospace' }} />
            <button type="submit" style={styles.button} disabled={working}>Add folder</button>
          </form>
        )}
        {canManage && noPlace && (
          <p style={styles.hint}>No place is allowed yet: allow one under “Allowed places” first.</p>
        )}
        {!canManage && (
          <p style={styles.hint}>
            Adding and removing folders needs the permission “{MANAGE_PAGE[tab]}” (Setup → Preferences → Access).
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

export default FoldersPanel;
