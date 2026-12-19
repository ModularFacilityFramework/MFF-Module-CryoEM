// The Grids sub-tab of an experiment: every position of every grid box the
// samples used. On a Krios each grid has its place in the cassette (1 to 12);
// for eBIC experiments each says whether data was collected on it or only an
// atlas was taken, and links the raw folder of the collected data. Every grid
// should have its atlas: it is imported from the downloaded data (the atlas
// folder is found by the cassette position) and kept as the grid's picture.
import React, { useCallback, useEffect, useState } from 'react';
import { ImageThumb } from './ImageBox';
import { isStale, messageOf } from '../experimentFormat';

const CASSETTE = Array.from({ length: 12 }, (_, i) => i + 1);
const COLLECTED = [['', 'Not said'], ['yes', 'Collected'], ['no', 'Atlas only']];
const collectedWord = g => (g.collected === true ? 'Collected' : g.collected === false ? 'Atlas only' : '');
const COLUMNS = {
  box: { value: g => g.box_number, type: 'text' },
  position: { value: g => g.position, type: 'number' },
  sample: { value: g => g.sample, type: 'text' },
  cassette: { value: g => g.cassette_position, type: 'number' },
  collected: { value: collectedWord, type: 'text' },
  data: { value: g => g.data_label, type: 'text' },
  atlas: { value: g => g.atlas.length, type: 'number' }
};
const isDraft = v => v === null || (typeof v === 'object' && typeof v.box_id === 'number' && typeof v.data === 'string');
const keyOf = g => `${g.box_id}-${g.position}`;

