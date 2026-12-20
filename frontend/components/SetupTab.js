// The Setup tab of the module: lists the people who run the facility keep.
// For now: the colours a grid box can have (the real boxes come in colours).
// A colour is data (name and "#RRGGBB"), so it is shown with its own value.
// Adding and changing open a window; removing one is the only thing that asks:
// the boxes with that colour show grey afterwards.
import React, { useCallback, useEffect, useState } from 'react';
import { isStale, messageOf } from '../experimentFormat';

const COLUMNS = {
  name: { value: c => c.name, type: 'text' },
  colour: { value: c => c.colour, type: 'text' },
  boxes: { value: c => c.boxes, type: 'number' }
};
const HEADS = [['name', 'Name'], ['colour', 'Colour'], ['boxes', 'Grid boxes']];
const GREY = '#9AA0A6';
const isDraft = v => v === null || (typeof v === 'object' && typeof v.name === 'string' && typeof v.colour === 'string');
const HEX = /^#[0-9a-fA-F]{6}$/;

function Swatch({ colour, size = 18 }) {
  return (
    <span aria-hidden="true" style={{
      display: 'inline-block', width: `${size}px`, height: `${size}px`, borderRadius: '4px', verticalAlign: 'middle',
      border: '1px solid var(--line)', background: colour
    }} />
  );
}

function GridBoxColours({ coreApi, canManage }) {
  const [draft, setDraft] = coreApi.usePageState('cryoem.setup.colourDraft', null, isDraft);
  const [colours, setColours] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);
  const table = coreApi.useSortedRows(colours || [], COLUMNS, { rememberAs: 'cryoem.setup.colours', defaultSort: null });

  const load = useCallback(() => coreApi.api.get('/cryoem/gridbox-colours')
    .then(res => { setColours(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api]);
  useEffect(() => { load(); }, [load]);

  const change = patch => setDraft({ ...draft, ...patch });
  const cancel = () => { setDraft(null); setFormError(''); };
  const current = draft && draft.id && colours ? colours.find(c => c.id === draft.id) : null;

  function save() {
    setBusy(true);
    const sent = draft.id ? coreApi.api.put(`/cryoem/gridbox-colours/${draft.id}`, draft) : coreApi.api.post('/cryoem/gridbox-colours', draft);
    sent.then(res => { setColours(res.data); setDraft(null); setFormError(''); })
      .catch(err => { setFormError(messageOf(err)); if (isStale(err)) load(); })
      .finally(() => setBusy(false));
  }

  // permanent: the boxes with this colour are grey from then on
  function remove() {
    const boxes = current ? current.boxes : 0;
    const text = boxes
      ? `Remove the colour ${draft.name} for good? ${boxes} grid box${boxes === 1 ? '' : 'es'} with this colour will show grey.`
      : `Remove the colour ${draft.name} for good?`;
    if (!window.confirm(text)) return;
    setBusy(true);
    coreApi.api.delete(`/cryoem/gridbox-colours/${draft.id}`)
      .then(res => { setColours(res.data); setDraft(null); setFormError(''); })
      .catch(err => setFormError(messageOf(err)))
      .finally(() => setBusy(false));
  }

  if (!colours) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;

  return (
    <div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      <h4 className="mff-box-title">
        <coreApi.ui.HelpTip module="cryoem" tab="setup" tipKey="colours">Grid box colours</coreApi.ui.HelpTip>
      </h4>
      <div className="mff-toolbar">
        {canManage && (
          <button type="button" className="mff-btn mff-btn-primary" onClick={() => { setFormError(''); setDraft({ id: null, version: 1, name: '', colour: '#CCCCCC' }); }}>
            + Add a colour
          </button>
        )}
      </div>
      {!colours.length && <div className="mff-empty">No colours yet. Grid boxes show grey.</div>}
      {!!colours.length && (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(c => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td><Swatch colour={c.colour} /> {c.colour}</td>
                  <td className="mff-num">{c.boxes}</td>
                  <td>
                    {canManage && <button type="button" className="mff-btn mff-btn-small" onClick={() => { setFormError(''); setDraft({ ...c }); }}>Edit</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {draft && (
        <coreApi.ui.Dialog title={draft.id ? `Colour ${draft.name}` : 'Add a colour'} width={460} onClose={cancel}
          actions={[
            ...(draft.id ? [<button key="remove" type="button" className="mff-btn mff-btn-danger" disabled={busy} onClick={remove}>Remove</button>] : []),
            ...(current && current.version !== draft.version
              ? [<button key="load" type="button" className="mff-btn" onClick={() => { setFormError(''); setDraft({ ...current }); }}>Load the saved one</button>] : []),
            <button key="cancel" type="button" className="mff-btn" onClick={cancel}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>Save colour</button>
          ]}>
          <div className="mff-field">
            <label className="mff-label" htmlFor="gridbox-colour-name">
              <coreApi.ui.HelpTip module="cryoem" tab="setup" tipKey="colour_name">Name</coreApi.ui.HelpTip>
            </label>
            <input id="gridbox-colour-name" className="mff-input mff-input-block" value={draft.name} maxLength={40}
              onChange={e => change({ name: e.target.value })} />
          </div>
          <div className="mff-field">
            <label className="mff-label" htmlFor="gridbox-colour-value">
              <coreApi.ui.HelpTip module="cryoem" tab="setup" tipKey="colour_value">Colour</coreApi.ui.HelpTip>
            </label>
            <div className="mff-toolbar" style={{ flexWrap: 'nowrap' }}>
              <input type="color" aria-label="Pick the colour" value={HEX.test(draft.colour) ? draft.colour : GREY}
                onChange={e => change({ colour: e.target.value.toUpperCase() })} />
              <input id="gridbox-colour-value" className="mff-input" value={draft.colour} maxLength={7} aria-label="Colour as #RRGGBB"
                onChange={e => change({ colour: e.target.value })} />
            </div>
          </div>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

function SetupTab({ coreApi, canManage }) {
  return <GridBoxColours coreApi={coreApi} canManage={canManage} />;
}

export default SetupTab;
