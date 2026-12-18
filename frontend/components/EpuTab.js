// The EPU tab, like the other two: "Add folder", and a scan (CREMP's, asked for
// through Nucleo) documents what is in each folder. The app assumes no places and
// no layout; it shows the sessions the scan found, what state each is in
// (arrived, imported, copied, in Raw data), and the buttons that ask CREMP,
// through Nucleo, to import and copy them as the signed-in user.
// Who may use it is core's page access ("epu" to see, "epu_run" to press the
// buttons): Dashboard.js shows the tab and the backend checks every call.
// Past events of the old CREMP are shown for the folders they match; reading
// them in is a button that takes a small JSON file.
import React, { useRef, useState } from 'react';
import FoldersPanel from './FoldersPanel';
import EpuCopy from './EpuCopy';
import { useEpu } from '../epuFeed';
import { useListSearch, hasWords } from '../listSearch';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber } from '../cryosparcFormat';
import { FOLDER_STATES, stateChip, recordLine, recordDetail, latestOf, copyableImport, runningJob } from '../epuFormat';
import { datesInText } from '../dates';

const NONE = [];
const VIEWS = [{ key: 'folders', label: 'Incoming folders' }, { key: 'past', label: 'Other past events' }];
const KEPT_DRAFTS = 10;
const isDrafts = v => Array.isArray(v) && v.every(d => d && typeof d === 'object' && typeof d.path === 'string' &&
  (d.place === undefined || typeof d.place === 'string') && (d.name === undefined || typeof d.name === 'string') &&
  (d.atlases === undefined || Array.isArray(d.atlases)) && (d.collections === undefined || Array.isArray(d.collections)));

const COLUMNS = {
  folder: { value: f => f.name, type: 'text' },
  place: { value: f => f.folder, type: 'text' },
  arrived: { value: f => f.newestAt, type: 'date' },
  files: { value: f => f.files, type: 'number' },
  size: { value: f => f.bytes, type: 'number' },
  state: { value: f => f.label, type: 'text' },
  import: { value: f => { const r = latestOf(f, 'import'); return r ? (r.endedAt || r.at) : null; }, type: 'date' },
  copy: { value: f => { const r = latestOf(f, 'copy'); return r ? (r.endedAt || r.at) : null; }, type: 'date' }
};
const PAST_COLUMNS = {
  kind: { value: r => r.kind, type: 'text' },
  folder: { value: r => r.sourcePath || '', type: 'text' },
  state: { value: r => r.state, type: 'text' },
  when: { value: r => r.endedAt || r.startedAt || r.at, type: 'date' }
};

function RecordCell({ coreApi, record }) {
  if (!record) return <span style={{ color: 'var(--ink-muted)' }}>—</span>;
  const detail = recordDetail(record);
  return (
    <>
      <div>{recordLine(record, coreApi.dates)}</div>
      {detail && <div className="mff-hint" style={{ overflowWrap: 'anywhere' }}>{detail}</div>}
    </>
  );
}