function ExperimentGrids({ coreApi, data, canManage }) {
  const experimentId = data.experiment.id;
  const base = `/cryoem/experiments/${experimentId}`;
  const [shown, setShown] = useState(null);
  const [choices, setChoices] = useState(null);
  const [draft, setDraft] = coreApi.usePageState(`cryoem.experiments.gridDraft.${experimentId}`, null, isDraft);
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');
  const [formError, setFormError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => coreApi.api.get(`${base}/grids`)
    .then(res => { setShown(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api, base]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!draft || choices || !canManage) return;
    coreApi.api.get(`${base}/grids/data-choices`).then(res => setChoices(res.data.datasets)).catch(() => setChoices([]));
  }, [coreApi.api, base, draft, choices, canManage]);

  const grids = (shown && shown.grids) || [];
  const search = coreApi.useSearchedRows(grids, { rememberAs: `cryoem.experiments.gridSearch.${experimentId}`,
    text: g => [g.box_number, g.position, g.sample, g.cassette_position, collectedWord(g), g.data_label].join(' ') });
  const table = coreApi.useSortedRows(search.rows, COLUMNS, { rememberAs: 'cryoem.experiments.grids', defaultSort: null });

  if (!shown) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
  const { cassette, uses_pato: ebic, may_import: mayImport } = shown;

  const send = (request, done) => {
    setFormError('');
    setError('');
    setBusy(true);
    request.then(res => { setShown(res.data); if (res.data.report) setReport(res.data.report); if (done) done(); })
      .catch(err => { const m = messageOf(err); if (draft) setFormError(m); else setError(m); if (isStale(err)) load(); })
      .finally(() => setBusy(false));
  };
  const edit = g => {
    setFormError('');
    setDraft({
      box_id: g.box_id, position: g.position, version: g.version,
      cassette_position: g.cassette_position || '', collected: g.collected === true ? 'yes' : g.collected === false ? 'no' : '',
      data: g.data_id ? `d${g.data_id}` : ''
    });
  };
  const cancel = () => { setDraft(null); setFormError(''); };
  const current = draft ? grids.find(g => g.box_id === draft.box_id && g.position === draft.position) : null;
  const change = patch => setDraft({ ...draft, ...patch });
  const save = () => send(coreApi.api.put(`${base}/grids`, {
    box_id: draft.box_id, position: draft.position, version: draft.version,
    cassette_position: draft.cassette_position === '' ? null : Number(draft.cassette_position),
    collected: draft.collected === 'yes' ? true : draft.collected === 'no' ? false : null,
    ...(draft.data.startsWith('d') ? { data_id: Number(draft.data.slice(1)) } : draft.data.startsWith('r') ? { raw_dataset_id: Number(draft.data.slice(1)) } : {})
  }), cancel);
  const importAtlas = grid => send(coreApi.api.post(`${base}/grids/atlas-import`, grid ? { box_id: grid.box_id, position: grid.position } : {}, { timeout: 120000 }));
  const removeAtlas = image => send(coreApi.api.delete(`${base}/screenings/${image.screening_id}/images/${image.id}`).then(() => coreApi.api.get(`${base}/grids`)));
  const usedBy = n => grids.find(g => g.cassette_position === n && current && !(g.box_id === current.box_id && g.position === current.position));
  const rawOnly = (choices || []).filter(r => !(shown.datasets || []).some(d => d.raw_id === r.id));

  return (
    <div>
      <div className="mff-toolbar">
        <coreApi.ui.SearchBox search={search} placeholder="Search box, sample, cassette…" />
        {canManage && mayImport && grids.length > 0 && (
          <button type="button" className="mff-btn" disabled={busy} onClick={() => importAtlas(null)}>
            {busy ? 'Importing…' : 'Import the atlases'}
          </button>
        )}
        <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="grid_atlas">Where do atlases come from?</coreApi.ui.HelpTip>
      </div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {report && (
        <div className="mff-note" role="status">
          <ul style={{ margin: 0 }}>
            {report.map(r => (
              <li key={`${r.box_id}-${r.position}-${r.label}`}>
                {r.label}: {r.problem ? r.problem : `${r.added} picture${r.added === 1 ? '' : 's'} added`}
                {r.problem && r.added ? ` (${r.added} added)` : ''}
              </li>
            ))}
          </ul>
          <button type="button" className="mff-btn mff-btn-small" onClick={() => setReport(null)}>Close</button>
        </div>
      )}
      {!grids.length ? <div className="mff-hint">The samples of this experiment have no grid box yet. Add them on the Samples part.</div> : !table.rows.length ? <div className="mff-hint">No grid matches the search.</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table" aria-label="Grids">
            <thead>
              <tr>
                <coreApi.ui.SortHeader table={table} column="box" label="Grid box">Grid box</coreApi.ui.SortHeader>
                <coreApi.ui.SortHeader table={table} column="position" label="Position">Position</coreApi.ui.SortHeader>
                <coreApi.ui.SortHeader table={table} column="sample" label="Sample">Sample</coreApi.ui.SortHeader>
                {cassette && <coreApi.ui.SortHeader table={table} column="cassette" label="Cassette position">Cassette position</coreApi.ui.SortHeader>}
                {ebic && <coreApi.ui.SortHeader table={table} column="collected" label="Data">Data</coreApi.ui.SortHeader>}
                {ebic && <coreApi.ui.SortHeader table={table} column="data" label="Raw folder">Raw folder</coreApi.ui.SortHeader>}
                <coreApi.ui.SortHeader table={table} column="atlas" label="Atlas">Atlas</coreApi.ui.SortHeader>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(g => (
                <tr key={keyOf(g)}>
                  <td>{g.box_number}</td>
                  <td className="mff-num">{g.position}</td>
                  <td>{g.sample}</td>
                  {cassette && <td className="mff-num">{g.cassette_position || ''}</td>}
                  {ebic && <td>{collectedWord(g)}</td>}
                  {ebic && <td>{g.data_label}</td>}
                  <td>{g.atlas.length ? `${g.atlas.length} picture${g.atlas.length === 1 ? '' : 's'}` : <span className="mff-hint">None yet</span>}</td>
                  <td><button type="button" className="mff-btn mff-btn-small" onClick={() => edit(g)}>{canManage ? 'Edit' : 'Details'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {draft && current && (
        <coreApi.ui.Dialog title={`Grid box ${current.box_number}, position ${current.position}`} width={760} onClose={cancel}
          actions={[
            <button key="cancel" type="button" className="mff-btn" onClick={cancel}>{canManage ? 'Cancel' : 'Close'}</button>,
            ...(canManage ? [<button key="save" type="button" className="mff-btn mff-btn-primary" disabled={busy} onClick={save}>Save</button>] : [])
          ]}>
          <div className="mff-hint">{current.sample}{current.clipped === true ? ' · clipped' : current.clipped === false ? ' · unclipped' : ''}</div>
          <fieldset disabled={!canManage} style={{ border: 0, padding: 0, margin: 0 }}>
            {cassette && (
              <div className="mff-field">
                <label className="mff-label" htmlFor="grid-cassette">
                  <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="cassette_position">Cassette position</coreApi.ui.HelpTip>
                </label>
                <select id="grid-cassette" className="mff-input mff-input-block" value={draft.cassette_position} onChange={e => change({ cassette_position: e.target.value })}>
                  <option value="">Not said</option>
                  {CASSETTE.map(n => {
                    const other = usedBy(n);
                    return <option key={n} value={n}>{n}{other ? ` (box ${other.box_number}, position ${other.position})` : ''}</option>;
                  })}
                </select>
              </div>
            )}
            {ebic && (
              <>
                <div className="mff-field">
                  <label className="mff-label" htmlFor="grid-collected">
                    <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="grid_collected">Data on this grid</coreApi.ui.HelpTip>
                  </label>
                  <select id="grid-collected" className="mff-input mff-input-block" value={draft.collected} onChange={e => change({ collected: e.target.value })}>
                    {COLLECTED.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                  </select>
                </div>
                {draft.collected === 'yes' && (
                  <div className="mff-field">
                    <label className="mff-label" htmlFor="grid-data">
                      <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="grid_raw_folder">Raw folder of the data</coreApi.ui.HelpTip>
                    </label>
                    <select id="grid-data" className="mff-input mff-input-block" value={draft.data} onChange={e => change({ data: e.target.value })}>
                      <option value="">Not linked</option>
                      {(shown.datasets || []).map(d => <option key={`d${d.id}`} value={`d${d.id}`}>{d.label || `Dataset ${d.id}`} (on the Data part)</option>)}
                      {rawOnly.map(r => (
                        <option key={`r${r.id}`} value={`r${r.id}`}>{r.name}{r.date ? `, ${coreApi.dates.formatDate(r.date)}` : ''}</option>
                      ))}
                    </select>
                  </div>
                )}
              </>
            )}
          </fieldset>
          <div className="mff-field">
            <div className="mff-label">Atlas</div>
            {current.atlas.length === 0 && <div className="mff-hint">No atlas yet.</div>}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '10px' }}>
              {current.atlas.map(image => (
                <ImageThumb key={image.id} api={coreApi.api} src={`${base}/screenings/${image.screening_id}/images/${image.id}`} image={image}
                  onRemove={canManage ? removeAtlas : () => {}} disabled={!canManage || busy} />
              ))}
            </div>
            {canManage && mayImport && (
              <div className="mff-toolbar">
                <button type="button" className="mff-btn mff-btn-small" disabled={busy || !current.cassette_position} onClick={() => importAtlas(current)}>
                  Import the atlas from the downloaded data
                </button>
                {!current.cassette_position && <span className="mff-hint">Save the cassette position first: the atlas folder is found by it.</span>}
              </div>
            )}
          </div>
          {formError && <div className="mff-error" role="alert">{formError}</div>}
        </coreApi.ui.Dialog>
      )}
    </div>
  );
}

export default ExperimentGrids;
