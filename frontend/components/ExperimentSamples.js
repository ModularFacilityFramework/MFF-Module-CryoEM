// The Samples sub-tab of an experiment: one line per sample, of any project,
// with the decision and the grid preparation.
import React, { useEffect, useState } from 'react';
import { useListSearch, hasWords } from '../listSearch';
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
const EDITED = ['decision', 'reason', ...GRID_FIELDS.map(f => f[0])];
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const draftOf = line => ({ version: line.version, ...Object.fromEntries(EDITED.map(k => [k, line[k]])) });
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px 12px', margin: '8px 0' };

// the picker of the samples to add: only those the person may see
function AddSamples({ coreApi, experimentId, onAdded, onClose }) {
  const [choices, setChoices] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = coreApi.usePageState('cryoem.experiments.sampleSearch', '', v => typeof v === 'string');
  const [ticked, setTicked] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    coreApi.api.get(`/cryoem/experiments/${experimentId}/sample-choices`)
      .then(res => setChoices(res.data))
      .catch(err => { setChoices([]); setError(messageOf(err)); });
  }, [coreApi.api, experimentId]);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (choices || []).filter(s => words.every(w => `${s.name} ${s.owner_name} ${s.project_label}`.toLowerCase().includes(w)));
  const table = coreApi.useSortedRows(shown, CHOICE_COLUMNS, { rememberAs: 'cryoem.experiments.choices', defaultSort: null });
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
        <input className="mff-input" style={{ width: '240px' }} type="search" placeholder="Search sample, owner, project…" value={search}
          aria-label="Search the samples to add" onChange={e => setSearch(e.target.value)} />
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
              {!table.rows.length && <tr><td colSpan={5}>No sample to add. Samples are entered on the Sample tab.</td></tr>}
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
  const { words, box } = useListSearch(coreApi, `cryoem.experiments.lineSearch.${experiment.id}`, 'Search sample, owner, project…', 'Search the samples of this experiment');
  const shownLines = lines.filter(l => hasWords(words, l.name, l.owner_name, l.project_label, wordOf(DECISIONS, l.decision), l.grid_type));
  const table = coreApi.useSortedRows(shownLines, COLUMNS, { rememberAs: 'cryoem.experiments.samples', defaultSort: null });
  // a saved open line that is gone shows nothing
  const editing = lines.find(l => l.id === openLine);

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
    if (!window.confirm(`Remove ${line.name} from this experiment? Its grid preparation here is lost. The sample itself stays.`)) return;
    act(coreApi.api.delete(`${base}/lines/${line.id}`), res => { drop(line.id); setOpenLine(null); onChanged(res.data); });
  };
  const copy = line => act(coreApi.api.post(`${base}/lines/${line.id}/copy`, { to: Number(copyTo) }),
    () => { setCopyTo(''); setNote(`${line.name} is now on that experiment too.`); });

  const others = experiments.filter(e => e.id !== experiment.id && e.status !== 'closed');

  function panel(line, onClose) {
    const draft = drafts[line.id] || draftOf(line);
    const change = patch => setDrafts(all => ({ ...all, [line.id]: { ...draftOf(line), ...all[line.id], ...patch } }));
    const newer = !!drafts[line.id] && drafts[line.id].version !== line.version;
    return (
      <coreApi.ui.Dialog title={`Grid preparation: ${line.name}`} width={760} onClose={onClose}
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
          <div className="mff-hint">{line.sample_there ? 'This sample is in a project you cannot see: its details are not shown.' : 'The sample record has been deleted.'}</div>
        )}
        <div style={gridStyle}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label className="mff-label" htmlFor={`line-${line.id}-reason`}>Reason for the decision</label>
            <input id={`line-${line.id}-reason`} className="mff-input mff-input-block" value={draft.reason} disabled={!canManage} onChange={e => change({ reason: e.target.value })} />
          </div>
          <div className="mff-hint" style={{ gridColumn: '1 / -1' }}>
            <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="grid_preparation">Grid preparation</coreApi.ui.HelpTip>
          </div>
          {GRID_FIELDS.map(([key, label]) => (
            <div key={key}>
              <label className="mff-label" htmlFor={`line-${line.id}-${key}`}>{label}</label>
              <input id={`line-${line.id}-${key}`} className="mff-input mff-input-block" value={draft[key]} disabled={!canManage} onChange={e => change({ [key]: e.target.value })} />
            </div>
          ))}
        </div>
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
        {box}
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
