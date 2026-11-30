// The Raw data tab: the dataset folders under the data folders, and the record
// of every file in those that have been scanned. These are the facility's discs,
// so the MFF project tabs do not filter it. Scanning only reads names, sizes and
// dates.
//
// Who may use it is core's page access ("rawdata" to see, "rawdata_manage" to
// change things): Dashboard.js shows the tab and the backend checks every call.
import React, { useState } from 'react';
import FoldersPanel from './FoldersPanel';
import PlacesPanel from './PlacesPanel';
import RawdataDatasets from './RawdataDatasets';
import RawdataBrowser from './RawdataBrowser';
import RawdataSearch from './RawdataSearch';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { useRawdata } from '../rawdataFeed';
import { errorText } from '../cryosparcFeed';
import { formatNumber, formatWhen, styles } from '../cryosparcFormat';

const VIEWS = [{ key: 'datasets', label: 'Datasets' }, { key: 'search', label: 'Search files' }];
const NONE = [];
const isOpen = v => v === null || (typeof v === 'object' && Number.isInteger(v.datasetId) &&
  (v.dirId === null || Number.isInteger(v.dirId)));
const EXT_COLUMNS = {
  ext: { value: e => e.ext, type: 'text' },
  files: { value: e => e.files, type: 'number' }
};

const viewStyle = active => ({
  ...styles.smallButton, fontSize: '13px', padding: '5px 16px',
  ...(active ? { backgroundColor: '#007bff', border: '1px solid #007bff', color: 'white' } : {})
});

