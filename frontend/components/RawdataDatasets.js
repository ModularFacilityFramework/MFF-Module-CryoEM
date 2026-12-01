// The Raw data tab's main view: one row per dataset folder, grouped by year.
// With the export permission each row ends in "Export to cryoSPARC", and
// everybody who sees the tab sees what the latest export of a dataset is doing.
// That last column stays at the right edge when the table is scrolled.
// Place, sample and date are guesses from the folder's name until a person
// corrects them. Filters, folded years, each sort and an unsaved correction are
// page state.
import React, { useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber, styles } from '../cryosparcFormat';
import {
  NO_YEAR, datasetName, filterRow, lastScan, linkButton, movies, noExport, nonMovies, otherKinds, scanNote,
  stateColor, stateLabel
} from '../rawdataFormat';
import { datesInText, formatDate, shownDate, typedDate } from '../dates';
import { Badge } from './ExportParts';

// the last cell of a row, kept in sight when the table is wider than the window
const PINNED = { position: 'sticky', right: 0, backgroundColor: '#fff', boxShadow: '-3px 0 4px -3px rgba(0, 0, 0, 0.25)' };

const NO_FILTERS = { year: '', place: '', kind: '', search: '' };
const isFilters = v => !!v && typeof v === 'object' && Object.keys(NO_FILTERS).every(k => typeof v[k] === 'string');
const isStrings = v => Array.isArray(v) && v.every(x => typeof x === 'string');
const isDraft = v => v === null || (typeof v === 'object' && Number.isInteger(v.id) &&
  ['year', 'place', 'sample', 'date'].every(k => typeof v[k] === 'string'));
const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true, sensitivity: 'base' });

const COLUMNS = {
  place: { value: d => d.place, type: 'text' },
  sample: { value: d => d.sample, type: 'text' },
  date: { value: d => d.date, type: 'date' },
  folder: { value: d => (d.loose ? d.path : d.name), type: 'text' },
  files: { value: d => d.files, type: 'number' },
  size: { value: d => d.bytes, type: 'number' },
  movies: { value: movies, type: 'number' },
  others: { value: nonMovies, type: 'number' },
  links: { value: d => d.links, type: 'number' },
  scanned: { value: d => d.scannedAt, type: 'date' },
  state: { value: d => stateLabel(d.state), type: 'text' },
  // of the latest export: empty ones last
  cryosparc: { value: d => (d.exported ? d.exported.state.label : ''), type: 'text' }
};

const HEADS = [
  ['place', 'Place'], ['sample', 'Sample'], ['date', 'Date'], ['folder', 'Folder name'], ['files', 'Files'],
  ['size', 'Size'], ['movies', 'Movies'], ['others', 'Other files'], ['links', 'Links'], ['scanned', 'Last scan'],
  ['state', 'State']
];

const WIDTH = HEADS.length + 1;

