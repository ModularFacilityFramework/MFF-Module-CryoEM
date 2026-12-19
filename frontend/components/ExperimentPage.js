// One experiment: its Summary and its sub-tabs
import React, { useCallback, useEffect, useRef, useState } from 'react';
import ExperimentForm, { EMPTY_EXPERIMENT, FIELD_KEYS, isDraft } from './ExperimentForm';
import ExperimentSamples from './ExperimentSamples';
import ExperimentScreening from './ExperimentScreening';
import ExperimentGrids from './ExperimentGrids';
import ExperimentForms from './ExperimentForms';
import ExperimentShipping from './ExperimentShipping';
import ExperimentData from './ExperimentData';
import ExperimentResults from './ExperimentResults';
import ExperimentMethods from './ExperimentMethods';
import { dayRange, experimentName, isStale, messageOf, wordOf, STATUSES } from '../experimentFormat';

const SUBS = [['summary', 'Summary'], ['samples', 'Samples'], ['grids', 'Grids'], ['screening', 'Screening'], ['forms', 'Forms'], ['shipping', 'Shipping'], ['data', 'Data'], ['results', 'Results'], ['methods', 'Methods']];
// facility-specific parts show where the facility uses them, or where one is
// linked already
const hasForms = ({ facility, forms, lines }) => !!((facility && (facility.uses_proposal || facility.uses_report)) ||
  forms.report || lines.some(l => l.proposal));
const draftOf = experiment => ({
  version: experiment.version,
  ...Object.fromEntries(FIELD_KEYS.map(k => [k, experiment[k] === null || experiment[k] === undefined ? EMPTY_EXPERIMENT[k] : experiment[k]]))
});

function Summary({ coreApi, data, facilities, canManage, onChanged, onReload, onDeleted }) {
  const { experiment, missing } = data;
  const [stored, setStored, reset] = coreApi.usePageState(`cryoem.experiments.draft.${experiment.id}`, null, isDraft);
  const [bad, setBad] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  // a viewer sees what is saved
  const draft = stored || draftOf(experiment);
  const change = patch => { setSaved(false); setStored({ ...draft, ...patch }); };
  const newer = !!stored && stored.version !== experiment.version;

  function save() {
    if (Object.values(bad).some(Boolean)) { setError('A date is not complete.'); return; }
    setBusy(true);
    coreApi.api.put(`/cryoem/experiments/${experiment.id}`, draft)
      .then(res => { reset(); setError(''); setSaved(true); onChanged(res.data); })
      .catch(err => { setError(messageOf(err)); if (isStale(err)) onReload(); })
      .finally(() => setBusy(false));
  }
  function remove() {
    if (!window.confirm(`Delete the experiment "${experimentName(experiment)}"? Its list of samples, its shipping, its datasets, its methods text and what was typed here are lost. Samples, forms and data stay.`)) return;
    coreApi.api.delete(`/cryoem/experiments/${experiment.id}`)
      .then(() => { reset(); onDeleted(); })
      .catch(err => setError(messageOf(err)));
  }

  const facility = facilities.find(f => f.id === Number(experiment.facility_id));
  const facts = [
    ['Facility', facility ? facility.name : ''], ['Visit or proposal number', experiment.visit], ['Title', experiment.title],
    ['Start', coreApi.dates.formatDateTime(experiment.start_at)], ['End', coreApi.dates.formatDateTime(experiment.end_at)],
    ['Microscope', experiment.microscope], ['Led by', experiment.led_by], ['Status', wordOf(STATUSES, experiment.status)], ['Notes', experiment.notes]
  ];
  const cancel = () => { reset(); setError(''); };

  return (
    <div>
      {missing.length > 0 && experiment.status !== 'closed' && (
        <div className="mff-note" data-missing="">Still missing: <ul style={{ margin: '4px 0 0' }}>{missing.map(m => <li key={m}>{m}</li>)}</ul></div>
      )}
      {canManage && (
        <div className="mff-toolbar">
          <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setError(''); setStored(draftOf(experiment)); }}>Edit</button>
          {saved && !stored && <span className="mff-hint" role="status">Saved</span>}
          <span style={{ flex: 1 }} />
          <button type="button" className="mff-btn mff-btn-small" style={{ color: 'var(--danger)' }} onClick={remove}>Delete experiment</button>
        </div>
      )}
      <dl className="mff-facts">
        {facts.map(([label, value]) => <React.Fragment key={label}><dt>{label}</dt><dd>{value || ''}</dd></React.Fragment>)}
      </dl>
      {error && !stored && <div className="mff-error" role="alert">{error}</div>}
      {canManage && stored && (
        <coreApi.ui.Dialog title="Change experiment" width={760} onClose={cancel}
          actions={[
            ...(newer ? [<button key="load" type="button" className="mff-btn" onClick={() => setStored(draftOf(experiment))}>Load the saved one</button>] : []),
            <button key="cancel" type="button" className="mff-btn" onClick={cancel}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>Save</button>
          ]}>
          <ExperimentForm coreApi={coreApi} draft={draft} facilities={facilities} onChange={change}
            onBad={(key, value) => setBad(all => ({ ...all, [key]: value }))} />
          {error && <div className="mff-error" role="alert">{error}</div>}
        </coreApi.ui.Dialog>
      )}
      <div className="mff-hint">Created by {experiment.owner_name || 'someone no longer listed'} on {coreApi.dates.formatDateTime(experiment.created_at)}.</div>
    </div>
  );
}

