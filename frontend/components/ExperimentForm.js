// The fields of an experiment, for a new one and for the Summary of a saved one.
// `draft` and `onChange(patch)` belong to the caller, which keeps what is typed.
import React from 'react';
import When from './When';
import { STATUSES } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

export const EMPTY_EXPERIMENT = {
  facility_id: '', visit: '', title: '', start_at: '', end_at: '', microscope: '', led_by: '', status: 'planning', notes: ''
};
export const FIELD_KEYS = Object.keys(EMPTY_EXPERIMENT);
export const isDraft = v => v === null || (typeof v === 'object' && typeof v.title === 'string');

const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px' };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '10px 14px', marginBottom: '10px' };
const inputStyle = { ...styles.input, width: '100%' };

// onBad(key, true) while a date box holds something that is not a day and a time
function ExperimentForm({ coreApi, draft, facilities, onChange, onBad, locked }) {
  const facility = facilities.find(f => f.id === Number(draft.facility_id));
  const offered = facilities.filter(f => !f.retired || f.id === Number(draft.facility_id));
  const text = (key, label, extra = {}) => (
    <div>
      <label style={labelStyle} htmlFor={`experiment-${key}`}>{label}</label>
      <input id={`experiment-${key}`} style={inputStyle} value={draft[key]} disabled={locked}
        onChange={e => onChange({ [key]: e.target.value })} {...extra} />
    </div>
  );
  return (
    <div>
      <div style={gridStyle}>
        <div>
          <label style={labelStyle} htmlFor="experiment-facility">Facility</label>
          <select id="experiment-facility" style={inputStyle} value={draft.facility_id} disabled={locked}
            onChange={e => onChange({ facility_id: e.target.value ? Number(e.target.value) : '' })}>
            <option value="">Choose…</option>
            {offered.map(f => <option key={f.id} value={f.id}>{f.name}{f.retired ? ' (retired)' : ''}</option>)}
          </select>
        </div>
        {text('visit', 'Visit or proposal number')}
        {text('title', 'Title')}
        {[['start_at', 'Start'], ['end_at', 'End']].map(([key, label]) => (
          <div key={key}>
            <label style={labelStyle} htmlFor={`experiment-${key}`}>{label}</label>
            <When coreApi={coreApi} style={inputStyle} id={`experiment-${key}`} value={draft[key]} disabled={locked}
              onChange={value => { if (value !== draft[key]) onChange({ [key]: value }); }}
              onBad={bad => onBad(key, bad)} />
          </div>
        ))}
        {text('microscope', 'Microscope', { list: 'experiment-microscopes' })}
        {text('led_by', 'Led by')}
        <div>
          <label style={labelStyle} htmlFor="experiment-status">Status</label>
          <select id="experiment-status" style={inputStyle} value={draft.status} disabled={locked}
            onChange={e => onChange({ status: e.target.value })}>
            {STATUSES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
      </div>
      <datalist id="experiment-microscopes">
        {((facility && facility.microscopes) || []).map(name => <option key={name} value={name} />)}
      </datalist>
      <label style={labelStyle} htmlFor="experiment-notes">Notes</label>
      <textarea id="experiment-notes" style={{ ...inputStyle, minHeight: '60px', marginBottom: '10px' }} value={draft.notes}
        disabled={locked} onChange={e => onChange({ notes: e.target.value })} />
    </div>
  );
}

export default ExperimentForm;
