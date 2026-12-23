// The Storage tab: where the cryo-EM pucks are kept, as one column of slots with
// the top slot at the top and slot 1 at the bottom. Every puck is drawn as the
// puck seen from above (core's PuckDiagram) with its number and where it is now; on the shelf from the side, stacked from slot 1 at the bottom.
// A puck is dragged from "Pucks in no slot" into an empty slot, from slot to slot,
// and out of the shelf back to "no slot"; a drop saves at once. A checked-out
// puck (Lab status in_use) cannot be put in a slot. Lab keeps the pucks, the
// shelves and the wells (this module only asks it); clicking a puck shows the
// grid boxes in its wells. Next to the clicked puck is a pool of the grid boxes that are
// in no well: drag one onto a well and it snaps in (saved at once through Lab, which keeps
// that record), drag a box out of a well back to the pool to empty the well, or from well
// to well to move it. Editing a slot or a shelf opens a window.
//
// The drag and the drops are core's DragItem and DropZone (MFF-core 0.1.433); the side view needs 0.1.435 and dragging boxes onto the wells needs 0.1.436 and the 4 clipped box 0.1.437.
//
// Page state, per user: the selected puck and the open window with what is typed.
import React, { useCallback, useEffect, useState } from 'react';
import BoxPicture from './BoxPicture';
import GridBoxesTab from './GridBoxesTab';
import { isStale, messageOf } from '../experimentFormat';

const isSelected = v => v === null || (typeof v === 'object' && (Number.isInteger(v.puckId) || (Number.isInteger(v.shelfId) && Number.isInteger(v.slot))));
const isDraft = v => v === null || (typeof v === 'object' && Number.isInteger(v.shelf_id) && Number.isInteger(v.slot));
const isShelfDraft = v => v === null || (typeof v === 'object' && typeof v.name === 'string' && typeof v.slots === 'string');

const isPuckDraft = v => v === null || (typeof v === 'object' && Number.isInteger(v.id) && typeof v.number === 'string');
// what Lab allows for a puck: kinds (wells) and states
const PUCK_KINDS = [['mitegen-gen2-cryoem', 'MiTeGen puck (12 places)'], ['moldim-cryoem', 'Molecular Dimensions puck (11 places)']];
const PUCK_STATES = [['available', 'Available'], ['in_use', 'Checked out'], ['maintenance', 'In maintenance'], ['retired', 'Retired'], ['broken', 'Broken']];
const puckDraftOf = puck => ({
  id: puck.id, number: puck.number || '', barcode: puck.barcode || '', kind: puck.kind || 'mitegen-gen2-cryoem',
  status: puck.status || 'available', notes: puck.notes || '', version: puck.version === undefined ? null : puck.version
});

const rowStyle = selected => ({
  display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 12px', cursor: 'pointer',
  border: '1px solid var(--line)', borderRadius: '6px', background: selected ? 'var(--surface-alt)' : 'var(--surface)',
  boxShadow: selected ? 'inset 3px 0 0 var(--brand)' : 'none'
});

// what core's puck drawing is given for one puck
// `movable`: the box in a well can be picked up and dragged (to another well or to the pool)
export function wellsOf(puck, movable) {
  const out = {};
  for (const w of puck.positions || []) {
    if (w.box_id === null && !w.number) continue;
    out[w.position] = { ...(w.box_type === 'clipped4' ? { kind: 'clipped4', boxName: w.number } : {}), boxNumber: w.number, colour: w.colour || null, clipped: w.clipped || [], unclipped: w.unclipped || [], label: w.sample_name || '' };
    if (movable && w.box_id !== null) {
      out[w.position].drag = { type: BOX_DRAG, id: w.box_id, data: { from: w.position }, label: `Grid box ${w.number}` };
    }
  }
  return out;
}

const PUCK_SIZE = 92;
// on the shelf a puck is seen from the side (the drawing is 1 : 0.36, width : height)
const SIDE_SIZE = 190;
const DRAG = 'puck';
const BOX_DRAG = 'gridbox';

