// The Storage tab: where the cryo-EM pucks are kept, as one column of slots with
// the top slot at the top and slot 1 at the bottom. Every puck is drawn as the
// puck seen from above (core's PuckDiagram) with its number and where it is now.
// A puck is dragged from "Pucks in no slot" into an empty slot, from slot to slot,
// and out of the shelf back to "no slot"; a drop saves at once. A checked-out
// puck (Lab status in_use) cannot be put in a slot. Lab keeps the pucks, the
// shelves and the wells (this module only asks it); clicking a puck shows the
// grid boxes in its wells. Editing a slot or a shelf opens a window.
//
// The drag uses the browser's own drag events; core has no drag helper for modules.
//
// Page state, per user: the selected puck and the open window with what is typed.
import React, { useCallback, useEffect, useState } from 'react';
import BoxPicture from './BoxPicture';
import { isStale, messageOf } from '../experimentFormat';

const isSelected = v => v === null || (typeof v === 'object' && (Number.isInteger(v.puckId) || (Number.isInteger(v.shelfId) && Number.isInteger(v.slot))));
const isDraft = v => v === null || (typeof v === 'object' && Number.isInteger(v.shelf_id) && Number.isInteger(v.slot) && typeof v.location === 'string');
const isShelfDraft = v => v === null || (typeof v === 'object' && typeof v.name === 'string' && typeof v.slots === 'string');
const isPlaceDraft = v => v === null || (typeof v === 'object' && Number.isInteger(v.id) && typeof v.location === 'string');

const rowStyle = selected => ({
  display: 'flex', alignItems: 'center', gap: '12px', padding: '8px 12px', cursor: 'pointer',
  border: '1px solid var(--line)', borderRadius: '6px', background: selected ? 'var(--surface-alt)' : 'var(--surface)',
  boxShadow: selected ? 'inset 3px 0 0 var(--brand)' : 'none'
});

// what core's puck drawing is given for one puck
export function wellsOf(puck) {
  const out = {};
  for (const w of puck.positions || []) {
    if (w.box_id === null && !w.number) continue;
    out[w.position] = { boxNumber: w.number, colour: w.colour || null, clipped: w.clipped || [], unclipped: w.unclipped || [], label: w.sample_name || '' };
  }
  return out;
}

const PUCK_SIZE = 92;
const DRAG = 'application/x-cryoem-puck';

// one puck seen from above, with its number and where it is now; dragged when `drag`
function PuckTile({ coreApi, puck, drag, onDragStart, onDragEnd }) {
  const { PuckDiagram } = coreApi.ui;
  return (
    <div draggable={!!drag} onDragStart={drag ? onDragStart : undefined} onDragEnd={drag ? onDragEnd : undefined}
      style={{ display: 'flex', alignItems: 'center', gap: '10px', cursor: drag ? 'grab' : 'pointer', minWidth: 0 }}>
      <div style={{ flex: '0 0 auto', pointerEvents: 'none' }}>
        <PuckDiagram kind={puck.kind} positions={wellsOf(puck)} size={PUCK_SIZE} />
      </div>
      <div style={{ minWidth: 0 }}>
        <strong>{puck.number}</strong>
        {puck.checked_out && <span className="mff-chip mff-chip-warn" style={{ marginLeft: '6px' }} title="Checked out: it cannot be put in a slot">Checked out</span>}
        {puck.location && <div className="mff-hint">{puck.location}</div>}
        <div className="mff-hint">{(puck.positions || []).filter(w => w.box_id !== null || w.number).length} grid boxes</div>
      </div>
    </div>
  );
}

