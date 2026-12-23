// The Grid boxes page: the online version of the paper grid box form. One box
// holds up to four grids made the same way. Core's page access decides who sees
// the page and who changes things; the backend enforces it. Which puck and
// position a box is stored in is Lab's record and is only shown here.
//
// Page state, per user: the search and sort, the filter on archived boxes, and
// the open form with everything typed in it.
import React, { useCallback, useEffect, useState } from 'react';
import BoxPicture from './BoxPicture';
import { isStale, messageOf } from '../experimentFormat';
import {
  HOLE_SIZES, SPACINGS, MESHES, GRID_MAKES, METALS, POLARITIES, DEVICES, SIDES, BLOT_MODES, SURFACES,
  BOX_TYPES, typeWord, newBox, boxDraft, isBoxDraft, storageText
} from '../gridBoxFormat';

const COLUMNS = {
  type: { value: b => typeWord(b), type: 'text' },
  number: { value: b => b.number, type: 'text' },
  user: { value: b => b.user_name, type: 'text' },
  group: { value: b => b.group_name, type: 'text' },
  sample: { value: b => b.sample_name, type: 'text' },
  grid: { value: b => b.grid_type, type: 'text' },
  device: { value: b => b.device_label, type: 'text' },
  storage: { value: b => storageText(b), type: 'text' },
  experiments: { value: b => b.experiments, type: 'number' }
};
const GREY = '#9AA0A6';
const HEADS = [['type', 'Type'], ['number', 'Box'], ['user', 'User'], ['group', 'Group'], ['sample', 'Sample'], ['grid', 'Grid'],
  ['device', 'Device'], ['storage', 'Stored in'], ['experiments', 'Experiments']];

