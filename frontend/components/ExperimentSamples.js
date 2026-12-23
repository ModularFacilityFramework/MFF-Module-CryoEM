// The Samples sub-tab of an experiment: one line per sample, of any project,
// with the decision and the grid preparation.
import React, { useEffect, useState } from 'react';
import BoxPicture from './BoxPicture';
import { DECISIONS, GRID_FIELDS, wordOf, experimentName, isStale, messageOf } from '../experimentFormat';

const COLUMNS = {
  name: { value: l => l.name, type: 'text' },
  owner: { value: l => l.owner_name, type: 'text' },
  project: { value: l => l.project_label, type: 'text' },
  decision: { value: l => wordOf(DECISIONS, l.decision), type: 'text' },
  grid: { value: l => l.grid_type, type: 'text' }
};
const HEADS = [['name', 'Sample'], ['owner', 'Owner'], ['project', 'Project'], ['decision', 'Decision'], ['grid', 'Grid type']];
const TIPS = { decision: 'decision' };
const CHOICE_COLUMNS = {
  name: { value: s => s.name, type: 'text' },
  owner: { value: s => s.owner_name, type: 'text' },
  project: { value: s => s.project_label, type: 'text' },
  changed: { value: s => s.updated_at, type: 'date' }
};
const CHOICE_HEADS = [['name', 'Sample'], ['owner', 'Owner'], ['project', 'Project'], ['changed', 'Last change']];
const EDITED = ['decision', 'reason'];
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const draftOf = line => ({ version: line.version, ...Object.fromEntries(EDITED.map(k => [k, line[k]])) });
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px 12px', margin: '8px 0' };