function StorageTab({ coreApi, canManage }) {
  const [selected, setSelected] = coreApi.usePageState('cryoem.storage.selected', null, isSelected);
  const [draft, setDraft] = coreApi.usePageState('cryoem.storage.draft', null, isDraft);
  const [shelfDraft, setShelfDraft] = coreApi.usePageState('cryoem.storage.shelfDraft', null, isShelfDraft);
  const [placeDraft, setPlaceDraft] = coreApi.usePageState('cryoem.storage.placeDraft', null, isPlaceDraft);
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const [well, setWell] = useState(null);
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null);
  const { PuckDiagram } = coreApi.ui;

  const load = useCallback(() => coreApi.api.get('/cryoem/storage')
    .then(res => { setData(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api]);
  useEffect(() => { load(); }, [load]);

  if (!data) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
  if (!PuckDiagram) return <div className="mff-hint">The storage picture needs MFF-core 0.1.429.</div>;

  const shelves = data.shelves || [];
  const loose = data.loose || [];
  const slotOf = (shelfId, slot) => ((shelves.find(s => s.id === shelfId) || { slots: [] }).slots.find(s => s.slot === slot)) || null;
  // the puck on show: one in a slot, or one in no slot
  const chosenSlot = selected && selected.shelfId !== undefined ? slotOf(selected.shelfId, selected.slot) : null;
  const puck = chosenSlot ? chosenSlot.puck : (selected && selected.puckId !== undefined ? loose.find(p => p.id === selected.puckId) || null : null);
  const showing = !!(chosenSlot || (selected && selected.puckId !== undefined));
  const select = value => { setSelected(value); setWell(null); };
  const closeAll = () => { setDraft(null); setShelfDraft(null); setPlaceDraft(null); setFormError(''); };
  const change = patch => setDraft({ ...draft, ...patch });
  const open = (shelf, slot) => {
    setFormError('');
    setDraft({ shelf_id: shelf.id, slot: slot.slot, puck_id: slot.puck ? slot.puck.id : null, location: slot.puck ? slot.puck.location : '', version: slot.puck ? slot.puck.version : null, had: slot.puck ? slot.puck.id : null });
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

  // the puck of the slot first, then the place of the puck that stays in it
  const save = () => run(async () => {
    let version = draft.version;
    if (draft.puck_id !== draft.had) {
      const res = await coreApi.api.put('/cryoem/storage/slots', { shelf_id: draft.shelf_id, slot: draft.slot, puck_id: draft.puck_id });
      // Lab's answer carries the puck's version as it is now
      const placed = draft.puck_id === null ? null : res.data.shelves.flatMap(sh => sh.slots).map(sl => sl.puck).find(p => p && p.id === draft.puck_id);
      version = placed ? placed.version : null;
    }
    // a puck newly put here keeps the place Lab has for it unless one is typed
    const same = draft.puck_id === draft.had;
    if (draft.puck_id !== null && (same ? draft.location !== (edited && edited.puck ? edited.puck.location : '') : draft.location !== '')) {
      await coreApi.api.put(`/cryoem/storage/pucks/${draft.puck_id}/location`, { location: draft.location, version });
    }
  }, setDraft);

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
  const dragProps = p => ({
    drag: mayDrag(p),
    onDragStart: e => { e.dataTransfer.setData(DRAG, String(p.id)); e.dataTransfer.effectAllowed = 'move'; setDragging(p.id); },
    onDragEnd: () => { setDragging(null); setOver(null); }
  });
  const movedId = e => {
    const raw = e.dataTransfer.getData(DRAG);
    return /^\d+$/.test(raw) ? Number(raw) : dragging;
  };

  // a drop saves at once: into an empty slot (from the list or another slot), or out of the shelf
  async function drop(e, target) {
    e.preventDefault();
    setOver(null);
    setDragging(null);
    const id = movedId(e);
    const moved = id === null ? null : puckOfId(id);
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
  // what a place accepts: only an empty slot, or the list of pucks in no slot
  const dropOn = (key, accepts, target) => ({
    onDragOver: e => { if (dragging !== null && accepts) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== key) setOver(key); } },
    onDragLeave: () => { if (over === key) setOver(null); },
    onDrop: e => { if (accepts) drop(e, target); else e.preventDefault(); }
  });
  const overStyle = key => (over === key ? { outline: '2px dashed var(--brand)', outlineOffset: '2px' } : {});

  const savePlace = () => run(async () => {
    await coreApi.api.put(`/cryoem/storage/pucks/${placeDraft.id}/location`, { location: placeDraft.location, version: placeDraft.version });
  }, setPlaceDraft);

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
                  const key = `${shelf.id}:${slot.slot}`;
                  return (
                    <div key={slot.slot} role="button" tabIndex={0} aria-pressed={!!isOn}
                      style={{ ...rowStyle(isOn), ...overStyle(key), minHeight: `${PUCK_SIZE + 16}px` }}
                      onClick={pick} onKeyDown={e => keyOpen(e, pick)}
                      {...dropOn(key, !slot.puck && !(dragging !== null && (puckOfId(dragging) || {}).checked_out), { shelfId: shelf.id, slot: slot.slot })}>
                      <span className="mff-chip mff-chip-muted" title="Slot, 1 is at the bottom">{slot.slot}</span>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        {slot.puck ? <PuckTile coreApi={coreApi} puck={slot.puck} {...dragProps(slot.puck)} /> : <span className="mff-hint">Empty</span>}
                      </div>
                      {canManage && (
                        <button type="button" className="mff-btn mff-btn-small" onClick={e => { e.stopPropagation(); open(shelf, slot); }}>Edit</button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {(!!loose.length || (canManage && !!shelves.length)) && (
            <div {...dropOn('loose', dragging !== null && !!placeOf(dragging), null)} style={{ ...overStyle('loose'), padding: '2px' }}>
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
                      <div style={{ flex: 1, minWidth: 0 }}><PuckTile coreApi={coreApi} puck={p} {...dragProps(p)} /></div>
                      {canManage && (
                        <button type="button" className="mff-btn mff-btn-small"
                          onClick={e => { e.stopPropagation(); setFormError(''); setPlaceDraft({ id: p.id, number: p.number, location: p.location, version: p.version }); }}>Edit</button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        {showing && (
          <div style={{ flex: '1 1 340px' }}>
            {puck ? (
              <>
                <h4 className="mff-box-title">Puck {puck.number}</h4>
                <PuckDiagram kind={puck.kind} positions={wellsOf(puck)} selected={well} onSelect={setWell} size={340} />
                <WellInfo coreApi={coreApi} puck={puck} well={well} />
              </>
            ) : <div className="mff-empty">{selected.slot ? `Slot ${selected.slot} is empty.` : 'That puck is not there any more.'}</div>}
          </div>
        )}
      </div>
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
      {placeDraft && (
        <coreApi.ui.Dialog title={`Puck ${placeDraft.number}`} width={520} onClose={closeAll}
          actions={[
            <button key="cancel" type="button" className="mff-btn" onClick={closeAll}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={savePlace}>Save</button>
          ]}>
          <div className="mff-field">
            <label className="mff-label" htmlFor="storage-place">
              <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="location">Where it is now</coreApi.ui.HelpTip>
            </label>
            <input id="storage-place" className="mff-input mff-input-block" maxLength={255} value={placeDraft.location}
              onChange={e => setPlaceDraft({ ...placeDraft, location: e.target.value })} />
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
              onChange={e => change({ puck_id: e.target.value === '' ? null : Number(e.target.value), location: e.target.value !== '' && Number(e.target.value) === draft.had ? (edited.puck ? edited.puck.location : '') : '' })}>
              <option value="">Empty</option>
              {(data.pucks || []).filter(p => !p.checked_out || p.id === draft.had).map(p => <option key={p.id} value={p.id}>{p.number}{p.loose ? '' : ' (in another slot: it moves here)'}</option>)}
            </select>
          </div>
          {draft.puck_id !== null && (
            <div className="mff-field">
              <label className="mff-label" htmlFor="storage-location">
                <coreApi.ui.HelpTip module="cryoem" tab="storage" tipKey="location">Where it is now</coreApi.ui.HelpTip>
              </label>
              <input id="storage-location" className="mff-input mff-input-block" maxLength={255} value={draft.location}
                placeholder="Leave empty to keep what is there" onChange={e => change({ location: e.target.value })} />
            </div>
          )}
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

// what is in the chosen well, or the list of the puck's grid boxes
function WellInfo({ coreApi, puck, well }) {
  const filled = (puck.positions || []).filter(w => w.box_id !== null || w.number);
  const shown = well === null ? filled : filled.filter(w => w.position === well);
  if (!shown.length) return <div className="mff-hint">{well === null ? 'No grid boxes in this puck.' : `Place ${well} is empty.`}</div>;
  return (
    <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '8px' }}>
      {shown.map(w => (
        <div key={w.position}>
          <strong>Place {w.position}: box {w.number}</strong>
          {w.sample_name && <div className="mff-hint">{w.sample_name}</div>}
          <BoxPicture coreApi={coreApi} small box={{ number: w.number, colour: w.colour, sample_name: w.sample_name,
            grids: [1, 2, 3, 4].map(p => ({ position: p, clipped: w.clipped.includes(p) ? true : (w.unclipped.includes(p) ? false : null), note: '' })) }} />
        </div>
      ))}
    </div>
  );
}

export default StorageTab;
