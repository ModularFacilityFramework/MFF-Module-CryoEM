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
  const [open, setOpen] = coreApi.usePageState('cryoem.experiments.open', null, v => v === null || Number.isInteger(v));
  const [search, setSearch] = coreApi.usePageState('cryoem.experiments.search', '', isText);
  const [facility, setFacility] = coreApi.usePageState('cryoem.experiments.facility', '', isText);
  const [status, setStatus] = coreApi.usePageState('cryoem.experiments.status', '', ['', ...STATUSES.map(s => s[0])]);
  const [showFacilities, setShowFacilities] = coreApi.usePageState('cryoem.experiments.facilitiesOpen', false, v => typeof v === 'boolean');
  const [draft, setDraft] = coreApi.usePageState('cryoem.experiments.newDraft', null, isDraft);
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
    words.every(w => [e.facility_name, e.visit, e.title, e.microscope, e.led_by, wordOf(STATUSES, e.status), dayRange(e, coreApi.dates)].join(' ').toLowerCase().includes(w)));
  const table = coreApi.useSortedRows(shown, COLUMNS, { rememberAs: 'cryoem.experiments.list', defaultSort: null });

  if (!data) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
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
      {error && <div className="mff-error" role="alert">{error}</div>}
      <div className="mff-toolbar">
        {canManage && <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setFormError(''); setDraft(draft ? null : { ...EMPTY_EXPERIMENT }); }} aria-expanded={!!draft}>+ New experiment</button>}
        <input className="mff-input" style={{ width: '240px' }} type="search" value={search} placeholder="Search visit, title, person…"
          aria-label="Search the experiments" onChange={e => setSearch(e.target.value)} />
        <select className="mff-input" value={chosen} aria-label="Facility" onChange={e => setFacility(e.target.value)}>
          <option value="">All facilities</option>
          {facilities.map(f => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
        <select className="mff-input" value={status} aria-label="Status" onChange={e => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {STATUSES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span style={{ flex: 1 }} />
        {canManage && <button type="button" className="mff-btn mff-btn-small" aria-expanded={showFacilities} onClick={() => setShowFacilities(!showFacilities)}>Facilities</button>}
        <coreApi.ui.HelpIcon module="cryoem" page="experiments" anchor="list" label="Experiments" />
      </div>
      {canManage && showFacilities && <ExperimentFacilities coreApi={coreApi} facilities={facilities} onSaved={list => setData(d => ({ ...d, facilities: list }))} onReload={load} />}
      {canManage && draft && (
        <div className="mff-box">
          <h4 style={styles.heading}>New experiment</h4>
          <ExperimentForm coreApi={coreApi} draft={draft} facilities={facilities} onChange={patch => setDraft({ ...draft, ...patch })}
            onBad={(key, value) => setBad(b => ({ ...b, [key]: value }))} />
          {formError && <div className="mff-error" role="alert">{formError}</div>}
          <button type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={create}>Create</button>{' '}
          <button type="button" className="mff-btn mff-btn-small" onClick={() => { setDraft(null); setFormError(''); }}>Cancel</button>
        </div>
      )}
      {!table.rows.length ? <div className="mff-hint">{all.length ? 'No experiment matches the filter.' : 'No experiment yet.'}</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(e => (
                <tr key={e.id}>
                  <td>{e.facility_name}</td>
                  <td>{e.visit}</td>
                  <td>{e.title}</td>
                  <td>{dayRange(e, coreApi.dates)}</td>
                  <td>{e.microscope}</td>
                  <td>{e.led_by}</td>
                  <td>{wordOf(STATUSES, e.status)}</td>
                  <td className="mff-num">{e.samples}</td>
                  <td className="mff-num">{e.datasets}</td>
                  <td><button type="button" className="mff-btn mff-btn-small" onClick={() => setOpen(e.id)}>Open</button></td>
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
