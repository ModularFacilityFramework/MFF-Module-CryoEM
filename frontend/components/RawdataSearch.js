// Search of all recorded files, by name, kind, dataset and year. The server
// finds, sorts and pages them; core's sort headers steer the sorting. What is
// typed, the search made, its sort and its page are page state.
import React, { useEffect, useMemo, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatNumber, styles } from '../cryosparcFormat';
import { datasetName, filterRow, linkButton } from '../rawdataFormat';
import FileTable, { Pager, fileColumns } from './RawdataFiles';

const EMPTY = [];
const BLANK = { q: '', kind: '', dataset: '', year: '' };
const isForm = v => !!v && typeof v === 'object' && Object.keys(BLANK).every(k => typeof v[k] === 'string');
const isMade = v => v === null || isForm(v);
const isPage = v => !!v && typeof v === 'object' && typeof v.sig === 'string' && Number.isInteger(v.offset);
const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

function RawdataSearch({ coreApi, data, onOpen }) {
  const { api } = coreApi;
  const [form, setForm] = usePageState(coreApi, 'rawdata.searchForm', BLANK, isForm);
  const [made, setMade] = usePageState(coreApi, 'rawdata.search', null, isMade);
  const [page, setPage] = usePageState(coreApi, 'rawdata.searchPage', { sig: '', offset: 0 }, isPage);
  const [answer, setAnswer] = useState(null);
  const [problem, setProblem] = useState('');
  const [times, setTimes] = useState(0);
  const columns = useMemo(() => fileColumns(data.kinds), [data.kinds]);
  const table = useTableSort(coreApi, EMPTY, columns, 'cryoem.rawdata.searchResults');

  // a saved choice that no longer exists is dropped
  const known = (query) => query && ({
    q: query.q,
    kind: data.kinds.some(k => String(k.code) === query.kind) ? query.kind : '',
    dataset: data.datasets.some(d => String(d.id) === query.dataset) ? query.dataset : '',
    year: data.datasets.some(d => String(d.year) === query.year) ? query.year : ''
  });
  const query = known(made);
  const usable = !!query && !!(query.q || query.kind || query.dataset);
  const column = table.sort ? table.sort.column : '';
  const direction = table.sort ? table.sort.direction : '';
  const sig = JSON.stringify([query, column, direction]);
  const offset = page.sig === sig ? page.offset : 0;
  const wanted = usable ? `${sig}:${offset}:${times}` : '';

  useEffect(() => {
    if (!wanted) return undefined;
    let stopped = false;
    const params = { offset };
    for (const [key, value] of Object.entries(query)) if (value) params[key] = value;
    if (column) Object.assign(params, { sort: column, direction });
    setProblem('');
    api.get('/cryoem/rawdata/search', { params, timeout: 3 * 60 * 1000 })
      .then(res => { if (!stopped) setAnswer({ ...res.data, wanted }); })
      .catch(err => { if (!stopped) setProblem(errorText(err)); });
    return () => { stopped = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, wanted]);

  const submit = e => {
    e.preventDefault();
    setMade({ ...form, q: form.q.trim() });
    setTimes(times + 1);
  };
  const set = key => e => setForm({ ...form, [key]: e.target.value });
  const years = [...new Set(data.datasets.map(d => d.year).filter(y => y !== null))].sort((a, b) => b - a);
  const datasets = [...data.datasets].sort((a, b) => natural(datasetName(a), datasetName(b)));
  const shown = answer && answer.wanted === wanted ? answer : null;
  const names = new Map((shown ? shown.datasets : EMPTY).map(d => [d.id, d]));
  const files = shown ? shown.files.map(f => ({ ...f, datasetName: datasetName(names.get(f.datasetId)) })) : EMPTY;
  const enough = !!(form.q.trim() || form.kind || form.dataset);

  const choice = (key, label, options) => (
    <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
      {label}
      <select value={options.some(o => o.value === form[key]) ? form[key] : ''} onChange={set(key)}
        style={{ ...styles.input, fontSize: '12px', padding: '3px 4px', maxWidth: '240px' }}>
        <option value="">All</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );

  return (
    <div>
      <form onSubmit={submit} style={filterRow}>
        <input type="search" aria-label="File name contains" placeholder="File name contains" value={form.q}
          onChange={set('q')} maxLength={200} style={{ ...styles.input, fontSize: '13px', flex: '1 1 220px' }} />
        {choice('kind', 'Kind', data.kinds.map(k => ({ value: String(k.code), label: k.label })))}
        {choice('year', 'Year', years.map(y => ({ value: String(y), label: String(y) })))}
        {choice('dataset', 'Dataset', datasets.map(d => ({ value: String(d.id), label: `${datasetName(d)}${d.year ? ` (${d.year})` : ''}` })))}
        <button type="submit" style={styles.button} disabled={!enough}>Search</button>
        {(made || form !== BLANK) && (
          <button type="button" style={styles.smallButton} onClick={() => { setForm(BLANK); setMade(null); }}>Clear</button>
        )}
      </form>
      <p style={styles.hint}>Give part of a name, a kind or a dataset. Only scanned datasets have files recorded.</p>
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      {usable && !shown && !problem && <div style={styles.hint}>Searching…</div>}
      {shown && (
        <>
          <p style={styles.hint} role="status">
            {shown.capped ? 'More than ' : ''}{formatNumber(shown.matches)} file(s) found.
          </p>
          {shown.matches > 0 && (
            <FileTable coreApi={coreApi} table={table} kinds={data.kinds} files={files} extra={[
              {
                key: 'dataset',
                label: 'Dataset',
                cell: f => <button type="button" style={linkButton} onClick={() => onOpen(f.datasetId, null)}>{f.datasetName}</button>
              },
              {
                key: 'folder',
                label: 'Folder',
                cell: f => (
                  <button type="button" style={{ ...linkButton, fontFamily: 'monospace', fontSize: '11px' }}
                    onClick={() => onOpen(f.datasetId, f.rel ? f.dirId : null)}>{f.folder}</button>
                )
              }
            ]} />
          )}
          <Pager offset={shown.offset} size={shown.pageSize} total={shown.matches} capped={shown.capped}
            onGo={next => setPage({ sig, offset: next })} />
        </>
      )}
    </div>
  );
}

export default RawdataSearch;
