// The folders a tab looks in, with "Add folder" and "Remove folder", for the
// cryoSPARC and Raw data tabs. "Add folder" opens core's browser of the
// server's folders under /home; the server decides what may be added. Removing a
// folder only takes it off MFF's list. Only the list opens and closes: the
// button that adds a folder, and anything wrong with the settings, always show.
// Whether the list and the browser are open is page state (core remembers where
// in the browser one was). On the
// Raw data tab the list also shows what the scanner says of each folder and its
// Nucleo job; adding a folder and "Rescan" ask for a scan. MFF itself scans
// nothing.
import React, { useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatWhen, styles } from '../cryosparcFormat';
import { folderScan, jobLine, jobUnderWay, addedMessage } from '../rawdataFormat';
import { datesInText } from '../dates';
import { Help, Tip } from '../help';

const NONE = [];
const PICK_TITLE = {
  cryosparc: 'Choose a folder to search for projects', rawdata: 'Choose a data folder',
  epu: 'Choose a place where EPU sessions arrive'
};
// the permission (module.manifest.json "pages") that adding a folder needs
// the section about these folders on each tab's help page
const HELP_ANCHOR = { epu: 'epu-setup', rawdata: 'data-folders', cryosparc: 'cryosparc-manage' };

const MANAGE_PAGE = { cryosparc: 'cryoSPARC: manage', rawdata: 'Raw data: manage', epu: 'EPU import: run' };
const COLUMNS = {
  folder: { value: f => f.path, type: 'text' },
  by: { value: f => f.addedByName || '', type: 'text' },
  added: { value: f => f.addedAt, type: 'date' },
  state: { value: f => f.state, type: 'text' },
  scan: { value: f => folderScan(f.scanState).label, type: 'text' },
  scanned: { value: f => f.scanFinishedAt, type: 'date' }
};

// the scanner's account of one folder, and its Nucleo job
function ScanCell({ folder }) {
  const { label, color } = folderScan(folder.scanState);
  const job = jobLine(folder);
  return (
    <>
      <span style={{ color }}>{label}</span>
      {folder.scanState === 'running' && folder.scanStartedAt
        ? <span style={styles.hint}> since {formatWhen(folder.scanStartedAt)}</span> : null}
      {folder.scanError ? <div style={{ color, overflowWrap: 'anywhere' }}>{datesInText(folder.scanError)}</div> : null}
      {job ? <div style={{ color: job.color, overflowWrap: 'anywhere' }}>{job.text}</div> : null}
    </>
  );
}

