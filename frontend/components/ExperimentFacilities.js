// The list of facilities, kept by the people who manage experiments. A facility
// is retired, not deleted: experiments keep it.
import React, { useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Help, Tip } from '../help';
import { isStale, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

const USES = [['uses_proposal', 'eBIC sample proposal'], ['uses_report', 'eBIC session report'], ['uses_pato', 'PATO / SCAUP shipping']];
const usesOf = f => USES.filter(([key]) => f[key]).map(([, label]) => label).join(', ');
const COLUMNS = {
  name: { value: f => f.name, type: 'text' },
  own: { value: f => (f.is_own ? 'Yes' : 'No'), type: 'text' },
  microscopes: { value: f => f.microscopes.join(', '), type: 'text' },
  uses: { value: usesOf, type: 'text' },
  state: { value: f => (f.retired ? 'Retired' : 'In use'), type: 'text' }
};
const HEADS = [['name', 'Facility'], ['own', 'Our own'], ['microscopes', 'Microscopes'], ['uses', 'Uses'], ['state', 'State']];
const EMPTY = { id: null, name: '', is_own: 0, microscopes: '', acknowledgement: '', uses_proposal: 0, uses_report: 0, uses_pato: 0, retired: 0 };
const isDraft = v => v === null || (typeof v === 'object' && typeof v.name === 'string');
const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', margin: '8px 0 4px' };
const inputStyle = { ...styles.input, width: '100%' };
const tickStyle = { display: 'inline-flex', gap: '6px', alignItems: 'center', marginRight: '16px', fontSize: '12px' };

function ExperimentFacilities({ coreApi, facilities, onSaved, onReload }) {
  const [draft, setDraft] = usePageState(coreApi, 'experiments.facilityDraft', null, isDraft);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const table = useTableSort(coreApi, facilities, COLUMNS, 'cryoem.experiments.facilities');
  const change = patch => setDraft({ ...draft, ...patch });
  const edit = f => { setError(''); setDraft({ ...EMPTY, ...f, microscopes: f.microscopes.join('\n') }); };

  function save() {
    setBusy(true);
    const sent = draft.id
      ? coreApi.api.put(`/cryoem/facilities/${draft.id}`, draft)
      : coreApi.api.post('/cryoem/facilities', draft);
    sent.then(res => { setDraft(null); setError(''); onSaved(res.data); })
      .catch(err => { setError(messageOf(err)); if (isStale(err)) onReload(); })
      .finally(() => setBusy(false));
  }

  // someone saved it meanwhile: start again from what is stored
  const current = draft && draft.id ? facilities.find(f => f.id === draft.id) : null;
  const tick = (key, label) => (
    <label key={key} style={tickStyle}>
      <input type="checkbox" checked={!!draft[key]} onChange={e => change({ [key]: e.target.checked ? 1 : 0 })} />
      {label}
    </label>
  );

  return (
    <div style={styles.section}>
      <h4 style={styles.heading}>Facilities <Help coreApi={coreApi} page="experiments" anchor="facilities" label="Facilities" /></h4>
      <div style={styles.scroll}>
        <table style={styles.table}>
          <thead>
            <tr>
              {HEADS.map(([column, label]) => <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>)}
              <th style={styles.th}></th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(f => (
              <tr key={f.id}>
                <td style={styles.td}>{f.name}</td>
                <td style={styles.td}>{f.is_own ? 'Yes' : 'No'}</td>
                <td style={styles.td}>{f.microscopes.join(', ')}</td>
                <td style={styles.td}>{usesOf(f)}</td>
                <td style={styles.td}>{f.retired ? 'Retired' : 'In use'}</td>
                <td style={styles.td}><button type="button" style={styles.smallButton} onClick={() => edit(f)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!draft && <button type="button" style={{ ...styles.smallButton, marginTop: '8px' }} onClick={() => { setError(''); setDraft(EMPTY); }}>+ Add facility</button>}
      {draft && (
        <div style={{ marginTop: '10px', maxWidth: '640px' }}>
          <label style={labelStyle} htmlFor="facility-name">Name</label>
          <input id="facility-name" style={inputStyle} value={draft.name} onChange={e => change({ name: e.target.value })} />
          <label style={labelStyle} htmlFor="facility-microscopes">Microscopes, one per line</label>
          <textarea id="facility-microscopes" style={{ ...inputStyle, minHeight: '60px' }} value={draft.microscopes} onChange={e => change({ microscopes: e.target.value })} />
          <label style={labelStyle} htmlFor="facility-ack">
            <Tip coreApi={coreApi} tab="experiments" tipKey="acknowledgement">Acknowledgement wording</Tip>
          </label>
          <textarea id="facility-ack" style={{ ...inputStyle, minHeight: '52px' }} value={draft.acknowledgement} onChange={e => change({ acknowledgement: e.target.value })} />
          <div style={{ margin: '8px 0' }}>{tick('is_own', 'Our own facility')}</div>
          <div style={{ marginBottom: '8px' }}>{USES.map(([key, label]) => tick(key, `Uses the ${label}`))}</div>
          {draft.id && <div style={{ marginBottom: '8px' }}>{tick('retired', 'Retired (not offered for new experiments)')}</div>}
          {error && <div style={styles.error} role="alert">{error}</div>}
          <button type="button" style={styles.button} disabled={busy} onClick={save}>{draft.id ? 'Save facility' : 'Add facility'}</button>{' '}
          <button type="button" style={styles.smallButton} onClick={() => { setDraft(null); setError(''); }}>Cancel</button>
          {current && current.version !== draft.version && (
            <>{' '}<button type="button" style={styles.smallButton} onClick={() => edit(current)}>Load the saved one</button></>
          )}
        </div>
      )}
    </div>
  );
}

export default ExperimentFacilities;
