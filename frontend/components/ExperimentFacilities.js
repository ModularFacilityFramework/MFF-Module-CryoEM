// The list of facilities, kept by the people who manage experiments. A facility
// is retired, not deleted: experiments keep it.
import React, { useState } from 'react';
import { isStale, messageOf } from '../experimentFormat';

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

function ExperimentFacilities({ coreApi, facilities, onSaved, onReload }) {
  const [draft, setDraft] = coreApi.usePageState('cryoem.experiments.facilityDraft', null, isDraft);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const table = coreApi.useSortedRows(facilities, COLUMNS, { rememberAs: 'cryoem.experiments.facilities', defaultSort: null });
  const change = patch => setDraft({ ...draft, ...patch });
  const cancel = () => { setDraft(null); setError(''); };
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
    <label key={key} className="mff-check">
      <input type="checkbox" checked={!!draft[key]} onChange={e => change({ [key]: e.target.checked ? 1 : 0 })} />
      {label}
    </label>
  );

  return (
    <div className="mff-box">
      <h4 className="mff-box-title">Facilities <coreApi.ui.HelpIcon module="cryoem" page="experiments" anchor="facilities" label="Facilities" /></h4>
      <div className="mff-table-wrap">
        <table className="mff-table">
          <thead>
            <tr>
              {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
              <th></th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map(f => (
              <tr key={f.id}>
                <td>{f.name}</td>
                <td>{f.is_own ? 'Yes' : 'No'}</td>
                <td>{f.microscopes.join(', ')}</td>
                <td>{usesOf(f)}</td>
                <td>{f.retired ? 'Retired' : 'In use'}</td>
                <td><button type="button" className="mff-btn mff-btn-small" onClick={() => edit(f)}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button type="button" className="mff-btn mff-btn-small" style={{ marginTop: '8px' }} onClick={() => { setError(''); setDraft(EMPTY); }}>+ Add facility</button>
      {draft && (
        <coreApi.ui.Dialog title={draft.id ? 'Change facility' : 'Add facility'} width={680} onClose={cancel}
          actions={[
            ...(current && current.version !== draft.version
              ? [<button key="load" type="button" className="mff-btn" onClick={() => edit(current)}>Load the saved one</button>] : []),
            <button key="cancel" type="button" className="mff-btn" onClick={cancel}>Cancel</button>,
            <button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>{draft.id ? 'Save facility' : 'Add facility'}</button>
          ]}>
          <label className="mff-label" htmlFor="facility-name">Name</label>
          <input id="facility-name" className="mff-input mff-input-block" value={draft.name} onChange={e => change({ name: e.target.value })} />
          <label className="mff-label" htmlFor="facility-microscopes">Microscopes, one per line</label>
          <textarea id="facility-microscopes" className="mff-input mff-input-block" style={{ minHeight: '60px' }} value={draft.microscopes} onChange={e => change({ microscopes: e.target.value })} />
          <label className="mff-label" htmlFor="facility-ack">
            <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="acknowledgement">Acknowledgement wording</coreApi.ui.HelpTip>
          </label>
          <textarea id="facility-ack" className="mff-input mff-input-block" style={{ minHeight: '52px' }} value={draft.acknowledgement} onChange={e => change({ acknowledgement: e.target.value })} />
          <div style={{ margin: '8px 0' }}>{tick('is_own', 'Our own facility')}</div>
          <div style={{ marginBottom: '8px' }}>{USES.map(([key, label]) => tick(key, `Uses the ${label}`))}</div>
          {draft.id && <div style={{ marginBottom: '8px' }}>{tick('retired', 'Retired (not offered for new experiments)')}</div>}
          {error && <div className="mff-error" role="alert">{error}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

export default ExperimentFacilities;