// `embedded` is the Storage tab's use of this window: no list and no toolbar, only the box window, opened
// for the box in `openRequest` ({ id }) and reporting back with onOpened() and onChanged() (a save, a clear, a delete)
function GridBoxesTab({ coreApi, canManage, embedded = false, openRequest = null, onOpened, onChanged }) {
  const [draft, setDraft] = coreApi.usePageState(embedded ? 'cryoem.storage.boxdraft' : 'cryoem.gridboxes.draft', null, isBoxDraft);
  const [showArchived, setShowArchived] = coreApi.usePageState('cryoem.gridboxes.archived', false, v => typeof v === 'boolean');
  const [data, setData] = useState(null);
  const [samples, setSamples] = useState([]);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState([]);
  const [opened, setOpened] = useState(null);
  const { userData } = coreApi.useAuth();
  const me = userData && userData.user ? { id: Number(userData.user.id), group_id: userData.user.group_id || null } : {};
  const { UserPicker, GroupPicker } = coreApi.ui;

  const load = useCallback(() => coreApi.api.get('/cryoem/gridboxes')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    coreApi.api.get('/cryoem/gridboxes/sample-choices').then(res => setSamples(res.data)).catch(() => setSamples([]));
  }, [coreApi.api]);

  // the Storage tab asks for a box's window: read the boxes again so that the window opens on the saved box
  useEffect(() => {
    if (!embedded || !openRequest) return;
    coreApi.api.get('/cryoem/gridboxes')
      .then(res => {
        setData(res.data); setError('');
        const box = res.data.boxes.find(b => b.id === openRequest.id);
        if (box) { setFormError(''); setDraft(boxDraft(box)); } else setError('That grid box is not there any more.');
      })
      .catch(err => setError(messageOf(err)))
      .finally(() => { if (onOpened) onOpened(); });
  }, [embedded, openRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // the clearings of the box in the window (who and when)
  const openId = draft && draft.id ? draft.id : null;
  const loadHistory = useCallback(() => (openId
    ? coreApi.api.get(`/cryoem/gridboxes/${openId}/clearings`).then(res => setHistory(res.data)).catch(() => setHistory([]))
    : Promise.resolve(setHistory([]))), [coreApi.api, openId]);
  useEffect(() => { loadHistory(); }, [loadHistory]);

  const all = (data && data.boxes) || [];
  const shown = all.filter(b => showArchived || !b.archived);
  const search = coreApi.useSearchedRows(shown, { rememberAs: 'cryoem.gridboxes.search',
    text: b => [typeWord(b), b.number, b.user_name, b.group_name, b.sample_name, b.grid_type, b.device_label, storageText(b), b.notes].join(' ') });
  const table = coreApi.useSortedRows(search.rows, COLUMNS, { rememberAs: 'cryoem.gridboxes.list', defaultSort: null });

  if (!data) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;

  const defaults = data.defaults;
  // a colour of the Setup list (the real box's colour: data, not a style); none is grey
  const boxColour = id => ((data.colours || []).find(c => c.id === id) || {}).colour || null;
  const change = patch => setDraft({ ...draft, ...patch });
  const changeDevice = patch => setDraft({ ...draft, device_settings: { ...draft.device_settings, ...patch } });
  const changeGrid = (position, patch) => setDraft({ ...draft, grids: draft.grids.map(g => (g.position === position ? { ...g, ...patch } : g)) });
  const cancel = () => { setDraft(null); setFormError(''); };
  // Add: when something was searched for and no box matches, the search text is the new box's number (its name for a 4 clipped box)
  const addBox = () => {
    setFormError('');
    const typed = String(search.query || '').trim().slice(0, 40);
    setDraft({ ...newBox(defaults, me), number: typed && !search.rows.length ? typed : '' });
  };
  const edit = box => { setFormError(''); setDraft(boxDraft(box)); };
  const current = draft && draft.id ? all.find(b => b.id === draft.id) : null;

  // a 4 clipped box holds four clipped grids
  function changeType(type) {
    change({ box_type: type, grids: type === 'clipped4' ? draft.grids.map(g => ({ ...g, clipped: true })) : draft.grids });
  }

  function chooseDevice(device) {
    change({ device, device_settings: device ? { ...defaults.device[device] } : {} });
  }

  function save() {
    setBusy(true);
    const sent = draft.id ? coreApi.api.put(`/cryoem/gridboxes/${draft.id}`, draft) : coreApi.api.post('/cryoem/gridboxes', draft);
    sent.then(res => { setData(res.data); setDraft(null); setFormError(''); if (onChanged) onChanged(); })
      .catch(err => { setFormError(messageOf(err)); if (isStale(err)) load(); })
      .finally(() => setBusy(false));
  }

  // permanent: the box goes from every experiment that has it
  function remove() {
    if (!window.confirm('Delete this grid box for good? It is taken out of every experiment that has it, and cannot be brought back.')) return;
    setBusy(true);
    coreApi.api.delete(`/cryoem/gridboxes/${draft.id}`)
      .then(() => { setDraft(null); setFormError(''); if (onChanged) onChanged(); return load(); })
      .catch(err => setFormError(messageOf(err)))
      .finally(() => setBusy(false));
  }

  // Clear: at once, nothing is deleted; what was in the box is kept in its history with who and when
  function clearBox(id, done) {
    setBusy(true);
    coreApi.api.post(`/cryoem/gridboxes/${id}/clear`)
      .then(res => { setData(res.data); setError(''); if (onChanged) onChanged(); if (done) done(); })
      .catch(err => { const m = messageOf(err); if (done) setFormError(m); else setError(m); })
      .finally(() => setBusy(false));
  }
  const openClearing = clearing => coreApi.api.get(`/cryoem/gridboxes/${draft.id}/clearings/${clearing.id}`)
    .then(res => setOpened(res.data)).catch(err => setFormError(messageOf(err)));

  const field = (label, control, tip) => (
    <div className="mff-field">
      <label className="mff-label">{tip ? <coreApi.ui.HelpTip module="cryoem" tab="gridboxes" tipKey={tip}>{label}</coreApi.ui.HelpTip> : label}</label>
      {control}
    </div>
  );
  const text = (key, extra = {}) => (
    <input className="mff-input mff-input-block" value={draft[key]} onChange={e => change({ [key]: e.target.value })} {...extra} />
  );
  const pick = (key, values, labelOf = v => v) => (
    <select className="mff-input mff-input-block" value={draft[key]} onChange={e => change({ [key]: e.target.value })}>
      <option value="">Not said</option>
      {values.map(v => (Array.isArray(v) ? <option key={v[0]} value={v[0]}>{v[1]}</option> : <option key={v} value={v}>{labelOf(v)}</option>))}
    </select>
  );
  const numeric = (value, onChange, step = 'any') => (
    <input className="mff-input mff-input-block" type="number" step={step} min="0" value={value} onChange={e => onChange(e.target.value)} />
  );
  const ds = draft ? draft.device_settings : {};
  const deviceNumber = (key, label, tip) => field(label, numeric(ds[key] === undefined ? '' : ds[key], v => changeDevice({ [key]: v })), tip);
  const deviceChoice = (key, label, values) => field(label, (
    <select className="mff-input mff-input-block" value={ds[key] || ''} onChange={e => changeDevice({ [key]: e.target.value })}>
      {values.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  ));

  return (
    <div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {!embedded && (
        <>
      <div className="mff-toolbar">
        {canManage && <button type="button" className="mff-btn mff-btn-primary" onClick={addBox}>+ Add grid box</button>}
        <coreApi.ui.SearchBox search={search} placeholder="Search box, person, sample…" />
        <label className="mff-label" htmlFor="gridbox-sort" style={{ margin: 0 }}>
          <coreApi.ui.HelpTip module="cryoem" tab="gridboxes" tipKey="sortby">Sort by</coreApi.ui.HelpTip>
        </label>
        <select id="gridbox-sort" className="mff-input" value={table.sort && table.sort.column ? table.sort.column : ''}
          onChange={e => e.target.value && table.toggle(e.target.value, table.sort && table.sort.direction ? table.sort.direction : 'asc')}>
          {!(table.sort && table.sort.column) && <option value="">Order of adding</option>}
          {HEADS.map(([column, label]) => <option key={column} value={column}>{label}</option>)}
        </select>
        {['asc', 'desc'].map(direction => (
          <button key={direction} type="button" className="mff-btn mff-btn-small" aria-pressed={!!table.sort && table.sort.direction === direction}
            aria-label={`Sort ${direction === 'asc' ? 'ascending' : 'descending'}`} title={direction === 'asc' ? 'Ascending' : 'Descending'}
            onClick={() => table.toggle(table.sort && table.sort.column ? table.sort.column : 'number', direction)}>
            {direction === 'asc' ? '↑' : '↓'}
          </button>
        ))}
        <label className="mff-check">
          <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
          Show archived
        </label>
      </div>
      {!all.length && <div className="mff-empty">No grid boxes yet.</div>}
      {!!all.length && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '12px', marginTop: '12px' }}>
          {table.rows.map(b => (
            <div key={b.id} className={`mff-box${b.archived ? ' mff-row-off' : ''}`} style={{ display: 'flex', flexDirection: 'column', gap: '6px', margin: 0 }}>
              <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                <BoxPicture coreApi={coreApi} box={b} small />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="mff-card-title" style={{ fontSize: '1.05rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={b.number}>{b.number}</div>
                  <div className="mff-meta" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {typeWord(b)}{b.colour_name ? `, ${b.colour_name}` : ''}
                    {b.archived && <span className="mff-chip mff-chip-muted"> archived</span>}
                  </div>
                </div>
              </div>
              <dl className="mff-facts" style={{ margin: 0 }}>
                {[['User', b.user_name], ['Group', b.group_name], ['Sample', b.sample_name], ['Device', b.device_label],
                  ['Stored in', storageText(b)], ['Experiments', b.experiments]].map(([label, value]) => (
                  <React.Fragment key={label}><dt>{label}</dt><dd>{value === '' || value === null ? '–' : value}</dd></React.Fragment>
                ))}
              </dl>
              <div className="mff-actions" style={{ justifyContent: 'flex-start', marginTop: 'auto' }}>
                <button type="button" className="mff-btn mff-btn-small" onClick={() => edit(b)}>{canManage && b.can_change ? 'Edit' : 'Details'}</button>
                {canManage && b.can_change && (
                  <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={() => clearBox(b.id)}>Clear</button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
        </>
      )}
      {draft && (() => {
        const readOnly = !canManage || (draft.id && current && !current.can_change);
        // Add holds the box's own fields only; its grids, grid type, glow discharge and freezing device are in Edit
        const adding = !draft.id;
        return (
          <coreApi.ui.Dialog title={draft.id ? `${typeWord(draft)} ${draft.number}` : 'Add grid box'} width={adding ? 640 : 1100} onClose={cancel}
            actions={[
              ...(draft.id && !readOnly ? [<button key="delete" type="button" className="mff-btn mff-btn-danger" disabled={busy} onClick={remove}>Delete</button>] : []),
              ...(draft.id && !readOnly ? [<button key="clear" type="button" className="mff-btn" disabled={busy} title="Dispose of the sample on this box; the box and its grids stay"
                onClick={() => clearBox(draft.id, () => { setDraft(null); setFormError(''); loadHistory(); })}>Clear</button>] : []),
              ...(current && current.version !== draft.version
                ? [<button key="load" type="button" className="mff-btn" onClick={() => edit(current)}>Load the saved one</button>] : []),
              <button key="cancel" type="button" className="mff-btn" onClick={cancel}>{readOnly ? 'Close' : 'Cancel'}</button>,
              ...(readOnly ? [] : [<button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>Save grid box</button>])
            ]}>
            <fieldset disabled={!!readOnly} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
              <h4 className="mff-box-title">Whose and what</h4>
              <div className="mff-form-grid">
                {field('Kind of grid box', (
                  <select className="mff-input mff-input-block" value={draft.box_type || 'standard'} onChange={e => changeType(e.target.value)}>
                    {BOX_TYPES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ), 'box_type')}
                {field(draft.box_type === 'clipped4' ? 'Name of the grid box' : 'Grid box number', text('number'), draft.box_type === 'clipped4' ? 'name' : 'number')}
                {field('Colour of the box', (
                  <div className="mff-toolbar" style={{ flexWrap: 'nowrap' }}>
                    <span aria-hidden="true" style={{
                      display: 'inline-block', width: '22px', height: '22px', borderRadius: '4px', flex: '0 0 auto',
                      border: '1px solid var(--line)', background: boxColour(draft.colour_id) || GREY
                    }} />
                    <select className="mff-input mff-input-block" value={draft.colour_id || ''}
                      onChange={e => change({ colour_id: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">Grey (no colour)</option>
                      {(data.colours || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                ), 'colour')}
                {field('User', <UserPicker mode="single" value={draft.user_id} onChange={id => change({ user_id: id })} placeholder="Choose the user" />)}
                {field('Group', <GroupPicker value={draft.group_id} onChange={id => change({ group_id: id })} />)}
                {!adding && field('Sample', (
                  <select className="mff-input mff-input-block" value={draft.sample_id || ''} onChange={e => change({ sample_id: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">No sample chosen</option>
                    {draft.sample_id && !samples.some(s => s.id === draft.sample_id) && <option value={draft.sample_id}>{current ? current.sample_name : 'Sample'}</option>}
                    {samples.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                ), 'sample')}
                {!adding && field('Stored in', <div className="mff-hint">{current && current.storage ? storageText(current) : 'Not in a puck. The puck and position are set in Lab.'}</div>, 'storage')}
              </div>

              {!adding && (
                <>
              <h4 className="mff-box-title">Grid type</h4>
              <div className="mff-form-grid">
                {field('Hole size (µm)', pick('hole_size', HOLE_SIZES))}
                {field('Spacing (µm)', pick('spacing', SPACINGS))}
                {field('Mesh', pick('mesh', MESHES))}
                {field('Grid', pick('grid_make', GRID_MAKES))}
                {draft.grid_make === 'other' && field('What grid', text('grid_make_other'))}
                {field('Au or Cu', pick('grid_metal', METALS))}
                {field('Side the sample goes on', pick('side', SIDES), 'side')}
              </div>

              <h4 className="mff-box-title">Glow discharge</h4>
              <div className="mff-form-grid">
                {field('Polarity', pick('glow_polarity', POLARITIES))}
                {field('Current (mA)', numeric(draft.glow_current_ma, v => change({ glow_current_ma: v })))}
                {field('Glow time (s)', numeric(draft.glow_time_s, v => change({ glow_time_s: v })))}
                {field('Hold time (s)', numeric(draft.glow_hold_s, v => change({ glow_hold_s: v })))}
                {field('Pressure (mbar)', numeric(draft.glow_pressure_mbar, v => change({ glow_pressure_mbar: v })))}
              </div>

              <h4 className="mff-box-title">Freezing device</h4>
              <div className="mff-form-grid">
                {field('Device', (
                  <select className="mff-input mff-input-block" value={draft.device} onChange={e => chooseDevice(e.target.value)}>
                    <option value="">Not said</option>
                    {DEVICES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                ))}
                {draft.device === 'vitrobot' && (
                  <>
                    {deviceNumber('sample_volume_ul', 'Sample volume (µl)')}
                    {deviceNumber('humidity_pct', 'Humidity (%)')}
                    {deviceNumber('temperature_c', 'Temperature (°C)')}
                  </>
                )}
                {draft.device === 'gp2' && (
                  <>
                    {deviceNumber('chamber_temperature_c', 'Chamber temperature (°C)')}
                    {deviceNumber('humidity_pct', 'Humidity (%)')}
                    {deviceNumber('preblot_s', 'Pre-blotting time (s)')}
                    {deviceChoice('blot_mode', 'Blotting mode', BLOT_MODES)}
                    {deviceNumber('blot_s', 'Blot time (s)')}
                    {ds.blot_mode === 'single_sensor'
                      ? deviceNumber('sensor_move_mm', 'Additional move of the sensor (mm)')
                      : deviceNumber('blot_position_mm', 'Blot position (mm)')}
                    {deviceNumber('blots_per_side', 'Number of blots per side')}
                    {deviceChoice('side_applied', 'Side the sample is applied', SURFACES)}
                    {deviceChoice('side_blotted', 'Side blotted', SURFACES)}
                    {deviceNumber('postblot_s', 'Post-blotting time (s)')}
                    {field('Automatic plunge', (
                      <label className="mff-check">
                        <input type="checkbox" checked={ds.auto_plunge !== false} onChange={e => changeDevice({ auto_plunge: e.target.checked })} />
                        Plunge automatically
                      </label>
                    ))}
                  </>
                )}
              </div>

              <h4 className="mff-box-title">Grids <coreApi.ui.HelpIcon module="cryoem" page="gridboxes" anchor="grids" label="Grids" /></h4>
              <div className="mff-toolbar" style={{ alignItems: 'flex-start' }}>
              <div className="mff-table-wrap" style={{ flex: 1 }}>
                <table className="mff-table mff-table-compact">
                  <thead>
                    <tr>
                      <th>Position</th>
                      {draft.device === 'vitrobot' && <><th>Wait time (s)</th><th>Blot time (s)</th><th>Blot force</th></>}
                      <th>Conditions</th><th>Clipped</th><th>Note</th>
                    </tr>
                  </thead>
                  <tbody>
                    {draft.grids.map(g => (
                      <tr key={g.position}>
                        <td className="mff-num">{g.position}</td>
                        {draft.device === 'vitrobot' && (
                          <>
                            <td>{numeric(g.wait_s, v => changeGrid(g.position, { wait_s: v }))}</td>
                            <td>{numeric(g.blot_s, v => changeGrid(g.position, { blot_s: v }))}</td>
                            <td>{numeric(g.blot_force, v => changeGrid(g.position, { blot_force: v }))}</td>
                          </>
                        )}
                        <td><input className="mff-input mff-input-block" value={g.conditions} aria-label={`Conditions, position ${g.position}`}
                          onChange={e => changeGrid(g.position, { conditions: e.target.value })} /></td>
                        <td>
                          <select className="mff-input" value={g.clipped === null ? '' : g.clipped ? '1' : '0'} aria-label={`Clipped, position ${g.position}`}
                            disabled={draft.box_type === 'clipped4'} onChange={e => changeGrid(g.position, { clipped: e.target.value === '' ? null : e.target.value === '1' })}>
                            <option value="">Not said</option>
                            <option value="1">Clipped</option>
                            <option value="0">Unclipped</option>
                          </select>
                        </td>
                        <td><input className="mff-input mff-input-block" value={g.note} aria-label={`Note, position ${g.position}`}
                          onChange={e => changeGrid(g.position, { note: e.target.value })} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <BoxPicture coreApi={coreApi} box={{
                number: draft.number,
                box_type: draft.box_type,
                colour: boxColour(draft.colour_id),
                sample_name: (samples.find(s => s.id === draft.sample_id) || {}).name || (current ? current.sample_name : ''),
                grids: draft.grids
              }} />
              </div>
                </>
              )}

              {!adding && (
                <div className="mff-field">
                  <label className="mff-label">
                    <coreApi.ui.HelpTip module="cryoem" tab="gridboxes" tipKey="clearings">Clearings</coreApi.ui.HelpTip>
                  </label>
                  {!history.length && <div className="mff-hint">This box has not been cleared.</div>}
                  {history.map(c => (
                    <div key={c.id} className="mff-toolbar">
                      <span>Cleared {coreApi.dates.formatDateTime(c.cleared_at)} by {c.cleared_by_name}</span>
                      <button type="button" className="mff-btn mff-btn-small" onClick={() => openClearing(c)}>Open</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="mff-field">
                <label className="mff-label" htmlFor="gridbox-notes">Notes</label>
                <textarea id="gridbox-notes" className="mff-input mff-input-block" style={{ minHeight: '60px' }} value={draft.notes} onChange={e => change({ notes: e.target.value })} />
              </div>
              {draft.id && (
                <label className="mff-check">
                  <input type="checkbox" checked={!!draft.archived} onChange={e => change({ archived: e.target.checked })} />
                  Archived (used up or thrown away; not offered to Lab)
                </label>
              )}
            </fieldset>
            {formError && <div className="mff-error" role="alert">{formError}</div>}
          </coreApi.ui.Dialog>
        );
      })()}
      {opened && <ClearingView coreApi={coreApi} clearing={opened} onClose={() => setOpened(null)} />}
    </div>
  );
}

// what a box held when it was cleared: read only, kept for documentation
function ClearingView({ coreApi, clearing, onClose }) {
  const b = clearing.snapshot || {};
  const said = v => (v === null || v === undefined || v === '' ? 'Not said' : String(v));
  return (
    <coreApi.ui.Dialog title={`Disposed ${coreApi.dates.formatDateTime(clearing.cleared_at)}: ${clearing.box_number}`} width={820} onClose={onClose}
      actions={[<button key="close" type="button" className="mff-btn" onClick={onClose}>Close</button>]}>
      <div className="mff-hint">Cleared {coreApi.dates.formatDateTime(clearing.cleared_at)} by {clearing.cleared_by_name}. This record cannot be changed.</div>
      <div className="mff-form-grid">
        <div className="mff-field"><label className="mff-label">Sample</label><div>{said(b.sample_name)}</div></div>
        <div className="mff-field"><label className="mff-label">Grid type</label><div>{said(b.grid_type)}</div></div>
        <div className="mff-field"><label className="mff-label">Side the sample went on</label><div>{said(b.side)}</div></div>
        <div className="mff-field"><label className="mff-label">Freezing device</label><div>{said(b.device_label)}</div></div>
        <div className="mff-field"><label className="mff-label">Glow discharge</label>
          <div>{[b.glow_polarity, b.glow_current_ma !== null && b.glow_current_ma !== undefined ? `${b.glow_current_ma} mA` : '', b.glow_time_s !== null && b.glow_time_s !== undefined ? `${b.glow_time_s} s` : '',
            b.glow_hold_s !== null && b.glow_hold_s !== undefined ? `${b.glow_hold_s} s hold` : '', b.glow_pressure_mbar !== null && b.glow_pressure_mbar !== undefined ? `${b.glow_pressure_mbar} mbar` : ''].filter(Boolean).join(', ') || 'Not said'}</div></div>
        <div className="mff-field"><label className="mff-label">Device settings</label>
          <div>{Object.entries(b.device_settings || {}).filter(([, v]) => v !== null && v !== '').map(([k, v]) => `${k.replace(/_/g, ' ')}: ${v}`).join(', ') || 'Not said'}</div></div>
      </div>
      <div className="mff-table-wrap">
        <table className="mff-table mff-table-compact">
          <thead><tr><th>Position</th><th>Clipped</th><th>Wait (s)</th><th>Blot (s)</th><th>Blot force</th><th>Conditions</th><th>Note</th></tr></thead>
          <tbody>
            {(b.grids || []).map(g => (
              <tr key={g.position}>
                <td className="mff-num">{g.position}</td>
                <td>{g.clipped === null || g.clipped === undefined ? 'Not said' : g.clipped ? 'Clipped' : 'Unclipped'}</td>
                <td>{said(g.wait_s)}</td><td>{said(g.blot_s)}</td><td>{said(g.blot_force)}</td><td>{g.conditions}</td><td>{g.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {b.notes && <div className="mff-field"><label className="mff-label">Notes of the box</label><div>{b.notes}</div></div>}
    </coreApi.ui.Dialog>
  );
}

export default GridBoxesTab;
