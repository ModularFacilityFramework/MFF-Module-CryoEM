// The Experiments page: one experiment per visit to a facility (eBIC, another,
// or our own). Core's page access decides who sees it and who changes things;
// the backend enforces it. Experiments span projects, so the project tabs do not
// filter this page.
//
// Page state, per user: the open experiment and sub-tab, the search, filters and
// sort, and everything typed and not saved.
import React, { useCallback, useEffect, useState } from 'react';
import ExperimentPage from './ExperimentPage';
import ExperimentForm, { EMPTY_EXPERIMENT, isDraft } from './ExperimentForm';
import ExperimentFacilities from './ExperimentFacilities';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Help } from '../help';
import { STATUSES, wordOf, dayRange, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

const COLUMNS = {
  facility: { value: e => e.facility_name, type: 'text' },
  visit: { value: e => e.visit, type: 'text' },
  title: { value: e => e.title, type: 'text' },
  dates: { value: e => e.start_at, type: 'date' },
  microscope: { value: e => e.microscope, type: 'text' },
  led: { value: e => e.led_by, type: 'text' },
  status: { value: e => wordOf(STATUSES, e.status), type: 'text' },
  samples: { value: e => e.samples, type: 'number' },
  datasets: { value: e => e.datasets, type: 'number' }
};
const HEADS = [['facility', 'Facility'], ['visit', 'Visit'], ['title', 'Title'], ['dates', 'Dates'], ['microscope', 'Microscope'],
  ['led', 'Led by'], ['status', 'Status'], ['samples', 'Samples'], ['datasets', 'Datasets']];
const isText = v => typeof v === 'string';

function ExperimentsTab({ coreApi, canManage }) {
  const [open, setOpen] = usePageState(coreApi, 'experiments.open', null, v => v === null || Number.isInteger(v));
  const [search, setSearch] = usePageState(coreApi, 'experiments.search', '', isText);
  const [facility, setFacility] = usePageState(coreApi, 'experiments.facility', '', isText);
  const [status, setStatus] = usePageState(coreApi, 'experiments.status', '', ['', ...STATUSES.map(s => s[0])]);
  const [showFacilities, setShowFacilities] = usePageState(coreApi, 'experiments.facilitiesOpen', false, v => typeof v === 'boolean');
  const [draft, setDraft] = usePageState(coreApi, 'experiments.newDraft', null, isDraft);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [bad, setBad] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => coreApi.api.get('/cryoem/experiments')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api]);
  // listed again each time the list is shown
  useEffect(() => { load(); }, [load, open]);
  const close = useCallback(() => setOpen(null), [setOpen]);

  const all = (data && data.experiments) || [];
  const facilities = (data && data.facilities) || [];
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  // a saved filter on a facility that is gone shows all
  const chosen = facilities.some(f => String(f.id) === facility) ? facility : '';
  const shown = all.filter(e => (!chosen || String(e.facility_id) === chosen) && (!status || e.status === status) &&
    words.every(w => [e.facility_name, e.visit, e.title, e.microscope, e.led_by, wordOf(STATUSES, e.status), dayRange(e)].join(' ').toLowerCase().includes(w)));
  const table = useTableSort(coreApi, shown, COLUMNS, 'cryoem.experiments.list');

  if (!data) return error ? <div style={styles.error} role="alert">{error}</div> : <div style={styles.hint}>Loading…</div>;
  if (open !== null) {
    return <ExperimentPage coreApi={coreApi} id={open} facilities={facilities} experiments={all} canManage={canManage} onClose={close} />;
  }

  function create() {
    if (Object.values(bad).some(Boolean)) { setFormError('A date is not complete.'); return; }
    setBusy(true);
    coreApi.api.post('/cryoem/experiments', draft)
      .then(res => { setDraft(null); setFormError(''); setOpen(res.data.experiment.id); })
      .catch(err => setFormError(messageOf(err)))
      .finally(() => setBusy(false));
  }

  return (
    <div>
      {error && <div style={styles.error} role="alert">{error}</div>}
      <div style={styles.toolbar}>
        {canManage && <button type="button" style={styles.button} onClick={() => { setFormError(''); setDraft(draft ? null : { ...EMPTY_EXPERIMENT }); }} aria-expanded={!!draft}>+ New experiment</button>}
        <input style={{ ...styles.input, width: '240px' }} type="search" value={search} placeholder="Search visit, title, person…"
          aria-label="Search the experiments" onChange={e => setSearch(e.target.value)} />
        <select style={styles.input} value={chosen} aria-label="Facility" onChange={e => setFacility(e.target.value)}>
          <option value="">All facilities</option>
          {facilities.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <select style={styles.input} value={status} aria-label="Status" onChange={e => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span style={{ flex: 1 }} />
        {canManage && <button type="button" style={styles.smallButton} aria-expanded={showFacilities} onClick={() => setShowFacilities(!showFacilities)}>Facilities</button>}
        <Help coreApi={coreApi} page="experiments" anchor="list" label="Experiments" />
      </div>
      {canManage && showFacilities && <ExperimentFacilities coreApi={coreApi} facilities={facilities} onSaved={list => setData(d => ({ ...d, facilities: list }))} onReload={load} />}
      {canManage && draft && (
        <div style={styles.section}>
          <h4 style={styles.heading}>New experiment</h4>
          <ExperimentForm coreApi={coreApi} draft={draft} facilities={facilities} onChange={patch => setDraft({ ...draft, ...patch })}
            onBad={(key, value) => setBad(b => ({ ...b, [key]: value }))} />
          {formError && <div style={styles.error} role="alert">{formError}</div>}
          <button type="button" style={styles.button} disabled={busy} onClick={create}>Create</button>{' '}
          <button type="button" style={styles.smallButton} onClick={() => { setDraft(null); setFormError(''); }}>Cancel</button>
        </div>
      )}
      {!table.rows.length ? <div style={styles.hint}>{all.length ? 'No experiment matches the filter.' : 'No experiment yet.'}</div> : (
        <div style={styles.scroll}>
          <table style={styles.table}>
            <thead>
              <tr>
                {HEADS.map(([column, label]) => <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>)}
                <th style={styles.th}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(e => (
                <tr key={e.id}>
                  <td style={styles.td}>{e.facility_name}</td>
                  <td style={styles.td}>{e.visit}</td>
                  <td style={styles.td}>{e.title}</td>
                  <td style={styles.td}>{dayRange(e)}</td>
                  <td style={styles.td}>{e.microscope}</td>
                  <td style={styles.td}>{e.led_by}</td>
                  <td style={styles.td}>{wordOf(STATUSES, e.status)}</td>
                  <td style={styles.number}>{e.samples}</td>
                  <td style={styles.number}>{e.datasets}</td>
                  <td style={styles.td}><button type="button" style={styles.smallButton} onClick={() => setOpen(e.id)}>Open</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ExperimentsTab;
