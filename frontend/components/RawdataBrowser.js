// Inside one dataset, a directory at a time: its folders with their totals and
// its files. A directory of up to 20,000 files comes whole and core's sorter
// orders it here; a larger one is sorted, filtered and paged by the server,
// which core's sort headers then steer (their saved choice is sent along).
// Filters, sorts, the page and how much is shown are page state.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber } from '../cryosparcFormat';
import { datesInText } from '../dates';
import {
  datasetName, filterRow, lastScan, scanNote, stateColor, stateLabel
} from '../rawdataFormat';
import FileTable, { Pager, fileColumns } from './RawdataFiles';

const EMPTY = [];
const STEP = 500;
const NO_FILTER = { kind: '', q: '' };
const isFilter = v => !!v && typeof v === 'object' && typeof v.kind === 'string' && typeof v.q === 'string';
const isPlace = v => !!v && typeof v === 'object' && typeof v.sig === 'string' &&
  Number.isInteger(v.offset) && Number.isInteger(v.shown);

const dirColumns = dates => ({
  name: { value: d => d.name, type: 'text' },
  files: { value: d => d.files, type: 'number' },
  size: { value: d => d.bytes, type: 'number' },
  links: { value: d => d.links, type: 'number' },
  changed: { value: d => d.mtime, type: 'date' },
  state: { value: d => dirState(d, dates), type: 'text' }
});

function dirState(d, dates) {
  if (d.goneSince) return `Gone since ${dates.formatDateTime(d.goneSince)}`;
  if (d.state === 'unreadable') return 'Could not be read';
  return d.state === 'new' ? 'Not listed yet' : '';
}

// a value that follows `value` once it has stopped changing
function useSettled(value, ms) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}

function Facts({ coreApi, dataset, kinds }) {
  const totals = kinds.filter(k => dataset.kinds[k.key]);
  return (
    <div style={{ fontSize: '12px', marginBottom: '12px' }}>
      <div>
        {[dataset.place, dataset.sample, coreApi.dates.formatDate(dataset.date), dataset.year].filter(Boolean).join(' · ')}
        {dataset.check ? <span style={{ color: 'var(--ink)' }}> (check the date: {dataset.check})</span> : null}
      </div>
      <div className="mff-mono mff-meta">{dataset.path}</div>
      <div style={{ color: stateColor(dataset.state), marginTop: '4px' }}>
        {stateLabel(dataset.state)}
        {dataset.why ? `: ${dataset.why}. What was recorded before is shown.` : ''}
        {dataset.scannedAt ? `. Last scan ${lastScan(dataset, coreApi.dates)}${
          dataset.scanSeconds === null ? '' : `, took ${formatNumber(dataset.scanSeconds)} s`}.` : ''}
        {scanNote(dataset, coreApi.dates) ? <div data-scan-note>{scanNote(dataset, coreApi.dates)}</div> : null}
      </div>
      {dataset.files !== null && (
        <div style={{ marginTop: '4px' }}>
          {formatNumber(dataset.files)} files, {formatBytes(dataset.bytes)}, {formatNumber(dataset.links)} links,
          {' '}{formatNumber(dataset.dirs)} folders{dataset.goneFiles ? `, ${formatNumber(dataset.goneFiles)} files gone` : ''}.
          {totals.length > 0 && (
            <span className="mff-hint">
              {' '}{totals.map(k => `${k.label} ${formatNumber(dataset.kinds[k.key][0])}` +
                (dataset.kinds[k.key][1] ? ` (${formatBytes(dataset.kinds[k.key][1])})` : '')).join(' · ')}
            </span>
          )}
        </div>
      )}
      {dataset.problems.length > 0 && (
        <div className="mff-warning" style={{ marginTop: '8px' }}>
          {dataset.problems.map(p => <div key={p}>{datesInText(p)}</div>)}
        </div>
      )}
    </div>
  );
}