// the picker of the samples to add: only those the person may see
function AddSamples({ coreApi, experimentId, onAdded, onClose }) {
  const [choices, setChoices] = useState(null);
  const [error, setError] = useState('');
  const [ticked, setTicked] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    coreApi.api.get(`/cryoem/experiments/${experimentId}/sample-choices`)
      .then(res => setChoices(res.data))
      .catch(err => { setChoices([]); setError(messageOf(err)); });
  }, [coreApi.api, experimentId]);
  const search = coreApi.useSearchedRows(choices || [], { rememberAs: 'cryoem.experiments.sampleChoices',
    text: s => [s.name, s.owner_name, s.project_label].join(' ') });
  const table = coreApi.useSortedRows(search.rows, CHOICE_COLUMNS, { rememberAs: 'cryoem.experiments.choices', defaultSort: null });
  const toggle = id => setTicked(list => (list.includes(id) ? list.filter(i => i !== id) : [...list, id]));

  function add() {
    setBusy(true);
    coreApi.api.post(`/cryoem/experiments/${experimentId}/lines`, { sample_ids: ticked })
      .then(res => { onAdded(res.data); onClose(); })
      .catch(err => { setError(messageOf(err)); setBusy(false); });
  }

  return (
    <coreApi.ui.Dialog title="Add samples" width={900} onClose={onClose}
      actions={[
        <button key="close" type="button" className="mff-btn" onClick={onClose}>Cancel</button>,
        <button key="add" type="button" className="mff-btn mff-btn-primary" disabled={!ticked.length || busy} onClick={add}>
          Add {ticked.length || ''} sample{ticked.length === 1 ? '' : 's'}
        </button>
      ]}>
      <div className="mff-toolbar">
        <coreApi.ui.SearchBox search={search} placeholder="Search sample, owner, project…" />
      </div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {choices === null ? <div className="mff-hint">Loading…</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                <th></th>
                {CHOICE_HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
              </tr>
            </thead>
            <tbody>
              {table.rows.map(s => (
                <tr key={s.id}>
                  <td><input type="checkbox" checked={ticked.includes(s.id)} aria-label={`Add ${s.name}`} onChange={() => toggle(s.id)} /></td>
                  <td>{s.name}</td>
                  <td>{s.owner_name}</td>
                  <td>{s.project_label}</td>
                  <td>{coreApi.dates.formatDate(s.updated_at)}</td>
                </tr>
              ))}
              {!table.rows.length && <tr><td colSpan={5}>No sample to add. Samples are made in Science.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </coreApi.ui.Dialog>
  );
}

function ExperimentSamples({ coreApi, data, experiments, canManage, onChanged, onReload }) {
  const { experiment, lines } = data;
  const base = `/cryoem/experiments/${experiment.id}`;
  const [adding, setAdding] = coreApi.usePageState(`cryoem.experiments.adding.${experiment.id}`, false, v => typeof v === 'boolean');
  const [openLine, setOpenLine] = coreApi.usePageState(`cryoem.experiments.openLine.${experiment.id}`, null, v => v === null || Number.isInteger(v));
  // what is typed and not saved, by line
  const [drafts, setDrafts] = coreApi.usePageState(`cryoem.experiments.lineDrafts.${experiment.id}`, {}, isMap);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [copyTo, setCopyTo] = useState('');
  // the grid boxes that can be put on a sample, asked for while its panel is open
  const [boxChoices, setBoxChoices] = useState([]);
  const [boxPick, setBoxPick] = useState('');
  const search = coreApi.useSearchedRows(lines, { rememberAs: `cryoem.experiments.lineList.${experiment.id}`,
    text: l => [l.name, l.owner_name, l.project_label, wordOf(DECISIONS, l.decision), l.grid_type].join(' ') });
  const table = coreApi.useSortedRows(search.rows, COLUMNS, { rememberAs: 'cryoem.experiments.samples', defaultSort: null });
  // a saved open line that is gone shows nothing
  const editing = lines.find(l => l.id === openLine);
  const editingId = editing ? editing.id : null;
  useEffect(() => {
    if (editingId === null) return;
    coreApi.api.get(`/cryoem/experiments/${experiment.id}/box-choices`).then(res => setBoxChoices(res.data)).catch(() => setBoxChoices([]));
  }, [coreApi.api, experiment.id, editingId]);

  const drop = id => setDrafts(all => { const rest = { ...all }; delete rest[id]; return rest; });
  const act = (sent, done) => {
    setError('');
    setNote('');
    sent.then(done).catch(err => { setError(messageOf(err)); if (isStale(err)) onReload(); });
  };

  // the decision is saved at once; other unsaved text of the line is kept
  const decide = (line, decision) => act(
    coreApi.api.put(`${base}/lines/${line.id}`, { ...draftOf(line), decision }),
    res => {
      const saved = res.data.lines.find(l => l.id === line.id);
      if (drafts[line.id] && saved) setDrafts(all => ({ ...all, [line.id]: { ...all[line.id], decision, version: saved.version } }));
      onChanged(res.data);
    }
  );
  const save = (line, close) => act(coreApi.api.put(`${base}/lines/${line.id}`, drafts[line.id]), res => { drop(line.id); onChanged(res.data); close(); });
  const remove = line => {
    if (!window.confirm(`Remove ${line.name} from this experiment? Its grid preparation here is lost. The sample itself stays in Science.`)) return;
    act(coreApi.api.delete(`${base}/lines/${line.id}`), res => { drop(line.id); setOpenLine(null); onChanged(res.data); });
  };
  const copy = line => act(coreApi.api.post(`${base}/lines/${line.id}/copy`, { to: Number(copyTo) }),
    () => { setCopyTo(''); setNote(`${line.name} is now on that experiment too.`); });

  // the boxes a sample used are saved at once
  const putBoxes = (line, ids) => act(coreApi.api.put(`${base}/lines/${line.id}/boxes`, { box_ids: ids }), res => { setBoxPick(''); onChanged(res.data); });

  const others = experiments.filter(e => e.id !== experiment.id && e.status !== 'closed');

  function panel(line, onClose) {
    const draft = drafts[line.id] || draftOf(line);
    const change = patch => setDrafts(all => ({ ...all, [line.id]: { ...draftOf(line), ...all[line.id], ...patch } }));
    const newer = !!drafts[line.id] && drafts[line.id].version !== line.version;
    return (
      <coreApi.ui.Dialog title={`Sample and grids: ${line.name}`} width={760} onClose={onClose}
        actions={[
          ...(canManage && drafts[line.id] ? [<button key="undo" type="button" className="mff-btn" onClick={() => drop(line.id)}>{newer ? 'Load the saved one' : 'Undo changes'}</button>] : []),
          <button key="close" type="button" className="mff-btn" onClick={onClose}>{canManage ? 'Cancel' : 'Close'}</button>,
          ...(canManage ? [<button key="save" type="button" className="mff-btn mff-btn-primary" disabled={!drafts[line.id]} onClick={() => save(line, onClose)}>Save</button>] : [])
        ]}>
        {line.details ? (
          <div className="mff-hint">
            {[['Symmetry', line.details.symmetry], ['Concentration', line.details.concentration], ['Buffer', line.details.buffer]]
              .filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join(' · ') || 'The sample record holds no more.'}
          </div>
        ) : (
          <div className="mff-hint">
            {line.sample_problem || 'This sample is in a project you cannot see, or it is not in Science. Samples are kept in Science.'}
          </div>
        )}
        <div style={gridStyle}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label className="mff-label" htmlFor={`line-${line.id}-reason`}>Reason for the decision</label>
            <input id={`line-${line.id}-reason`} className="mff-input mff-input-block" value={draft.reason} disabled={!canManage} onChange={e => change({ reason: e.target.value })} />
          </div>
        </div>
        <h4 className="mff-box-title">Grid boxes</h4>
        {line.boxes.length > 0 && (
          <div className="mff-toolbar">
            {line.boxes.map(b => (
              <span key={b.id} className="mff-chip mff-chip-outline" title={[b.grid_type, b.device].filter(Boolean).join(', ')}>
                Box {b.number}{b.grid_type ? `: ${b.grid_type}` : ''}
                {canManage && (
                  <button type="button" className="mff-btn-link" aria-label={`Take box ${b.number} off`} onClick={() => putBoxes(line, line.boxes.filter(x => x.id !== b.id).map(x => x.id))}> ×</button>
                )}
              </span>
            ))}
          </div>
        )}
        {line.boxes.length > 0 && (
          <div className="mff-toolbar" style={{ alignItems: 'flex-start' }}>
            {line.boxes.map(b => <div key={b.id}><strong>{b.box_type === 'clipped4' ? '4 clipped' : 'Box'} {b.number}</strong><BoxPicture coreApi={coreApi} box={b} /></div>)}
          </div>
        )}
        {canManage && (
          <div className="mff-toolbar">
            <select className="mff-input" value={boxPick} aria-label={`Grid box to add to ${line.name}`} onChange={e => setBoxPick(e.target.value)}>
              <option value="">Add a grid box…</option>
              {[...boxChoices].filter(b => !line.boxes.some(x => x.id === b.id) && !b.archived)
                .sort((a, b) => Number(b.sample_id === line.sample_id) - Number(a.sample_id === line.sample_id))
                .map(b => <option key={b.id} value={b.id}>{[`Box ${b.number}`, b.sample_name, b.user_name, b.grid_type].filter(Boolean).join(', ')}</option>)}
            </select>
            <button type="button" className="mff-btn mff-btn-small" disabled={!boxPick}
              onClick={() => putBoxes(line, [...line.boxes.map(b => b.id), Number(boxPick)])}>Add</button>
          </div>
        )}
        {!line.boxes.length && <div className="mff-hint">No grid box yet. Boxes are made on the Grid boxes tab.</div>}
        {line.boxes.length > 0 && (
          <dl className="mff-facts">
            {GRID_FIELDS.filter(([key]) => line[key]).map(([key, label]) => (
              <React.Fragment key={key}><dt>{label}</dt><dd>{line[key]}</dd></React.Fragment>
            ))}
          </dl>
        )}
        {!line.boxes.length && Object.keys(line.earlier || {}).length > 0 && (
          <>
            <div className="mff-hint">Typed before grid boxes existed:</div>
            <dl className="mff-facts">
              {GRID_FIELDS.filter(([key]) => line.earlier[key]).map(([key, label]) => (
                <React.Fragment key={key}><dt>{label}</dt><dd>{line.earlier[key]}</dd></React.Fragment>
              ))}
            </dl>
          </>
        )}
        {canManage && (
          <div className="mff-toolbar">
            <span style={{ flex: 1 }} />
            {others.length > 0 && (
              <>
                <select className="mff-input" value={copyTo} aria-label={`Experiment to copy ${line.name} to`} onChange={e => setCopyTo(e.target.value)}>
                  <option value="">Also put on…</option>
                  {others.map(e => <option key={e.id} value={e.id}>{experimentName(e)}</option>)}
                </select>
                <button type="button" className="mff-btn mff-btn-small" disabled={!copyTo} onClick={() => copy(line)}>Copy</button>
              </>
            )}
            <button type="button" className="mff-btn mff-btn-small" style={{ color: 'var(--danger)' }} onClick={() => remove(line)}>Remove from experiment</button>
          </div>
        )}
        {error && <div className="mff-error" role="alert">{error}</div>}
      </coreApi.ui.Dialog>
    );
  }

  return (
    <div>
      <div className="mff-toolbar">
        {canManage && <button type="button" className="mff-btn mff-btn-primary" onClick={() => setAdding(true)}>+ Add samples</button>}
        <coreApi.ui.SearchBox search={search} placeholder="Search sample, owner, project…" />
      </div>
      {adding && canManage && <AddSamples coreApi={coreApi} experimentId={experiment.id} onAdded={onChanged} onClose={() => setAdding(false)} />}
      {error && <div className="mff-error" role="alert">{error}</div>}
      {note && <div className="mff-note" role="status">{note}</div>}
      {!table.rows.length ? <div className="mff-hint">{lines.length ? 'No sample matches the search.' : 'No sample on this experiment yet.'}</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => (
                  <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>
                    {TIPS[column] ? <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey={TIPS[column]}>{label}</coreApi.ui.HelpTip> : label}
                  </coreApi.ui.SortHeader>
                ))}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(line => (
                <tr key={line.id}>
                  <td>{line.name}</td>
                  <td>{line.owner_name}</td>
                  <td>{line.project_label}</td>
                  <td>
                    {canManage ? (
                      <select className="mff-input" value={line.decision} aria-label={`Decision for ${line.name}`} onChange={e => decide(line, e.target.value)}>
                        {DECISIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                      </select>
                    ) : wordOf(DECISIONS, line.decision)}
                  </td>
                  <td>{line.grid_type}</td>
                  <td>
                    <button type="button" className="mff-btn mff-btn-small"
                      onClick={() => { setOpenLine(line.id); setCopyTo(''); }}>
                      {canManage ? 'Edit' : 'Details'}
                    </button>
                    {drafts[line.id] && <span className="mff-hint"> not saved</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && panel(editing, () => { setOpenLine(null); setCopyTo(''); })}
    </div>
  );
}

export default ExperimentSamples;