// one puck seen from above, with its number and where it is now; dragged when `drag`
function PuckTile({ coreApi, puck, drag, side }) {
  const { PuckDiagram, DragItem } = coreApi.ui;
  return (
    <DragItem type={DRAG} id={puck.id} label={`Puck ${puck.number}`} disabled={!drag}
      style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: drag ? 'grab' : 'pointer', minWidth: 0 }}>
      <div style={{ flex: '0 0 auto', pointerEvents: 'none' }}>
        <PuckDiagram kind={puck.kind} positions={wellsOf(puck)} size={side ? SIDE_SIZE : PUCK_SIZE} caption={puck.number} view={side ? 'side' : 'top'} />
      </div>
      <div style={{ minWidth: 0 }}>
        <strong>{puck.number}</strong>
        {puck.checked_out && <span className="mff-chip mff-chip-warn" style={{ marginLeft: '6px' }} title="Checked out: it cannot be put in a slot">Checked out</span>}
        <div className="mff-hint">{(puck.positions || []).filter(w => w.box_id !== null || w.number).length} grid boxes</div>
        {/* the puck's note, one or two lines, the whole text on hover; nothing when there is none */}
        {puck.notes && (
          <div className="mff-hint" title={puck.notes} style={{
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'pre-line'
          }}>{puck.notes}</div>
        )}
      </div>
    </DragItem>
  );
}

