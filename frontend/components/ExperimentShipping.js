// The Shipping sub-tab of an experiment: its parcels and dewars, and which
// sample is in which puck and slot. Left empty where nothing travels.
import React, { useState } from 'react';
import { Day } from './When';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Help } from '../help';
import { formatDate } from '../dates';
import { DECISIONS, wordOf, isStale, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

const DAYS = [['sent_on', 'Sent'], ['arrived_on', 'Arrived'], ['returned_on', 'Returned']];
const FIELDS = ['label', 'sent_on', 'arrived_on', 'returned_on', 'carrier', 'tracking', 'notes'];
const EMPTY = { id: 'new', version: 0, label: '', sent_on: '', arrived_on: '', returned_on: '', carrier: '', tracking: '', notes: '' };
const isDraft = v => v === null || (typeof v === 'object' && (v.id === 'new' || Number.isInteger(v.id)) && FIELDS.every(k => typeof v[k] === 'string'));
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const placeOf = line => ({ shipment_id: line.shipment_id || '', puck: line.puck || '', slot: line.slot || '' });
const samePlace = (a, b) => String(a.shipment_id) === String(b.shipment_id) && a.puck === b.puck && a.slot === b.slot;

const PARCEL_COLUMNS = {
  label: { value: s => s.label, type: 'text' },
  sent_on: { value: s => s.sent_on, type: 'date' },
  arrived_on: { value: s => s.arrived_on, type: 'date' },
  returned_on: { value: s => s.returned_on, type: 'date' },
  carrier: { value: s => s.carrier, type: 'text' },
  tracking: { value: s => s.tracking, type: 'text' },
  samples: { value: s => s.samples, type: 'number' }
};
const PARCEL_HEADS = [['label', 'Parcel or dewar'], ...DAYS, ['carrier', 'Carrier'], ['tracking', 'Tracking'], ['samples', 'Samples']];
const PLACE_COLUMNS = {
  name: { value: l => l.name, type: 'text' },
  decision: { value: l => wordOf(DECISIONS, l.decision), type: 'text' },
  parcel: { value: l => l.parcel, type: 'text' },
  puck: { value: l => l.puck, type: 'text' },
  slot: { value: l => l.slot, type: 'text' }
};
const PLACE_HEADS = [['name', 'Sample'], ['decision', 'Decision'], ['parcel', 'Parcel or dewar'], ['puck', 'Puck'], ['slot', 'Slot']];
const labelStyle = { display: 'block', fontSize: '11px', fontWeight: 'bold', marginBottom: '2px' };
const inputStyle = { ...styles.input, width: '100%', fontSize: '12px', padding: '4px 6px' };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px 12px', margin: '8px 0' };
const shortStyle = { ...styles.input, width: '90px', fontSize: '12px', padding: '4px 6px' };

function ExperimentShipping({ coreApi, data, canManage, onChanged, onReload }) {
  const { experiment, lines, shipments } = data;
  const base = `/cryoem/experiments/${experiment.id}`;
  // the parcel being added or changed, and the places typed and not saved
  const [stored, setDraft, reset] = usePageState(coreApi, `experiments.parcelDraft.${experiment.id}`, null, isDraft);
  const [places, setPlaces] = usePageState(coreApi, `experiments.places.${experiment.id}`, {}, isMap);
  const [bad, setBad] = useState({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // a draft of a parcel that has been removed since is dropped
  const draft = canManage && stored && (stored.id === 'new' || shipments.some(s => s.id === stored.id)) ? stored : null;
  const current = draft && shipments.find(s => s.id === draft.id);
  const newer = !!current && current.version !== draft.version;

  const parcels = shipments.map(s => ({ ...s, samples: lines.filter(l => l.shipment_id === s.id).length }));
  const parcelTable = useTableSort(coreApi, parcels, PARCEL_COLUMNS, 'cryoem.experiments.parcels');

  // a typed place counts while its parcel is still there
  const shownPlace = line => {
    const typed = places[line.id];
    if (!canManage || !typed) return placeOf(line);
    return { ...typed, shipment_id: shipments.some(s => s.id === Number(typed.shipment_id)) ? typed.shipment_id : '' };
  };
  // samples not taken travel only if someone has put them somewhere
  const travelling = lines.filter(l => l.decision !== 'not_taken' || l.shipment_id || l.puck || l.slot).map(l => {
    const place = shownPlace(l);
    const parcel = shipments.find(s => s.id === Number(place.shipment_id));
    return { ...l, parcel: parcel ? parcel.label : '', place };
  });
  const placeTable = useTableSort(coreApi, travelling, PLACE_COLUMNS, 'cryoem.experiments.places');
  const changed = travelling.filter(l => !samePlace(l.place, placeOf(l)));
  const taken = travelling.filter(l => l.place.puck && l.place.slot)
    .map(l => `${l.place.shipment_id}|${l.place.puck.trim().toLowerCase()}|${l.place.slot.trim().toLowerCase()}`);
  const doubled = taken.some((key, i) => taken.indexOf(key) !== i);

  const act = (sent, done) => {
    setError('');
    setBusy(true);
    sent.then(done)
      .catch(err => { setError(messageOf(err)); if (isStale(err)) onReload(); })
      .finally(() => setBusy(false));
  };
  const saveParcel = () => {
    if (Object.values(bad).some(Boolean)) { setError('A date is not complete.'); return; }
    act(draft.id === 'new' ? coreApi.api.post(`${base}/shipments`, draft) : coreApi.api.put(`${base}/shipments/${draft.id}`, draft),
      res => { reset(); onChanged(res.data); });
  };
  const removeParcel = () => {
    if (!window.confirm(`Remove "${current.label}"? The samples in it are left without a place.`)) return;
    act(coreApi.api.delete(`${base}/shipments/${current.id}`), res => { reset(); onChanged(res.data); });
  };
  const savePlaces = () => act(
    coreApi.api.put(`${base}/places`, { places: changed.map(l => ({ line_id: l.id, ...l.place })) }),
    res => { setPlaces({}); onChanged(res.data); }
  );
  const place = (line, patch) => setPlaces(all => ({ ...all, [line.id]: { ...shownPlace(line), ...patch } }));
  const open = parcel => { setError(''); setBad({}); setDraft(parcel ? { id: parcel.id, version: parcel.version, ...Object.fromEntries(FIELDS.map(k => [k, parcel[k]])) } : EMPTY); };
  const change = patch => setDraft({ ...draft, ...patch });
  const text = (key, label) => (
    <div>
      <label style={labelStyle} htmlFor={`parcel-${key}`}>{label}</label>
      <input id={`parcel-${key}`} style={inputStyle} value={draft[key]} onChange={e => change({ [key]: e.target.value })} />
    </div>
  );

  return (
    <div>
      {error && <div style={styles.error} role="alert">{error}</div>}
      <div style={styles.section}>
        <h4 style={styles.heading}>Parcels and dewars <Help coreApi={coreApi} page="experiments" anchor="shipping" label="Shipping" /></h4>
        {canManage && !draft && <div style={styles.toolbar}><button type="button" style={styles.button} onClick={() => open(null)}>+ Add parcel or dewar</button></div>}
        {draft && (
          <div>
            <div style={gridStyle}>
              {text('label', 'Label')}
              {DAYS.map(([key, label]) => (
                <div key={`${draft.id}-${key}`}>
                  <label style={labelStyle} htmlFor={`parcel-${key}`}>{label}</label>
                  <Day coreApi={coreApi} id={`parcel-${key}`} value={draft[key]} style={inputStyle}
                    onChange={value => change({ [key]: value })} onBad={value => setBad(all => ({ ...all, [key]: value }))} />
                </div>
              ))}
              {text('carrier', 'Carrier')}
              {text('tracking', 'Tracking number')}
              <div style={{ gridColumn: '1 / -1' }}>
                <label style={labelStyle} htmlFor="parcel-notes">Notes</label>
                <textarea id="parcel-notes" style={{ ...inputStyle, minHeight: '50px' }} value={draft.notes} onChange={e => change({ notes: e.target.value })} />
              </div>
            </div>
            <div style={styles.toolbar}>
              <button type="button" style={styles.button} disabled={busy} onClick={saveParcel}>{draft.id === 'new' ? 'Add' : 'Save'}</button>
              <button type="button" style={styles.smallButton} onClick={() => { reset(); setError(''); }}>{newer ? 'Load the saved one' : 'Cancel'}</button>
              <span style={{ flex: 1 }} />
              {current && <button type="button" style={{ ...styles.smallButton, color: 'var(--danger)' }} onClick={removeParcel}>Remove parcel</button>}
            </div>
          </div>
        )}
        {!shipments.length ? <div style={styles.hint}>Nothing is being sent. Leave this empty if nothing travels.</div> : (
          <div style={styles.scroll}>
            <table style={styles.table} aria-label="Parcels and dewars">
              <thead>
                <tr>
                  {PARCEL_HEADS.map(([column, label]) => <SortTh key={column} coreApi={coreApi} table={parcelTable} column={column} label={label} style={styles.th}>{label}</SortTh>)}
                  <th style={styles.th}></th>
                </tr>
              </thead>
              <tbody>
                {parcelTable.rows.map(s => (
                  <tr key={s.id}>
                    <td style={styles.td} title={s.notes}>{s.label}</td>
                    {DAYS.map(([key]) => <td key={key} style={styles.td}>{formatDate(s[key])}</td>)}
                    <td style={styles.td}>{s.carrier}</td>
                    <td style={styles.td}>{s.tracking}</td>
                    <td style={styles.td}>{s.samples}</td>
                    <td style={styles.td}>{canManage && <button type="button" style={styles.smallButton} onClick={() => open(s)}>Edit</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div style={styles.section}>
        <h4 style={styles.heading}>Which sample is where</h4>
        {!travelling.length ? <div style={styles.hint}>Add samples first, on the Samples sub-tab.</div> : (
          <>
            <div style={styles.scroll}>
              <table style={styles.table} aria-label="Which sample is where">
                <thead>
                  <tr>{PLACE_HEADS.map(([column, label]) => <SortTh key={column} coreApi={coreApi} table={placeTable} column={column} label={label} style={styles.th}>{label}</SortTh>)}</tr>
                </thead>
                <tbody>
                  {placeTable.rows.map(l => (
                    <tr key={l.id}>
                      <td style={styles.td}>{l.name}</td>
                      <td style={styles.td}>{wordOf(DECISIONS, l.decision)}</td>
                      <td style={styles.td}>
                        {canManage ? (
                          <select style={styles.input} value={l.place.shipment_id} aria-label={`Parcel of ${l.name}`}
                            onChange={e => place(l, { shipment_id: e.target.value ? Number(e.target.value) : '' })}>
                            <option value="">None</option>
                            {shipments.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                          </select>
                        ) : l.parcel}
                      </td>
                      {[['puck', 'Puck'], ['slot', 'Slot']].map(([key, label]) => (
                        <td key={key} style={styles.td}>
                          {canManage
                            ? <input style={shortStyle} value={l.place[key]} aria-label={`${label} of ${l.name}`} onChange={e => place(l, { [key]: e.target.value })} />
                            : l[key]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {doubled && <div style={styles.warn} role="status">Two samples are in the same puck and slot.</div>}
            {canManage && (
              <div style={styles.toolbar}>
                <button type="button" style={styles.button} disabled={busy || !changed.length} onClick={savePlaces}>Save places</button>
                {changed.length > 0 && <button type="button" style={styles.smallButton} onClick={() => setPlaces({})}>Undo changes</button>}
                {changed.length > 0 && <span style={styles.hint}>not saved</span>}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default ExperimentShipping;
