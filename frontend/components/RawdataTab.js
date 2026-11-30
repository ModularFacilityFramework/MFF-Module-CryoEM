// The Raw data tab: the dataset folders under the data folders, and the record
// of every file in those that have been scanned. These are the facility's discs,
// so the MFF project tabs do not filter it. MFF does not scan: a scanner outside
// it records names, sizes and dates, and this tab shows them.
//
// Who may use it is core's page access ("rawdata" to see, "rawdata_manage" to
// change things, "cryosparc_export" to export a dataset to cryoSPARC):
// Dashboard.js shows the tab and the backend checks every call.
import React from 'react';
import FoldersPanel from './FoldersPanel';
import RawdataDatasets from './RawdataDatasets';
import RawdataBrowser from './RawdataBrowser';
import RawdataSearch from './RawdataSearch';
import RawdataExport from './RawdataExport';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { useRawdata } from '../rawdataFeed';
import { formatNumber, styles } from '../cryosparcFormat';
import { datesInText } from '../dates';

const VIEWS = [{ key: 'datasets', label: 'Datasets' }, { key: 'search', label: 'Search files' }];
const NONE = [];
const isOpen = v => v === null || (typeof v === 'object' && Number.isInteger(v.datasetId) &&
  (v.dirId === null || Number.isInteger(v.dirId)));
// the unsent export choices of the datasets last worked on, newest first
const KEPT_DRAFTS = 10;
const EMPTY_DRAFT = { candidate: null, gain: null, gainFolder: null, parent: null, checkId: null, form: null };
const TEXTS = ['candidate', 'gain', 'parent', 'checkId'];
// form: what the person changed in the export form. Drafts saved before there was
// one have no such key
const isForm = v => v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v) &&
  ['import', 'motion', 'ctf', 'curate'].every(part => v[part] === undefined || (!!v[part] && typeof v[part] === 'object')) &&
  (v.share === undefined || Array.isArray(v.share)));
const isDrafts = v => Array.isArray(v) && v.every(d => d && typeof d === 'object' && Number.isInteger(d.id) &&
  TEXTS.every(k => d[k] === null || typeof d[k] === 'string') && isForm(d.form) &&
  // drafts saved before a gain could come from another folder have no such key
  (d.gainFolder === undefined || d.gainFolder === null || typeof d.gainFolder === 'string'));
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

function RawdataTab({ coreApi, canManage, canExport }) {
  const { data, problem, reload } = useRawdata(coreApi.api);
  const [view, setView] = usePageState(coreApi, 'rawdata.view', 'datasets', VIEWS.map(v => v.key));
  const [open, setOpen] = usePageState(coreApi, 'rawdata.open', null, isOpen);
  const [exportId, setExportId] = usePageState(coreApi, 'rawdata.export.open', null,
    v => v === null || Number.isInteger(v));
  const [drafts, setDrafts] = usePageState(coreApi, 'rawdata.export.drafts', NONE, isDrafts);

  if (!data) {
    return problem ? <div style={styles.error} role="alert">{problem}</div> : <div style={styles.hint}>Loading…</div>;
  }

  const openDataset = (datasetId, dirId) => {
    setOpen({ datasetId, dirId });
    setView('datasets');
  };
  const patchDraft = id => changes => setDrafts(before => {
    const old = before.find(d => d.id === id) || { id, ...EMPTY_DRAFT };
    return [{ ...old, ...changes }, ...before.filter(d => d.id !== id)].slice(0, KEPT_DRAFTS);
  });
  // the pop-up of a dataset that is not listed any more stays shut
  const exported = canExport && exportId !== null && data.datasets.find(d => d.id === exportId);
  // a remembered dataset that is not listed any more shows the list
  const opened = open && data.datasets.find(d => d.id === open.datasetId);
  return (
    <div>
      <div style={styles.toolbar}>
        {VIEWS.map(v => (
          <button key={v.key} type="button" aria-pressed={view === v.key} style={viewStyle(view === v.key)}
            onClick={() => setView(v.key)}>{v.label}</button>
        ))}
      </div>
      <p style={{ ...styles.hint, marginTop: 0 }}>
        MFF does not scan raw data. Adding a folder or pressing Rescan asks Nucleo to run CREMP&apos;s scan, which
        records what is in the folder; this tab shows the scan job and what has been recorded.
      </p>
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {data.scans.problem && (
        <div style={styles.warn}>
          {data.scans.ready ? 'Not every scan job could be looked up.' : 'Scan jobs cannot be used.'} {datesInText(data.scans.problem)}
        </div>
      )}
      {data.folders.filter(f => f.away).map(f => (
        <div key={f.id} style={styles.warn}>{f.path} is not available: {f.away}. Nothing in it is judged.</div>
      ))}
      {!(view === 'datasets' && opened) && (
        <FoldersPanel coreApi={coreApi} tab="rawdata" title="Data folders" added={data.folders || NONE} scans={data.scans}
          canManage={canManage} reload={reload}
          removeNote={'Its datasets leave the list, and a scan job still under way is cancelled. What has been ' +
            'recorded and typed about them is kept, and comes back if the folder is added again. Nothing on disc ' +
            'is changed.'} />
      )}
      {view === 'search' && <RawdataSearch coreApi={coreApi} data={data} onOpen={openDataset} />}
      {exported && (
        <RawdataExport key={exported.id} coreApi={coreApi} dataset={exported}
          draft={drafts.find(d => d.id === exported.id) || EMPTY_DRAFT} patch={patchDraft(exported.id)}
          onClose={() => setExportId(null)} onChanged={reload} />
      )}
      {view === 'datasets' && opened && (
        <RawdataBrowser coreApi={coreApi} kinds={data.kinds} dataset={opened} dirId={open.dirId}
          onOpen={openDataset} onBack={() => setOpen(null)} />
      )}
      {view === 'datasets' && !opened && (
        <>
          <RawdataDatasets coreApi={coreApi} data={data} canManage={canManage} onOpen={openDataset}
            onExport={canExport ? setExportId : null} reload={reload} />
          <Unrecognised coreApi={coreApi} extensions={data.unknownExtensions} />
        </>
      )}
    </div>
  );
}

export default RawdataTab;