// where a rule for a kind of file may be missing
function Unrecognised({ coreApi, extensions }) {
  const [open, setOpen] = usePageState(coreApi, 'rawdata.unknown.open', false, [true, false]);
  const table = useTableSort(coreApi, extensions, EXT_COLUMNS, 'cryoem.rawdata.unknown');
  if (!extensions.length) return null;
  return (
    <div style={{ ...styles.section, marginTop: '16px' }}>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}
        style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold' }}>
        {open ? '▾' : '▸'} Commonest unrecognised extensions
      </button>
      {open && (
        <table style={{ ...styles.table, maxWidth: '360px', marginTop: '8px' }}>
          <thead>
            <tr>
              <SortTh coreApi={coreApi} table={table} column="ext" label="Extension" style={styles.th}>Extension</SortTh>
              <SortTh coreApi={coreApi} table={table} column="files" label="Files of kind Other" style={styles.th}>Files of kind Other</SortTh>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(e => (
              <tr key={e.ext}><td style={styles.td}>{e.ext || '(none)'}</td><td style={styles.number}>{formatNumber(e.files)}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function RawdataTab({ coreApi, canManage, canManagePlaces }) {
  const { data, problem, reload } = useRawdata(coreApi.api);
  const [view, setView] = usePageState(coreApi, 'rawdata.view', 'datasets', VIEWS.map(v => v.key));
  const [open, setOpen] = usePageState(coreApi, 'rawdata.open', null, isOpen);
  const [message, setMessage] = useState(null);

  if (!data) {
    return problem ? <div style={styles.error} role="alert">{problem}</div> : <div style={styles.hint}>Loading…</div>;
  }

  const send = (url, body, done) => coreApi.api.post(url, body, { timeout: 60000 })
    .then(res => setMessage(done ? { text: done(res.data) } : null))
    .catch(err => setMessage({ bad: true, text: errorText(err) }))
    .finally(reload);

  const scan = (ids, mode) => send('/cryoem/rawdata/scan', { ids, mode }, answer => (
    `${formatNumber(answer.queued)} scan(s) asked for.${answer.skipped ? ` ${formatNumber(answer.skipped)} cannot be scanned now.` : ''}`));

  const openDataset = (datasetId, dirId) => {
    setOpen({ datasetId, dirId });
    setView('datasets');
  };
  // a remembered dataset that is not listed any more shows the list
  const opened = open && data.datasets.find(d => d.id === open.datasetId);
  const { scan: scans, nightly } = data;
  const busy = scans.running + scans.waiting;

  return (
    <div>
      <div style={styles.toolbar}>
        {VIEWS.map(v => (
          <button key={v.key} type="button" aria-pressed={view === v.key} style={viewStyle(view === v.key)}
            onClick={() => setView(v.key)}>{v.label}</button>
        ))}
        <span style={{ flex: 1 }} />
        <span role="status" style={styles.hint}>
          {scans.finding ? 'Looking for dataset folders… ' : ''}
          {busy ? `Scanning: ${scans.running} now, ${scans.waiting} waiting.` : ''}
        </span>
        {canManage && busy > 0 && (
          <button type="button" style={styles.smallButton}
            onClick={() => send('/cryoem/rawdata/stop', {}, answer => `${answer.stopped} scan(s) stopped.`)}>
            Stop scans
          </button>
        )}
        {canManage && (
          <button type="button" style={styles.smallButton} disabled={scans.finding || !data.folders.length}
            onClick={() => send('/cryoem/rawdata/find', {})} title="Lists the data folders and their year folders. No file is read.">
            Find datasets
          </button>
        )}
      </div>
      {message && <div style={message.bad ? styles.error : styles.info} role={message.bad ? 'alert' : 'status'}>{message.text}</div>}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {data.folders.filter(f => f.away).map(f => (
        <div key={f.id} style={styles.warn}>{f.path} is not available: {f.away}. Nothing in it is judged or scanned.</div>
      ))}
      {data.folders.filter(f => f.listProblem && !f.away).map(f => (
        <div key={f.id} style={styles.warn}>{f.listProblem}</div>
      ))}
      {scans.stuckServers.map(server => (
        <div key={server} style={styles.warn}>A disc of {server} is not answering. It gets no more work until it does.</div>
      ))}
      {!(view === 'datasets' && opened) && (
        <>
          <PlacesPanel coreApi={coreApi} tab="rawdata" kind="allowed" lists={data.places} folders={data.folders}
            canManage={canManagePlaces} canAdd={canManage} reload={reload} />
          <FoldersPanel coreApi={coreApi} tab="rawdata" title="Data folders" added={data.folders || NONE}
            noPlace={!!data.places && !data.places.allowed.length}
            problems={data.setup.problems} canManage={canManage} reload={reload}
            removeNote={'Its datasets leave the list. What has been recorded and typed about them is kept, and comes ' +
              'back if the folder is added again. Nothing on disc is changed.'} />
          <PlacesPanel coreApi={coreApi} tab="rawdata" kind="excluded" lists={data.places}
            canManage={canManagePlaces} canAdd={canManage} reload={reload} />
          <div style={{ fontSize: '12px', marginBottom: '12px' }}>
            <label style={{ display: 'inline-flex', gap: '6px', alignItems: 'center' }}>
              <input type="checkbox" checked={!!nightly.on} disabled={!canManage}
                onChange={e => send('/cryoem/rawdata/nightly', { on: e.target.checked })} />
              Quick refresh of this year&apos;s datasets every night
            </label>
            <span style={{ ...styles.hint, marginLeft: '10px' }}>
              {nightly.lastAt ? `Last started ${formatWhen(nightly.lastAt)}: ${nightly.note}`
                : 'Datasets never scanned are read in full. Switch it on once a first scan has shown how long it takes.'}
            </span>
          </div>
        </>
      )}
      {view === 'search' && <RawdataSearch coreApi={coreApi} data={data} onOpen={openDataset} />}
      {view === 'datasets' && opened && (
        <RawdataBrowser coreApi={coreApi} kinds={data.kinds} dataset={opened} dirId={open.dirId} canManage={canManage}
          onOpen={openDataset} onBack={() => setOpen(null)} onScan={scan} />
      )}
      {view === 'datasets' && !opened && (
        <>
          <RawdataDatasets coreApi={coreApi} data={data} canManage={canManage} onOpen={openDataset} onScan={scan} reload={reload} />
          <Unrecognised coreApi={coreApi} extensions={data.unknownExtensions} />
        </>
      )}
    </div>
  );
}

export default RawdataTab;