//   tab         'cryosparc' | 'rawdata': names the page state and the routes
//   added       [{ id, path, away, addedByName, addedAt }]
//   scans       the Raw data tab: { ready, problem }, whether scan jobs can be
//               sent and looked up. Shows the scanner's account and "Rescan"
function FoldersPanel({ coreApi, tab, title, added = NONE, canManage, reload, scans = null }) {
  const [open, setOpen] = usePageState(coreApi, `${tab}.folders.open`, null, v => v === null || typeof v === 'boolean');
  const [picking, setPicking] = usePageState(coreApi, `${tab}.folders.picking`, false, [true, false]);
  const [message, setMessage] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [working, setWorking] = useState(false);
  const Picker = coreApi.ui && coreApi.ui.ServerFolderPicker;

  const rows = added.map(f => ({ ...f, state: f.away ? `Not available: ${f.away}` : 'Added here' }));
  const table = useTableSort(coreApi, rows, COLUMNS, `cryoem.${tab}.folders`);
  const asked = added.find(f => f.id === removing);
  // until the user chooses: open while none is added, and always
  // where the list tells how the scans went
  const shown = open === null ? !!scans || rows.length === 0 : open;

  const send = (url, body, done) => {
    setWorking(true);
    setMessage(null);
    coreApi.api.post(url, body, { timeout: 2 * 60 * 1000 })
      .then(done)
      .catch(err => setMessage({ bad: true, text: errorText(err) }))
      .finally(() => { setWorking(false); reload(); });
  };

  const browse = () => {
    setMessage(null);
    setPicking(true);
  };

  // a refusal rejects, and the browser shows it and stays open
  const choose = path => coreApi.api.post(`/cryoem/${tab}/folders`, { path }, { timeout: 2 * 60 * 1000 })
    .then(res => {
      setPicking(false);
      // once the list is not empty the panel would close by itself
      setOpen(true);
      setMessage(addedMessage(res.data, !scans || scans.ready));
      reload();
    })
    .catch(err => {
      const refused = new Error(errorText(err));
      refused.response = err.response;
      throw refused;
    });

  const rescanned = (folder, { alreadyRunning, job }) => {
    if (!alreadyRunning) return `A scan of ${folder.path} was asked for.`;
    if (job && job.state === 'queued') return `${folder.path} has a scan job waiting already.`;
    return `${folder.path} has a scan job under way already.`;
  };
  const rescan = folder => {
    send(`/cryoem/${tab}/folders/${folder.id}/rescan`, {}, res => setMessage({ text: rescanned(folder, res.data.scan) }));
    // the datasets wait from before Nucleo answers, which can take a while
    setTimeout(reload, 1500);
  };

  const remove = folder => send(`/cryoem/${tab}/folders/${folder.id}/remove`, {}, res => {
    setRemoving(null);
    const done = `${folder.path} is off the list.`;
    const { scan } = res.data;
    if (scan && scan.problem) {
      setMessage({ bad: true, text: `${done} Its scan job could not be cancelled. ${datesInText(scan.problem)}` });
    } else setMessage({ text: scan && scan.cancelled ? `${done} Its scan job is being cancelled.` : done });
  });

  // why "Rescan" is off for a folder, or what it does
  const rescanTitle = f => {
    if (!scans.ready) return datesInText(scans.problem);
    if (jobUnderWay(f.job) && !f.job.stale) return 'A scan job is under way.';
    return '';
  };

  return (
    <div style={styles.section} data-folders={tab}>
      <button type="button" aria-expanded={shown} onClick={() => setOpen(!shown)}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}>
        {shown ? '▾' : '▸'} {title} ({rows.length})
      </button>{' '}
      <Help coreApi={coreApi} page={tab} anchor={HELP_ANCHOR[tab]} label={title} />
      <div style={{ marginTop: '8px' }}>
        {shown && rows.length > 0 && (
          <div style={styles.scroll}>
            <table style={styles.table}>
              <thead>
                <tr>
                  <SortTh coreApi={coreApi} table={table} column="folder" style={styles.th}>Folder</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="state" style={styles.th}>State</SortTh>
                  {scans && <SortTh coreApi={coreApi} table={table} column="scan" style={styles.th}>Scan</SortTh>}
                  {scans && <SortTh coreApi={coreApi} table={table} column="scanned" label="last scan" style={styles.th}>
                    {tab === 'rawdata' ? <Tip coreApi={coreApi} tab="rawdata" tipKey="rescan">Last scan</Tip> : 'Last scan'}
                  </SortTh>}
                  <SortTh coreApi={coreApi} table={table} column="by" label="added by" style={styles.th}>Added by</SortTh>
                  <SortTh coreApi={coreApi} table={table} column="added" style={styles.th}>Added</SortTh>
                  {canManage && <th style={styles.th} />}
                </tr>
              </thead>
              <tbody>
                {table.rows.map(f => (
                  <tr key={f.id}>
                    <td style={styles.td}><span style={styles.path}>{f.path}</span></td>
                    <td style={f.away ? { ...styles.td, color: 'var(--ink)' } : styles.td}>{f.state}</td>
                    {scans && <td style={{ ...styles.td, minWidth: '160px' }}><ScanCell folder={f} /></td>}
                    {scans && <td style={styles.td}>{f.scanFinishedAt ? formatWhen(f.scanFinishedAt) : (f.scanState === 'never' ? 'Never' : '—')}</td>}
                    <td style={styles.td}>{f.addedByName || ''}</td>
                    <td style={styles.td}>{f.addedAt ? formatWhen(f.addedAt) : ''}</td>
                    {canManage && (
                      <td style={styles.td}>
                        {removing !== f.id && (
                          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}>
                            {scans && (
                              <button type="button" style={styles.smallButton} onClick={() => rescan(f)}
                                disabled={working || !!f.away || !scans.ready || (jobUnderWay(f.job) && !f.job.stale)}
                                title={rescanTitle(f)}>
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
            Remove <strong>{asked.path}</strong>?
            <div style={{ marginTop: '6px', display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              <button type="button" style={styles.smallButton} disabled={working} onClick={() => remove(asked)}>
                Remove from the list
              </button>
              <button type="button" style={styles.smallButton} onClick={() => setRemoving(null)}>Keep it</button>
            </div>
          </div>
        )}
        {canManage && (
          <div style={{ marginTop: '8px' }}>
            <button type="button" style={styles.button} disabled={working || !Picker} onClick={browse}>Add folder</button>
            {!Picker && <p style={styles.hint}>Choosing a folder needs MFF-core 0.1.244 or later.</p>}
          </div>
        )}
        {canManage && Picker && picking && (
          <Picker endpoint="/cryoem/server-folders" rememberAs={`cryoem.${tab}.addFolder`}
            title={PICK_TITLE[tab]}
            chooseLabel="Add this folder" onChoose={choose} onCancel={() => setPicking(false)} />
        )}
        {!canManage && (
          <p style={styles.hint}>
            Adding and removing folders needs the permission “{MANAGE_PAGE[tab]}”.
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