function EditRow({ dataset, draft, setDraft, api, DateInput, reload }) {
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  // text in core's date box that is not a whole date yet: never saved, and the
  // draft keeps its last whole date meanwhile
  const [unfinished, setUnfinished] = useState('');
  // the draft's date as year-first; null for text that is no date
  const typed = typedDate(shownDate(draft.date));
  const boxDate = typed === null ? dataset.date : typed;
  const set = key => e => setDraft({ ...draft, [key]: e.target.value });
  const save = body => {
    setSaving(true);
    setProblem('');
    api.post(`/cryoem/rawdata/datasets/${dataset.id}`, body, { timeout: 60000 })
      .then(() => { setDraft(null); reload(); })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setSaving(false));
  };
  const submit = e => {
    e.preventDefault();
    // typed day/month/year; the API takes year-first
    const date = DateInput ? (unfinished ? null : boxDate) : typed;
    if (date === null) {
      setProblem('Give the date as dd/mm/yyyy, or leave it empty.');
      return;
    }
    save({ year: draft.year.trim() === '' ? null : Number(draft.year), place: draft.place, sample: draft.sample, date });
  };
  const field = (key, label, guess, width, extra = {}) => (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: `1 1 ${width}` }}>
      {label}
      <input type="text" value={draft[key]} onChange={set(key)} style={styles.input} {...extra} />
      <span style={styles.hint}>From the name: {guess || 'nothing'}</span>
    </label>
  );
  const dateGuess = formatDate(dataset.guess.date);
  const dateBox = () => {
    if (!DateInput) {
      return field('date', 'Date (dd/mm/yyyy)', dateGuess, '130px',
        { maxLength: 10, placeholder: 'dd/mm/yyyy', value: shownDate(draft.date) });
    }
    const id = `cryoem-rawdata-date-${dataset.id}`;
    const change = (value, info) => {
      setProblem('');
      // core calls this again for each change of text while there is no date
      if (!value && info && String(info.text || '').trim()) {
        setUnfinished(info.text);
        return;
      }
      setUnfinished('');
      setDraft({ ...draft, date: value });
    };
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', flex: '1 1 160px' }}>
        <label htmlFor={id}>Date (dd/mm/yyyy)</label>
        <DateInput id={id} value={unfinished ? '' : boxDate} onChange={change} style={styles.input} />
        <span style={styles.hint}>From the name: {dateGuess || 'nothing'}</span>
      </div>
    );
  };
  return (
    <tr>
      <td colSpan={WIDTH} style={{ ...styles.td, backgroundColor: '#fcfcfd' }}>
        <form onSubmit={submit} aria-label={`Correct ${dataset.name}`}>
          <div style={{ marginBottom: '6px' }}><span style={styles.path}>{dataset.path}</span></div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px', maxWidth: '760px', fontSize: '12px' }}>
            {field('place', 'Place', dataset.guess.place, '140px', { maxLength: 200 })}
            {field('sample', 'Sample', dataset.guess.sample, '220px', { maxLength: 255 })}
            {dateBox()}
            {field('year', 'Year', dataset.guess.year ? `${dataset.guess.year} (year folder)` : 'no year folder', '90px',
              { maxLength: 4, inputMode: 'numeric' })}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', marginTop: '8px' }}>
            <button type="submit" style={styles.button} disabled={saving}>Save</button>
            {dataset.edited && (
              <button type="button" style={styles.smallButton} disabled={saving} onClick={() => save({ reset: true })}>
                Back to the guess
              </button>
            )}
            <button type="button" style={styles.smallButton} onClick={() => setDraft(null)}>Cancel</button>
          </div>
          {problem && <div style={{ ...styles.error, marginTop: '8px' }} role="alert">{problem}</div>}
        </form>
      </td>
    </tr>
  );
}

// onExport: null without the export permission
function DatasetRow({ dataset: d, kinds, canManage, withExports, onOpen, onEdit, onExport }) {
  const dim = d.state === 'not_found' ? { color: '#6c757d' } : {};
  return (
    <tr data-dataset={d.id}>
      <td style={{ ...styles.td, ...dim }}>{d.place}</td>
      <td style={{ ...styles.td, ...dim, overflowWrap: 'anywhere' }}>{d.sample}</td>
      <td style={{ ...styles.td, ...dim, whiteSpace: 'nowrap' }}>
        {formatDate(d.date)}
        {d.check && <span title={d.check} style={{ marginLeft: '4px', color: '#856404', fontWeight: 'bold' }}>check</span>}
      </td>
      <td style={{ ...styles.td, minWidth: '240px' }}>
        <button type="button" style={linkButton} onClick={onOpen}>{datasetName(d)}</button>
        <div style={styles.path}>{d.path}</div>
        {d.edited && <span style={styles.hint}>corrected by hand</span>}
      </td>
      <td style={styles.number}>{formatNumber(d.files)}</td>
      <td style={styles.number}>{formatBytes(d.bytes)}</td>
      <td style={styles.number}>{formatNumber(movies(d))}</td>
      <td style={{ ...styles.td, fontSize: '11px', minWidth: '140px' }}>{otherKinds(d, kinds)}</td>
      <td style={styles.number}>{formatNumber(d.links)}</td>
      <td style={styles.td}>{lastScan(d)}</td>
      <td style={{ ...styles.td, color: stateColor(d.state) }} data-state={d.state}
        title={datesInText([d.why, scanNote(d), ...d.problems].filter(Boolean).join('\n'))}>
        {stateLabel(d.state)}
      </td>
      <td style={{ ...styles.td, ...(withExports ? PINNED : {}) }} data-last>
        {/* one above the other, so that the table stays narrow */}
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
          {canManage && !d.loose && <button type="button" style={styles.smallButton} onClick={onEdit}>Edit</button>}
          {onExport && !d.loose && (
            // the reason is on the span: a button that is off shows no tooltip everywhere
            <span title={noExport(d) || undefined}>
              <button type="button" disabled={!!noExport(d)} onClick={onExport}
                style={{ ...styles.smallButton, width: '86px', ...(noExport(d) ? { opacity: 0.5, cursor: 'default' } : {}) }}>
                Export to cryoSPARC
              </button>
            </span>
          )}
          {d.exported && <LatestExport latest={d.exported} />}
        </div>
      </td>
    </tr>
  );
}