function ExperimentPage({ coreApi, id, facilities, experiments, canManage, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [sub, setSub] = coreApi.usePageState('cryoem.experiments.sub', 'summary', SUBS.map(s => s[0]));

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const load = useCallback(() => coreApi.api.get(`/cryoem/experiments/${id}`)
    .then(res => { setData(res.data); setError(''); })
    .catch(err => {
      // a saved choice that has gone shows the list
      if (err.response && err.response.status === 404) closeRef.current();
      else setError(messageOf(err));
    }), [coreApi.api, id]);
  useEffect(() => { load(); }, [load]);

  if (!data) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
  const { experiment, facility } = data;
  const subs = SUBS.filter(([key]) => key !== 'forms' || hasForms(data));
  const shownSub = subs.some(s => s[0] === sub) ? sub : 'summary';
  return (
    <div>
      <div className="mff-toolbar">
        <button type="button" className="mff-btn mff-btn-small" onClick={onClose}>← All experiments</button>
        <strong style={{ fontSize: '14px' }}>{experimentName(experiment)}</strong>
        <span className="mff-hint">{[facility && facility.name, experiment.microscope, dayRange(experiment, coreApi.dates)].filter(Boolean).join(' · ')}</span>
      </div>
      <div className="mff-toolbar">
        <coreApi.ui.Tabs subtabs tabs={subs.map(([key, label]) => ({ key, label }))} value={shownSub}
          onChange={key => { setSub(key); load(); }} label="Experiment" />
        <coreApi.ui.HelpIcon module="cryoem" page="experiments" anchor={shownSub} label={subs.find(s => s[0] === shownSub)[1]} />
      </div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {shownSub === 'summary' && <Summary coreApi={coreApi} data={data} facilities={facilities} canManage={canManage} onChanged={setData} onReload={load} onDeleted={onClose} />}
      {shownSub === 'samples' && <ExperimentSamples coreApi={coreApi} data={data} experiments={experiments} canManage={canManage} onChanged={setData} onReload={load} />}
      {shownSub === 'grids' && <ExperimentGrids coreApi={coreApi} data={data} canManage={canManage} />}
      {shownSub === 'screening' && <ExperimentScreening coreApi={coreApi} data={data} canManage={canManage} />}
      {shownSub === 'forms' && <ExperimentForms coreApi={coreApi} data={data} canManage={canManage} onChanged={setData} onReload={load} />}
      {shownSub === 'shipping' && <ExperimentShipping coreApi={coreApi} data={data} canManage={canManage} onChanged={setData} onReload={load} />}
      {shownSub === 'data' && <ExperimentData coreApi={coreApi} data={data} canManage={canManage} />}
      {shownSub === 'results' && <ExperimentResults coreApi={coreApi} data={data} canManage={canManage} />}
      {shownSub === 'methods' && <ExperimentMethods coreApi={coreApi} data={data} />}
    </div>
  );
}

export default ExperimentPage;