// the old CREMP's events, from a file
function HistoryReader({ coreApi, reload }) {
  const input = useRef(null);
  const [message, setMessage] = useState(null);
  const [working, setWorking] = useState(false);
  const read = async file => {
    if (!file) return;
    setWorking(true);
    setMessage(null);
    try {
      const body = JSON.parse(await file.text());
      const res = await coreApi.api.post('/cryoem/epu/history', body, { timeout: 2 * 60 * 1000 });
      setMessage({ text: `${res.data.read} events were read in${res.data.skipped ? `, ${res.data.skipped} could not be used` : ''}.` });
      reload();
    } catch (err) {
      setMessage({ bad: true, text: err instanceof SyntaxError ? 'That file is not JSON.' : errorText(err) });
    } finally {
      setWorking(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div style={{ marginTop: '8px' }}>
      <input ref={input} type="file" accept="application/json,.json" style={{ display: 'none' }}
        onChange={e => read(e.target.files && e.target.files[0])} />
      <button type="button" className="mff-btn mff-btn-small" disabled={working} onClick={() => input.current && input.current.click()}>
        Read in old CREMP events…
      </button>
      {message && <div className={message.bad ? 'mff-error' : 'mff-note'} style={{ marginTop: '6px' }} role={message.bad ? 'alert' : 'status'}>{message.text}</div>}
    </div>
  );
}

function PastEvents({ coreApi, past }) {
  const { words, box } = useListSearch(coreApi, 'cryoem.epu.pastSearch', 'Search folder, kind, state…', 'Search the past events');
  const found = past.filter(r => hasWords(words, r.kind, r.sourcePath, r.state));
  const table = coreApi.useSortedRows(found, PAST_COLUMNS, { rememberAs: 'cryoem.epu.past', defaultSort: null });
  if (!past.length) return <p className="mff-hint">No past event is left without a folder.</p>;
  return (
    <>
    <div className="mff-toolbar">{box}</div>
    {!found.length && <p className="mff-hint">No past event matches the search.</p>}
    <div className="mff-table-wrap">
      <table className="mff-table">
        <thead>
          <tr>
            <coreApi.ui.SortHeader table={table} column="kind">Kind</coreApi.ui.SortHeader>
            <coreApi.ui.SortHeader table={table} column="folder">Source folder</coreApi.ui.SortHeader>
            <coreApi.ui.SortHeader table={table} column="state">State</coreApi.ui.SortHeader>
            <coreApi.ui.SortHeader table={table} column="when">When</coreApi.ui.SortHeader>
            <th>Detail</th>
          </tr>
        </thead>
        <tbody>
          {table.rows.map(r => (
            <tr key={`${r.origin}${r.id}`}>
              <td>{r.kind === 'import' ? 'Import' : 'Copy'}</td>
              <td><span className="mff-mono mff-meta">{r.sourcePath}</span>{r.destPath && <div className="mff-mono mff-meta">→ {r.destPath}</div>}</td>
              <td>{recordLine(r, coreApi.dates)}</td>
              <td>{coreApi.dates.formatDateTime(r.endedAt || r.startedAt || r.at)}</td>
              <td>{recordDetail(r)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    </>
  );
}

//   canRun        epu_run: places, buttons, reading in the old events
//   onOpenDataset(id)   opens a dataset in the Raw data tab (Dashboard.js)
function EpuTab({ coreApi, canRun, onOpenDataset }) {
  const { data, problem, reload } = useEpu(coreApi.api);
  const [view, setView] = coreApi.usePageState('cryoem.epu.view', 'folders', VIEWS.map(v => v.key));
  const [search, setSearch] = coreApi.usePageState('cryoem.epu.search', '', v => typeof v === 'string');
  const [stateFilter, setStateFilter] = coreApi.usePageState('cryoem.epu.filter.state', 'all',
    v => v === 'all' || FOLDER_STATES.some(s => s.key === v));
  const [placeFilter, setPlaceFilter] = coreApi.usePageState('cryoem.epu.filter.place', 'all', v => typeof v === 'string');
  const [copying, setCopying] = coreApi.usePageState('cryoem.epu.copy.open', null, v => v === null || typeof v === 'string');
  const [drafts, setDrafts] = coreApi.usePageState('cryoem.epu.copy.drafts', NONE, isDrafts);
  const [message, setMessage] = useState(null);
  const [working, setWorking] = useState(false);

  const folders = data ? data.folders : NONE;
  const needle = search.trim().toLowerCase();
  const shown = folders.filter(f => (stateFilter === 'all' || f.state === stateFilter) &&
    (placeFilter === 'all' || f.folder === placeFilter) && (!needle || f.name.toLowerCase().includes(needle)));
  const table = coreApi.useSortedRows(shown, COLUMNS, { rememberAs: 'cryoem.epu.folders', defaultSort: null });

  if (!data) {
    return problem ? <div className="mff-error" role="alert">{problem}</div> : <div className="mff-hint">Loading…</div>;
  }

  const patchDraft = path => changes => setDrafts(before => {
    const old = before.find(d => d.path === path) || { path };
    return [{ ...old, ...changes }, ...before.filter(d => d.path !== path)].slice(0, KEPT_DRAFTS);
  });

  const post = (url, body, done) => {
    setWorking(true);
    setMessage(null);
    coreApi.api.post(url, body, { timeout: 2 * 60 * 1000 })
      .then(done)
      .catch(err => setMessage({ bad: true, text: errorText(err) }))
      .finally(() => { setWorking(false); reload(); });
  };
  const importFolder = f => post('/cryoem/epu/import', { path: f.path }, res => setMessage({
    text: res.data.alreadyRunning ? `An import of ${f.name} is under way already.` : `The import of ${f.name} was asked for.`
  }));
  const cancel = (job) => post(`/cryoem/epu/jobs/${job.id}/cancel`, {}, res => setMessage({
    text: res.data.cancelled ? 'The job is being cancelled.' : 'The job had finished already.'
  }));
  const copied = f => {
    setCopying(null);
    setDrafts(before => before.filter(d => d.path !== f.path));
    setMessage({ text: `The copy of ${f.name} was asked for.` });
    reload();
  };

  const open = copying && folders.find(f => f.path === copying);
  const source = open && copyableImport(open);
  const cannotWhy = data.nucleo.ready ? '' : data.nucleo.problem;

  return (
    <div>
      <div className="mff-toolbar">
        <div className="mff-tabs mff-subtabs" role="tablist">
          {VIEWS.map(v => (
            <button key={v.key} type="button" role="tab" className="mff-tab" aria-selected={view === v.key}
              onClick={() => setView(v.key)}>{v.label}</button>
          ))}
        </div>
      </div>
      {problem && <div className="mff-error" role="alert">{problem}</div>}
      {data.nucleo.problem && <div className="mff-warning">{datesInText(data.nucleo.problem)}</div>}
      {data.scans.problem && (
        <div className="mff-warning">
          {data.scans.ready ? 'Not every scan job could be looked up.' : 'Scan jobs cannot be used.'} {datesInText(data.scans.problem)}
        </div>
      )}
      {data.places.filter(p => p.away).map(p => <div key={p.id} className="mff-warning">{p.path} is not available: {p.away}.</div>)}
      <FoldersPanel coreApi={coreApi} tab="epu" title="Folders" added={data.places} scans={data.scans}
        canManage={canRun} reload={reload} />
      {message && <div className={message.bad ? 'mff-error' : 'mff-note'} role={message.bad ? 'alert' : 'status'}>{message.text}</div>}
      {view === 'folders' && (
        <>
          <div className="mff-toolbar">
            <input className="mff-input" style={{ width: '220px' }} placeholder="Search folders" value={search}
              onChange={e => setSearch(e.target.value)} aria-label="Search folders" />
            <select className="mff-input" value={stateFilter} onChange={e => setStateFilter(e.target.value)} aria-label="State">
              <option value="all">Every state</option>
              {FOLDER_STATES.map(s => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
            <select className="mff-input" value={placeFilter} onChange={e => setPlaceFilter(e.target.value)} aria-label="Place">
              <option value="all">Every folder</option>
              {data.places.map(p => <option key={p.id} value={p.path}>{p.path}</option>)}
            </select>
            <span className="mff-hint">{shown.length} of {folders.length} sessions</span>
          </div>
          {open && source && (
            <EpuCopy key={open.path} coreApi={coreApi} folder={open} source={source} destinations={data.destinations}
              draft={drafts.find(d => d.path === open.path) || {}} patch={patchDraft(open.path)}
              onClose={() => setCopying(null)} onAsked={copied} />
          )}
          {folders.length === 0 ? (
            <p className="mff-hint">{data.places.length ? 'The scan has found nothing in the folders yet.' : 'Add a folder: its scan then lists what is in it.'}</p>
          ) : (
            <div className="mff-table-wrap">
              <table className="mff-table">
                <thead>
                  <tr>
                    <coreApi.ui.SortHeader table={table} column="folder">Folder</coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="arrived" label="newest file">Newest file</coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="files">Files</coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="size">Size</coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="state" label="State"><coreApi.ui.HelpTip module="cryoem" tab="epu" tipKey="state">State</coreApi.ui.HelpTip></coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="import">Import</coreApi.ui.SortHeader>
                    <coreApi.ui.SortHeader table={table} column="copy">Copy</coreApi.ui.SortHeader>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map(f => {
                    const job = runningJob(f);
                    const next = copyableImport(f);
                    return (
                      <tr key={f.key}>
                        <td>{f.name}{!f.isEpu && <span className="mff-hint"> (not recognised as an EPU session)</span>}
                          <div className="mff-mono mff-meta">{f.path}</div></td>
                        <td>{coreApi.dates.formatDateTime(f.newestAt)}</td>
                        <td className="mff-num">{formatNumber(f.files)}</td>
                        <td className="mff-num">{f.bytes === null ? '' : formatBytes(f.bytes)}</td>
                        <td><span className={stateChip(f.state)}>{f.label}</span></td>
                        <td style={{ minWidth: '200px' }}><RecordCell coreApi={coreApi} record={latestOf(f, 'import')} /></td>
                        <td style={{ minWidth: '200px' }}><RecordCell coreApi={coreApi} record={latestOf(f, 'copy')} /></td>
                        <td>
                          <span style={{ display: 'inline-flex', flexWrap: 'wrap', gap: '6px' }}>
                            {canRun && !job && (
                              <button type="button" className="mff-btn mff-btn-small" disabled={working || !!cannotWhy} title={cannotWhy}
                                onClick={() => importFolder(f)}>Import from EPU</button>
                            )}
                            {canRun && !job && next && (
                              <button type="button" className="mff-btn mff-btn-small" disabled={!!cannotWhy} title={cannotWhy}
                                onClick={() => setCopying(f.path)}>Copy from EPU…</button>
                            )}
                            {canRun && job && (
                              <button type="button" className="mff-btn mff-btn-small" disabled={working} onClick={() => cancel(job)}>Cancel</button>
                            )}
                            {f.datasetId && onOpenDataset && (
                              <button type="button" className="mff-btn mff-btn-small" onClick={() => onOpenDataset(f.datasetId)}>Open in Raw data</button>
                            )}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      {view === 'past' && <PastEvents coreApi={coreApi} past={data.past} />}
      {canRun && <HistoryReader coreApi={coreApi} reload={reload} />}
    </div>
  );
}

export default EpuTab;