function LatestExport({ latest }) {
  const where = [latest.projectUid, latest.workspaceUid].filter(Boolean).join(' ');
  return (
    <div style={{ fontSize: '11px', maxWidth: '120px' }}>
      <Badge state={latest.state} />
      {latest.notShared && <div style={{ color: '#721c24' }} data-not-shared>Project not shared</div>}
      <div style={styles.hint}>
        {[where, formatDate(latest.createdAt)].filter(Boolean).join(', ')}
        {latest.earlier ? ` (and ${latest.earlier} earlier)` : ''}
      </div>
    </div>
  );
}

function Select({ label, value, onChange, options }) {
  return (
    <label style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
      {label}
      <select value={options.some(o => o.value === value) ? value : ''} onChange={e => onChange(e.target.value)}
        style={{ ...styles.input, fontSize: '12px', padding: '3px 4px', maxWidth: '180px' }}>
        <option value="">All</option>
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </label>
  );
}

function RawdataDatasets({ coreApi, data, canManage, onOpen, onExport, reload }) {
  const [filters, setFilters] = usePageState(coreApi, 'rawdata.filters', NO_FILTERS, isFilters);
  const [folded, setFolded] = usePageState(coreApi, 'rawdata.folded', [], isStrings);
  const [draft, setDraft] = usePageState(coreApi, 'rawdata.edit', null, isDraft);
  // each dataset with its latest export, if it has one
  const latest = data.exports || {};
  const datasets = data.datasets.map(d => (latest[d.id] ? { ...d, exported: latest[d.id] } : d));
  const withExports = !!onExport || datasets.some(d => d.exported);
  const table = useTableSort(coreApi, datasets, COLUMNS, 'cryoem.rawdata.datasets');

  const yearKey = d => (d.year === null ? NO_YEAR : String(d.year));
  const years = [...new Set(data.datasets.map(yearKey))]
    .sort((a, b) => (a === NO_YEAR) - (b === NO_YEAR) || Number(b) - Number(a));
  const places = [...new Set(data.datasets.map(d => d.place).filter(Boolean))].sort(natural);
  // a saved choice that no longer exists filters nothing
  const year = years.includes(filters.year) ? filters.year : '';
  const place = places.includes(filters.place) ? filters.place : '';
  const kind = data.kinds.some(k => k.key === filters.kind) ? filters.kind : '';
  const words = filters.search.trim().toLowerCase();
  const shown = table.rows.filter(d =>
    (!year || yearKey(d) === year) &&
    (!place || d.place === place) &&
    (!kind || !!d.kinds[kind]) &&
    (!words || [d.place, d.sample, formatDate(d.date), d.date, d.name, d.path]
      .some(t => t.toLowerCase().includes(words))));
  const filtered = !!(year || place || kind || words);
  const set = key => value => setFilters({ ...filters, [key]: value });
  const yearName = key => (key === NO_YEAR ? 'Year not recognised' : key);
  const toggle = key => setFolded(folded.includes(key) ? folded.filter(k => k !== key) : [...folded, key]);

  const edit = d => setDraft(draft && draft.id === d.id ? null
    : { id: d.id, year: d.year === null ? '' : String(d.year), place: d.place, sample: d.sample, date: formatDate(d.date) });

  if (!data.datasets.length) {
    return (
      <div style={styles.hint}>
        {data.folders.length ? 'No dataset has been recorded yet. They appear here as the scanner records them.'
          : 'No data folder has been added yet. Datasets appear here once one is added and has been scanned.'}
      </div>
    );
  }

  return (
    <div>
      <div style={filterRow}>
        <Select label="Year" value={year} onChange={set('year')}
          options={years.map(y => ({ value: y, label: yearName(y) }))} />
        <Select label="Place" value={place} onChange={set('place')} options={places.map(p => ({ value: p, label: p }))} />
        <Select label="Has" value={kind} onChange={set('kind')}
          options={data.kinds.map(k => ({ value: k.key, label: k.label }))} />
        <input type="search" aria-label="Search datasets" placeholder="Search place, sample, date, folder"
          value={filters.search} onChange={e => set('search')(e.target.value)}
          style={{ ...styles.input, fontSize: '12px', flex: '1 1 200px' }} />
        {filtered && <button type="button" style={styles.smallButton} onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>}
        <span style={styles.hint}>{formatNumber(shown.length)} of {formatNumber(data.datasets.length)} datasets</span>
      </div>
      <div style={styles.scroll}>
        <table style={{ ...styles.table, minWidth: '1180px' }}>
          <thead>
            <tr>
              {HEADS.map(([column, label]) => (
                <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
              ))}
              {withExports ? (
                <SortTh coreApi={coreApi} table={table} column="cryosparc" label="cryoSPARC"
                  style={{ ...styles.th, position: 'sticky', right: 0, zIndex: 1 }}>
                  cryoSPARC
                </SortTh>
              ) : <th style={styles.th} />}
            </tr>
          </thead>
          {years.map(key => {
            const rows = shown.filter(d => yearKey(d) === key);
            if (!rows.length) return null;
            const closed = folded.includes(key);
            const bytes = rows.reduce((sum, d) => sum + (d.bytes || 0), 0);
            return (
              <tbody key={key} data-year={key}>
                <tr>
                  <th colSpan={WIDTH} style={{ ...styles.th, backgroundColor: '#eef1f4', textAlign: 'left' }}>
                    <button type="button" aria-expanded={!closed} onClick={() => toggle(key)}
                      style={{ border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontWeight: 'bold', fontSize: '13px' }}>
                      {closed ? '▸' : '▾'} {yearName(key)}
                    </button>
                    <span style={{ ...styles.hint, marginLeft: '10px', fontWeight: 'normal' }}>
                      {formatNumber(rows.length)} datasets{bytes ? `, ${formatBytes(bytes)} scanned` : ''}
                    </span>
                  </th>
                </tr>
                {!closed && rows.map(d => (
                  <React.Fragment key={d.id}>
                    <DatasetRow dataset={d} kinds={data.kinds} canManage={canManage} withExports={withExports}
                      onOpen={() => onOpen(d.id, null)} onEdit={() => edit(d)}
                      onExport={onExport ? () => onExport(d.id) : null} />
                    {canManage && draft && draft.id === d.id && (
                      <EditRow dataset={d} draft={draft} setDraft={setDraft} api={coreApi.api}
                        DateInput={coreApi.ui && coreApi.ui.dateInputReportsText ? coreApi.ui.DateInput : null}
                        reload={reload} />
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            );
          })}
        </table>
      </div>
      {!shown.length && <div style={styles.hint}>No dataset matches the filters.</div>}
      <p style={styles.hint}>
        Place, sample and date are read from the folder&apos;s name and may be wrong. &quot;check&quot; marks a date
        that needs a person to look. Kinds of file are guessed from names, not from contents.
      </p>
    </div>
  );
}

export default RawdataDatasets;