function RawdataBrowser({ coreApi, kinds, dataset, dirId, onOpen, onBack }) {
  const { api } = coreApi;
  const [filter, setFilter] = coreApi.usePageState('cryoem.rawdata.dirFilter', NO_FILTER, isFilter);
  const [place, setPlace] = coreApi.usePageState('cryoem.rawdata.dirPage', { sig: '', offset: 0, shown: STEP }, isPlace);
  const [answer, setAnswer] = useState(null);
  const [problem, setProblem] = useState('');
  const columns = useMemo(() => fileColumns(kinds), [kinds]);
  // the headers of a very large directory: only their saved choice is used
  const bigTable = coreApi.useSortedRows(EMPTY, columns, { rememberAs: 'cryoem.rawdata.bigfiles', defaultSort: null });
  const dirCols = useMemo(() => dirColumns(coreApi.dates), [coreApi]);
  const subTable = coreApi.useSortedRows((answer && answer.subdirs) || EMPTY, dirCols, { rememberAs: 'cryoem.rawdata.subfolders', defaultSort: null });

  const kind = kinds.some(k => String(k.code) === filter.kind) ? filter.kind : '';
  const name = useSettled(filter.q.trim(), 400);
  const column = bigTable.sort ? bigTable.sort.column : '';
  const direction = bigTable.sort ? bigTable.sort.direction : '';
  const where = `${dataset.id}:${dirId || ''}`;
  const sig = `${where}:${column}:${direction}:${kind}:${name}`;
  const kept = place.sig === sig ? place : { sig, offset: 0, shown: STEP };
  // read again once a scan has changed what is recorded
  const stamp = `${dataset.scannedAt}:${dataset.state}`;

  // what the last answer was for: a whole directory is not fetched again just
  // because a filter or a sort changed
  const had = useRef({ at: '', whole: false });
  useEffect(() => {
    const at = `${where}:${stamp}`;
    if (had.current.at === at && had.current.whole) return undefined;
    let stopped = false;
    const params = { offset: kept.offset };
    if (dirId) params.dir = dirId;
    if (column) Object.assign(params, { sort: column, direction });
    if (kind) params.kind = kind;
    if (name) params.q = name;
    api.get(`/cryoem/rawdata/datasets/${dataset.id}/dir`, { params, timeout: 2 * 60 * 1000 })
      .then(res => {
        if (stopped) return;
        had.current = { at, whole: res.data.mode !== 'paged' };
        setAnswer({ ...res.data, where });
        setProblem('');
        // the folder remembered from before is not recorded any more
        if (res.data.fellBack) onOpen(dataset.id, null);
      })
      .catch(err => {
        if (stopped) return;
        had.current = { at: '', whole: false };
        if (err.response && err.response.status === 404) onBack();
        else setProblem(errorText(err));
      });
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, dataset.id, dirId, stamp, column, direction, kind, name, kept.offset]);

  const current = answer && answer.where === where ? answer : null;
  const whole = !!current && current.mode !== 'paged';
  const words = filter.q.trim().toLowerCase();
  const matching = useMemo(() => {
    if (!whole) return EMPTY;
    return current.files.filter(f => (!kind || String(f.kind) === kind) && (!words || f.name.toLowerCase().includes(words)));
  }, [whole, current, kind, words]);
  const fileTable = coreApi.useSortedRows(matching, columns, { rememberAs: 'cryoem.rawdata.files', defaultSort: null });

  const crumbs = current ? current.crumbs : [];
  const loading = !current && !problem;

  return (
    <div>
      <div className="mff-toolbar" style={filterRow}>
        <button type="button" className="mff-btn mff-btn-small" onClick={onBack}>← All datasets</button>
        <strong style={{ overflowWrap: 'anywhere' }}>{datasetName(dataset)}</strong>
      </div>
      <Facts coreApi={coreApi} dataset={dataset} kinds={kinds} />
      {problem && <div className="mff-error" role="alert">{problem}</div>}
      {loading && <div className="mff-hint">Loading…</div>}
      {current && !current.dir && <div className="mff-hint">This dataset has not been scanned, so no file is recorded yet.</div>}
      {current && current.dir && (
        <>
          <nav aria-label="Folder" style={{ fontSize: '12px', marginBottom: '8px' }}>
            {crumbs.map((c, i) => (
              <React.Fragment key={c.id}>
                {i > 0 && ' / '}
                {i === crumbs.length - 1
                  ? <strong>{c.name || datasetName(dataset)}</strong>
                  : (
                    <button type="button" className="mff-btn mff-btn-link" onClick={() => onOpen(dataset.id, i === 0 ? null : c.id)}>
                      {c.name || datasetName(dataset)}
                    </button>
                  )}
              </React.Fragment>
            ))}
            {current.dir.goneSince ? <span style={{ color: 'var(--danger)' }}> (gone since {coreApi.dates.formatDateTime(current.dir.goneSince)})</span> : null}
          </nav>
          {current.subdirs.length > 0 && (
            <div className="mff-table-wrap" style={{ marginBottom: '14px', maxHeight: '420px', overflowY: 'auto' }}>
              <table className="mff-table" data-subfolders="">
                <thead>
                  <tr>
                    {[['name', 'Folder'], ['files', 'Files'], ['size', 'Size'], ['links', 'Links'], ['changed', 'Date changed'], ['state', '']]
                      .map(([key, label]) => (
                        <coreApi.ui.SortHeader key={key} table={subTable} column={key} label={label || 'State'}>
                          {label || 'State'}
                        </coreApi.ui.SortHeader>
                      ))}
                  </tr>
                </thead>
                <tbody>
                  {subTable.rows.map(d => (
                    <tr key={d.id} style={d.goneSince ? { color: 'var(--ink-muted)' } : undefined}>
                      <td>
                        <button type="button" className="mff-btn mff-btn-link" onClick={() => onOpen(dataset.id, d.id)}>{d.name}/</button>
                      </td>
                      <td className="mff-num">{formatNumber(d.files)}</td>
                      <td className="mff-num">{formatBytes(d.bytes)}</td>
                      <td className="mff-num">{formatNumber(d.links)}</td>
                      <td>{d.mtime ? coreApi.dates.formatDateTime(d.mtime) : ''}</td>
                      <td>{dirState(d, coreApi.dates)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {current.total === 0 && <div className="mff-hint">No file lies directly in this folder.</div>}
          {current.total > 0 && (
            <>
              <div className="mff-toolbar" style={filterRow}>
                <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                  Kind
                  <select value={kind} onChange={e => setFilter({ ...filter, kind: e.target.value })}
                    className="mff-input" style={{ fontSize: '12px', padding: '3px 4px' }}>
                    <option value="">All</option>
                    {kinds.map(k => <option key={k.code} value={String(k.code)}>{k.label}</option>)}
                  </select>
                </label>
                <input type="search" aria-label="Filter files by name" placeholder="File name contains" maxLength={200}
                  value={filter.q} onChange={e => setFilter({ ...filter, q: e.target.value })}
                  className="mff-input" style={{ fontSize: '12px', flex: '1 1 180px' }} />
                {(kind || filter.q) && (
                  <button type="button" className="mff-btn mff-btn-small" onClick={() => setFilter(NO_FILTER)}>Clear filters</button>
                )}
                <span className="mff-hint">
                  {formatNumber(whole ? matching.length : current.matches)} of {formatNumber(current.total)} files
                </span>
              </div>
              {whole ? (
                <>
                  <FileTable coreApi={coreApi} table={fileTable} kinds={kinds} files={fileTable.rows.slice(0, kept.shown)} />
                  {fileTable.rows.length > kept.shown && (
                    <button type="button" className="mff-btn mff-btn-small" style={{ marginTop: '8px' }}
                      onClick={() => setPlace({ ...kept, shown: kept.shown + STEP })}>
                      Show more ({formatNumber(kept.shown)} of {formatNumber(fileTable.rows.length)} shown)
                    </button>
                  )}
                </>
              ) : (
                <>
                  <FileTable coreApi={coreApi} table={bigTable} kinds={kinds} files={current.files} />
                  <Pager offset={current.offset} size={current.pageSize} total={current.matches}
                    onGo={offset => setPlace({ ...kept, offset })} />
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}

export default RawdataBrowser;