function StorageTab({ coreApi, canManage }) {
  const [selected, setSelected] = coreApi.usePageState('cryoem.storage.selected', null, isSelected);
  const [draft, setDraft] = coreApi.usePageState('cryoem.storage.draft', null, isDraft);
  const [shelfDraft, setShelfDraft] = coreApi.usePageState('cryoem.storage.shelfDraft', null, isShelfDraft);
  const [puckDraft, setPuckDraft] = coreApi.usePageState('cryoem.storage.puckDraft', null, isPuckDraft);
  const [boxes, setBoxes] = useState([]);
  const [boxRequest, setBoxRequest] = useState(null);
  const [puckLog, setPuckLog] = useState([]);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [well, setWell] = useState(null);
  const { PuckDiagram } = coreApi.ui;

  const load = useCallback(() => coreApi.api.get('/cryoem/storage')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api]);
  useEffect(() => { load(); }, [load]);
  const loadBoxes = useCallback(() => coreApi.api.get('/cryoem/storage/box-choices').then(res => setBoxes(res.data)).catch(() => setBoxes([])), [coreApi.api]);
  useEffect(() => { loadBoxes(); }, [loadBoxes]);
  // a box was saved, cleared or deleted in its window: read the Storage view again, the selected puck and place stay
  const boxChanged = () => { load(); loadBoxes(); };
  // Clear a box from here: at once, as on the Grid boxes tab
  // the clearings of the puck in the Edit window
  const logId = puckDraft ? puckDraft.id : null;
  const loadLog = useCallback(() => (logId
    ? coreApi.api.get(`/cryoem/storage/pucks/${logId}/clearings`).then(res => setPuckLog(res.data)).catch(() => setPuckLog([]))
    : Promise.resolve(setPuckLog([]))), [coreApi.api, logId]);
  useEffect(() => { loadLog(); }, [loadLog]);
  // Clear a puck: all its grid boxes go back to the pool, at once (nothing is disposed of)
  const clearPuck = id => {
    setBusy(true);
    return coreApi.api.post(`/cryoem/storage/pucks/${id}/clear`)
      .then(() => setError(''))
      .catch(err => setError(messageOf(err)))
      .finally(() => { setBusy(false); boxChanged(); });
  };
  const clearBox = id => coreApi.api.post(`/cryoem/gridboxes/${id}/clear`).then(boxChanged).catch(err => setError(messageOf(err)));

  if (!data) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
  if (!PuckDiagram || !coreApi.ui.DragItem || !coreApi.ui.DropZone) return <div className="mff-hint">The Storage tab needs MFF-core 0.1.436.</div>;

  const shelves = data.shelves || [];
  const loose = data.loose || [];
  const slotOf = (shelfId, slot) => ((shelves.find(s => s.id === shelfId) || { slots: [] }).slots.find(s => s.slot === slot)) || null;
  // the puck on show: one in a slot, or one in no slot
  const chosenSlot = selected && selected.shelfId !== undefined ? slotOf(selected.shelfId, selected.slot) : null;
  const puck = chosenSlot ? chosenSlot.puck : (selected && selected.puckId !== undefined ? loose.find(p => p.id === selected.puckId) || null : null);
  const showing = !!(chosenSlot || (selected && selected.puckId !== undefined));
  const select = value => { setSelected(value); setWell(null); };
  const closeAll = () => { setDraft(null); setShelfDraft(null); setPuckDraft(null); setFormError(''); };
  const openPuck = p => { setFormError(''); setPuckDraft(puckDraftOf(p)); };
  const changePuck = patch => setPuckDraft({ ...puckDraft, ...patch });
  const savePuck = () => run(() => coreApi.api.put(`/cryoem/storage/pucks/${puckDraft.id}`, puckDraft), setPuckDraft);
  const change = patch => setDraft({ ...draft, ...patch });
  const open = (shelf, slot) => {
    setFormError('');
    setDraft({ shelf_id: shelf.id, slot: slot.slot, puck_id: slot.puck ? slot.puck.id : null, had: slot.puck ? slot.puck.id : null });
  };
  const edited = draft ? slotOf(draft.shelf_id, draft.slot) : null;

  // runs a save: closes the window, reads again; a refusal stays in the window
  async function run(act, done) {
    setBusy(true);
    try {
      await act();
      done(null);
      setFormError('');
      await load();
    } catch (err) {
      setFormError(messageOf(err));
      if (isStale(err) || (err.response && err.response.status === 409)) load();
    } finally {
      setBusy(false);
    }
  }

  // the puck of the slot: put in, moved here, or taken out
  const save = () => run(async () => {
    if (draft.puck_id !== draft.had) {
      await coreApi.api.put('/cryoem/storage/slots', { shelf_id: draft.shelf_id, slot: draft.slot, puck_id: draft.puck_id });
    }
  }, setDraft);

  // every box that Lab says is in a well: id -> where
  const placed = new Map();
  for (const p of [...loose, ...shelves.flatMap(sh => sh.slots).map(sl => sl.puck).filter(Boolean)]) {
    for (const w of p.positions || []) if (w.box_id !== null) placed.set(w.box_id, { puck: p.number, position: w.position, puck_id: p.id });
  }
  // the grid boxes that are in no well: the pool
  const pool = boxes.filter(b => !placed.has(b.id));

  // one change of the displayed puck's wells; Lab's refusal shows in red and the list is read again
  async function changeWells(act) {
    setBusy(true);
    try {
      await act();
      setError('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
      await load();
    }
  }
  const putWell = async (target, position, boxId, version) => {
    const res = await coreApi.api.put(`/cryoem/storage/pucks/${target.id}/wells/${position}`, { box_id: boxId, version });
    return res.data.version;
  };
  // a box dropped on well `position` of the displayed puck: from the pool, or from another well of it
  const dropOnWell = (target, position, item) => {
    if (!canManage || !target || !/^\d+$/.test(String(item.id))) return null;
    const boxId = Number(item.id);
    const from = item.data && Number.isInteger(item.data.from) ? item.data.from : null;
    if (from === position) return null;
    return changeWells(async () => {
      let version = target.version === undefined ? null : target.version;
      // a box leaves its old well first: Lab does not take one box in two wells of a puck
      if (from !== null) version = await putWell(target, from, null, version);
      try {
        await putWell(target, position, boxId, version);
      } catch (err) {
        if (from !== null) await putWell(target, from, boxId, null).catch(() => null);
        throw err;
      }
    });
  };
  // a box dragged from a well back to the pool empties that well
  const dropOnPool = (target, item) => {
    if (!canManage || !target || !item.data || !Number.isInteger(item.data.from)) return null;
    return changeWells(async () => { await putWell(target, item.data.from, null, target.version === undefined ? null : target.version); });
  };

  const saveShelf = () => run(async () => {
    const body = { name: shelfDraft.name, slots: Number(shelfDraft.slots) };
    if (shelfDraft.id) await coreApi.api.put(`/cryoem/storage/shelves/${shelfDraft.id}`, body);
    else await coreApi.api.post('/cryoem/storage/shelves', body);
  }, setShelfDraft);

  // where a puck is now: { shelf, slot } or null (in no slot)
  const placeOf = id => {
    for (const shelf of shelves) for (const slot of shelf.slots) if (slot.puck && slot.puck.id === id) return { shelf, slot };
    return null;
  };
  const puckOfId = id => {
    const at = placeOf(id);
    return at ? at.slot.puck : (loose.find(p => p.id === id) || null);
  };
  const mayDrag = p => canManage && !p.checked_out;

  // a drop saves at once: into an empty slot (from the list or another slot), or out of the shelf
  async function drop(item, target) {
    const moved = puckOfId(Number(item.id));
    if (!moved || !canManage) return;
    const from = placeOf(moved.id);
    if (target && moved.checked_out) { setError('A checked-out puck cannot be put in a slot.'); return; }
    if (target && from && from.shelf.id === target.shelfId && from.slot.slot === target.slot) return;
    if (!target && !from) return;
    setBusy(true);
    try {
      if (target) await coreApi.api.put('/cryoem/storage/slots', { shelf_id: target.shelfId, slot: target.slot, puck_id: moved.id });
      else await coreApi.api.put('/cryoem/storage/slots', { shelf_id: from.shelf.id, slot: from.slot.slot, puck_id: null });
      setError('');
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
      await load();
    }
  }
  const { DropZone } = coreApi.ui;

  const keyOpen = (e, act) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); act(); } };

  return (
    <div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      <div className="mff-toolbar">
        {canManage && (
          <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setFormError(''); setShelfDraft({ name: '', slots: '10' }); }}>+ Add shelf</button>
        )}
      </div>
      {!shelves.length && <div className="mff-empty">No cryo-EM puck shelf has been made yet.{canManage ? ' Use Add shelf.' : ''}</div>}
      <div style={{ display: 'flex', gap: '24px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 340px', maxWidth: '520px' }}>
          {shelves.map(shelf => (
            <div key={shelf.id} style={{ marginBottom: '16px' }}>
              <h4 className="mff-box-title" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="shelf">{shelf.name || 'Cryo-EM pucks'}</coreApi.ui.HelpTip>
                {canManage && (
                  <button type="button" className="mff-btn mff-btn-small"
                    onClick={() => { setFormError(''); setShelfDraft({ id: shelf.id, name: shelf.name, slots: String(shelf.slots.length) }); }}>Edit shelf</button>
                )}
              </h4>
              <div className="mff-hint">Top of the list is the top slot. Slot 1 is at the bottom.{canManage ? ' Drag a puck into an empty slot.' : ''}</div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '8px' }}>
                {[...shelf.slots].sort((a, b) => b.slot - a.slot).map(slot => {
                  const pick = () => select({ shelfId: shelf.id, slot: slot.slot });
                  const isOn = selected && selected.shelfId === shelf.id && selected.slot === slot.slot;
                  return (
                    <DropZone key={slot.slot} accept={DRAG} disabled={!canManage || !!slot.puck} label={`Slot ${slot.slot}`}
                      onDrop={item => drop(item, { shelfId: shelf.id, slot: slot.slot })}>
                      <div role="button" tabIndex={0} aria-pressed={!!isOn} style={{ ...rowStyle(isOn), minHeight: `${Math.round(SIDE_SIZE * 0.36) + 24}px` }}
                        onClick={pick} onKeyDown={e => keyOpen(e, pick)}>
                        <span className="mff-chip mff-chip-muted" title="Slot, 1 is at the bottom">{slot.slot}</span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          {slot.puck ? <PuckTile coreApi={coreApi} puck={slot.puck} drag={mayDrag(slot.puck)} side /> : <span className="mff-hint">Empty</span>}
                        </div>
                        {canManage && (
                          <button type="button" className="mff-btn mff-btn-small" onClick={e => { e.stopPropagation(); if (slot.puck) openPuck(slot.puck); else open(shelf, slot); }}>Edit</button>
                        )}
                        {canManage && slot.puck && (
                          <button type="button" className="mff-btn mff-btn-small" disabled={busy} title="Take every grid box out of this puck, back to the pool"
                            onClick={e => { e.stopPropagation(); clearPuck(slot.puck.id); }}>Clear</button>
                        )}
                      </div>
                    </DropZone>
                  );
                })}
              </div>
            </div>
          ))}
          {(!!loose.length || (canManage && !!shelves.length)) && (
            <DropZone accept={DRAG} disabled={!canManage} label="Pucks in no slot" onDrop={item => drop(item, null)} style={{ display: 'block', padding: '2px' }}>
              <h4 className="mff-box-title">
                <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="away">Pucks in no slot</coreApi.ui.HelpTip>
              </h4>
              {!loose.length && <div className="mff-hint">None. Drag a puck here to take it out of its slot.</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                {loose.map(p => {
                  const pick = () => select({ puckId: p.id });
                  const isOn = selected && selected.puckId === p.id;
                  return (
                    <div key={p.id} role="button" tabIndex={0} aria-pressed={!!isOn} style={rowStyle(isOn)}
                      onClick={pick} onKeyDown={e => keyOpen(e, pick)}>
                      <div style={{ flex: 1, minWidth: 0 }}><PuckTile coreApi={coreApi} puck={p} drag={mayDrag(p)} /></div>
                      {canManage && (
                        <button type="button" className="mff-btn mff-btn-small" onClick={e => { e.stopPropagation(); openPuck(p); }}>Edit</button>
                      )}
                      {canManage && (
                        <button type="button" className="mff-btn mff-btn-small" disabled={busy} title="Take every grid box out of this puck, back to the pool"
                          onClick={e => { e.stopPropagation(); clearPuck(p.id); }}>Clear</button>
                      )}
                    </div>
                  );
                })}
              </div>
            </DropZone>
          )}
        </div>
        {showing && (
          <div style={{ flex: '1 1 340px' }}>
            {puck ? (
              <>
                <h4 className="mff-box-title" style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span>Puck {puck.number}</span>
                  {canManage && <button type="button" className="mff-btn mff-btn-small" onClick={() => openPuck(puck)}>Edit puck</button>}
                  {canManage && (
                    <button type="button" className="mff-btn mff-btn-small" disabled={busy} title="Take every grid box out of this puck, back to the pool"
                      onClick={() => clearPuck(puck.id)}>Clear</button>
                  )}
                </h4>
                <div style={{ display: 'flex', gap: '16px', alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <div>
                    <PuckDiagram kind={puck.kind} positions={wellsOf(puck, canManage)} selected={well} onSelect={setWell} size={340}
                      dropAccept={canManage ? BOX_DRAG : undefined} onDropWell={(n, item) => dropOnWell(puck, n, item)} />
                    <WellInfo coreApi={coreApi} puck={puck} well={well} onEdit={id => setBoxRequest({ id })} onClear={clearBox} />
                  </div>
                  {canManage && <BoxPool coreApi={coreApi} boxes={pool} onDropOut={item => dropOnPool(puck, item)} onEdit={id => setBoxRequest({ id })} onClear={clearBox} />}
                </div>
              </>
            ) : <div className="mff-empty">{selected.slot ? `Slot ${selected.slot} is empty.` : 'That puck is not there any more.'}</div>}
          </div>
        )}
      </div>
      {/* the box window of the Grid boxes tab, opened from here for one box */}
      <GridBoxesTab coreApi={coreApi} canManage={canManage} embedded openRequest={boxRequest} onOpened={() => setBoxRequest(null)} onChanged={boxChanged} />
      {puckDraft && (
        <coreApi.ui.Dialog title={`Puck ${puckDraft.number || ''}`} width={560} onClose={closeAll}
          actions={[
            <button key="cancel" type="button" className="mff-btn" onClick={closeAll}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={savePuck}>Save puck</button>
          ]}>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-puck-number">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_number">Puck number</coreApi.ui.HelpTip>
            </label>
            <input id="storage-puck-number" className="mff-input mff-input-block" maxLength={50} value={puckDraft.number} onChange={e => changePuck({ number: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-puck-barcode">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_barcode">Barcode</coreApi.ui.HelpTip>
            </label>
            <input id="storage-puck-barcode" className="mff-input mff-input-block" maxLength={100} value={puckDraft.barcode} onChange={e => changePuck({ barcode: e.target.value })} />
          </div>
          <div className="mff-form-grid">
            <div className="mff-field">
              <label className="mff-label" htmlFor="storage-puck-kind">
                <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_kind">Kind of puck</coreApi.ui.HelpTip>
              </label>
              <select id="storage-puck-kind" className="mff-input mff-input-block" value={puckDraft.kind} onChange={e => changePuck({ kind: e.target.value })}>
                {PUCK_KINDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
            <div className="mff-field">
              <label className="mff-label" htmlFor="storage-puck-status">
                <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_status">State</coreApi.ui.HelpTip>
              </label>
              <select id="storage-puck-status" className="mff-input mff-input-block" value={puckDraft.status} onChange={e => changePuck({ status: e.target.value })}>
                {PUCK_STATES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </div>
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-puck-notes">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_notes">Note</coreApi.ui.HelpTip>
            </label>
            <textarea id="storage-puck-notes" className="mff-input mff-input-block" style={{ minHeight: '80px' }} maxLength={16000} value={puckDraft.notes}
              onChange={e => changePuck({ notes: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label"><coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck_clearings">Clearings</coreApi.ui.HelpTip></label>
            {!puckLog.length && <div className="mff-hint">This puck has not been cleared.</div>}
            {puckLog.map(c => (
              <div key={c.id}>
                Cleared {coreApi.dates.formatDateTime(c.cleared_at)} by {c.cleared_by_name}
                <div className="mff-hint">{c.removed.map(r => `place ${r.position}: ${r.box_number || `box ${r.box_id}`}`).join(', ')}</div>
              </div>
            ))}
          </div>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
      {shelfDraft && (
        <coreApi.ui.Dialog title={shelfDraft.id ? 'Edit shelf' : 'Add shelf'} width={460} onClose={closeAll}
          actions={[
            <button key="cancel" type="button" className="mff-btn" onClick={closeAll}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={saveShelf}>{shelfDraft.id ? 'Save shelf' : 'Add shelf'}</button>
          ]}>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-shelf-name">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="shelf_name">Name of the shelf</coreApi.ui.HelpTip>
            </label>
            <input id="storage-shelf-name" className="mff-input mff-input-block" maxLength={255} value={shelfDraft.name}
              onChange={e => setShelfDraft({ ...shelfDraft, name: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-shelf-slots">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="shelf_slots">Number of slots</coreApi.ui.HelpTip>
            </label>
            <input id="storage-shelf-slots" className="mff-input" type="number" min="1" max="200" step="1" value={shelfDraft.slots}
              onChange={e => setShelfDraft({ ...shelfDraft, slots: e.target.value })} />
          </div>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
      {draft && edited && (
        <coreApi.ui.Dialog title={`Slot ${draft.slot}`} width={520} onClose={closeAll}
          actions={[
            <button key="cancel" type="button" className="mff-btn" onClick={closeAll}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>Save slot</button>
          ]}>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-puck">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="puck">Puck in this slot</coreApi.ui.HelpTip>
            </label>
            <select id="storage-puck" className="mff-input mff-input-block" value={draft.puck_id === null ? '' : draft.puck_id}
              onChange={e => change({ puck_id: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">Empty</option>
              {(data.pucks || []).filter(p => !p.checked_out || p.id === draft.had).map(p => <option key={p.id} value={p.id}>{p.number}{p.loose ? '' : ' (in another slot: it moves here)'}</option>)}
            </select>
          </div>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

// the grid boxes that are in no puck well, each drawn small with its number and protein; drag one onto a
// well of the puck, or drop a box from a well here to take it out
function BoxPool({ coreApi, boxes, onDropOut, onEdit, onClear }) {
  const { DragItem, DropZone, SearchBox } = coreApi.ui;
  const search = coreApi.useSearchedRows(boxes, { rememberAs: 'cryoem.storage.pool', text: b => [b.number, b.sample_name].join(' ') });
  return (
    <DropZone accept={BOX_DRAG} label="Grid boxes in no puck" onDrop={onDropOut} style={{ display: 'block', flex: '1 1 260px', minWidth: '260px' }}>
      <h4 className="mff-box-title">
        <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="pool">Grid boxes in no puck</coreApi.ui.HelpTip>
      </h4>
      <SearchBox search={search} placeholder="Search box or protein…" />
      <div className="mff-hint">Drag a grid box onto a place of the puck. <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="box_edit">Edit opens the box with its grids.</coreApi.ui.HelpTip></div>
      {!search.rows.length && <div className="mff-hint">{boxes.length ? 'No grid box matches.' : 'Every grid box is in a puck.'}</div>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', maxHeight: '520px', overflowY: 'auto', marginTop: '6px' }}>
        {search.rows.map(b => (
          <DragItem key={b.id} type={BOX_DRAG} id={b.id} data={{ from: null }} label={`Grid box ${b.number}`}
            style={{ border: '1px solid var(--line)', borderRadius: '6px', padding: '4px 6px', background: 'var(--surface)', cursor: 'grab', width: '190px', boxSizing: 'border-box' }}>
            <div style={{ pointerEvents: 'none' }}>
              <BoxLines number={b.number} sample={b.sample_name} />
              <BoxPicture coreApi={coreApi} small box={{ number: b.number, box_type: b.box_type, colour: b.colour, sample_name: b.sample_name,
                grids: [1, 2, 3, 4].map(p => ({ position: p, clipped: b.clipped.includes(p) ? true : (b.unclipped.includes(p) ? false : null), note: '' })) }} />
            </div>
            <BoxButtons id={b.id} onEdit={onEdit} onClear={onClear} />
          </DragItem>
        ))}
      </div>
    </DropZone>
  );
}

// the same two lines on every grid box card, whatever it holds: the number or name, then the sample
// (an empty line of the same height when there is none), each on one line
function BoxLines({ number, sample }) {
  const one = { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', lineHeight: '1.4em', height: '1.4em' };
  return (
    <>
      <div style={{ ...one, fontWeight: 'bold' }} title={number}>{number}</div>
      <div className="mff-hint" style={{ ...one, margin: 0 }} title={sample || ''}>{sample || '\u00a0'}</div>
    </>
  );
}

// Edit (the box window with the grids) and Clear, on a box wherever it is shown in Storage
function BoxButtons({ id, onEdit, onClear }) {
  return (
    <div style={{ display: 'flex', gap: '6px', marginTop: '4px' }}>
      <button type="button" className="mff-btn mff-btn-small" onClick={() => onEdit(id)}>Edit</button>
      <button type="button" className="mff-btn mff-btn-small" onClick={() => onClear(id)}>Clear</button>
    </div>
  );
}

// what is in the chosen well, or the list of the puck's grid boxes
function WellInfo({ coreApi, puck, well, onEdit, onClear }) {
  const filled = (puck.positions || []).filter(w => w.box_id !== null || w.number);
  const shown = well === null ? filled : filled.filter(w => w.position === well);
  if (!shown.length) return <div className="mff-hint">{well === null ? 'No grid boxes in this puck.' : `Place ${well} is empty.`}</div>;
  return (
    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '8px' }}>
      {shown.map(w => (
        <div key={w.position} style={{ width: '190px' }}>
          <BoxLines number={`Place ${w.position}: ${w.number}`} sample={w.sample_name} />
          {/* clicking the drawing opens the box window, where the grids are edited */}
          <div role={w.own ? 'button' : undefined} tabIndex={w.own ? 0 : undefined} title={w.own ? 'Open this grid box' : undefined}
            style={{ cursor: w.own ? 'pointer' : 'default' }} onClick={() => w.own && onEdit(w.box_id)}
            onKeyDown={e => { if (w.own && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onEdit(w.box_id); } }}>
            <BoxPicture coreApi={coreApi} small box={{ number: w.number, box_type: w.box_type, colour: w.colour, sample_name: w.sample_name,
              grids: [1, 2, 3, 4].map(p => ({ position: p, clipped: w.clipped.includes(p) ? true : (w.unclipped.includes(p) ? false : null), note: '' })) }} />
          </div>
          {w.own && <BoxButtons id={w.box_id} onEdit={onEdit} onClear={onClear} />}
        </div>
      ))}
    </div>
  );
}

export default StorageTab;
