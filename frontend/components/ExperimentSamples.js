// The Samples sub-tab of an experiment: one line per sample, of any project,
// with the decision and the grid preparation.
import React, { useEffect, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Help, Tip, headTip } from '../help';
import { formatDate } from '../dates';
import { DECISIONS, GRID_FIELDS, wordOf, experimentName, isStale, messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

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
const labelStyle = { display: 'block', fontSize: '11px', fontWeight: 'bold', marginBottom: '2px' };
const inputStyle = { ...styles.input, width: '100%', fontSize: '12px', padding: '4px 6px' };
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '8px 12px', margin: '8px 0' };

// the picker of the samples to add: only those the person may see
function AddSamples({ coreApi, experimentId, onAdded, onClose }) {
  const [choices, setChoices] = useState(null);
  const [error, setError] = useState('');
  const [search, setSearch] = usePageState(coreApi, 'experiments.sampleSearch', '', v => typeof v === 'string');
  const [ticked, setTicked] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    coreApi.api.get(`/cryoem/experiments/${experimentId}/sample-choices`)
      .then(res => setChoices(res.data))
      .catch(err => { setChoices([]); setError(messageOf(err)); });
  }, [coreApi.api, experimentId]);
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = (choices || []).filter(s => words.every(w => `${s.name} ${s.owner_name} ${s.project_label}`.toLowerCase().includes(w)));
  const table = useTableSort(coreApi, shown, CHOICE_COLUMNS, 'cryoem.experiments.choices');
  const toggle = id => setTicked(list => (list.includes(id) ? list.filter(i => i !== id) : [...list, id]));

  function add() {
    setBusy(true);
    coreApi.api.post(`/cryoem/experiments/${experimentId}/lines`, { sample_ids: ticked })
      .then(res => { onAdded(res.data); onClose(); })
      .catch(err => { setError(messageOf(err)); setBusy(false); });
  }

  return (
    <div style={styles.section}>
      <div style={styles.toolbar}>
        <input style={{ ...styles.input, width: '240px' }} type="search" placeholder="Search sample, owner, project…" value={search}
          aria-label="Search the samples to add" onChange={e => setSearch(e.target.value)} />
        <button type="button" style={styles.button} disabled={!ticked.length || busy} onClick={add}>
          Add {ticked.length || ''} sample{ticked.length === 1 ? '' : 's'}
        </button>
        <button type="button" style={styles.smallButton} onClick={onClose}>Close</button>
      </div>
      {error && <div style={styles.error} role="alert">{error}</div>}
      {choices === null ? <div style={styles.hint}>Loading…</div> : (
        <div style={{ ...styles.scroll, maxHeight: '320px', overflow: 'auto' }}>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}></th>
                {CHOICE_HEADS.map(([column, label]) => <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>)}
              </tr>
            </thead>
            <tbody>
              {table.rows.map(s => (
                <tr key={s.id}>
                  <td style={styles.td}><input type="checkbox" checked={ticked.includes(s.id)} aria-label={`Add ${s.name}`} onChange={() => toggle(s.id)} /></td>
                  <td style={styles.td}>{s.name}</td>
                  <td style={styles.td}>{s.owner_name}</td>
                  <td style={styles.td}>{s.project_label}</td>
                  <td style={styles.td}>{formatDate(s.updated_at)}</td>
                </tr>
              ))}
              {!table.rows.length && <tr><td style={styles.td} colSpan={5}>No sample to add. Samples are entered on the Sample tab.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ExperimentSamples({ coreApi, data, experiments, canManage, onChanged, onReload }) {
  const { experiment, lines } = data;
  const base = `/cryoem/experiments/${experiment.id}`;
  const [adding, setAdding] = usePageState(coreApi, `experiments.adding.${experiment.id}`, false, v => typeof v === 'boolean');
  const [openLine, setOpenLine] = usePageState(coreApi, `experiments.openLine.${experiment.id}`, null, v => v === null || Number.isInteger(v));
  // what is typed and not saved, by line
  const [drafts, setDrafts] = usePageState(coreApi, `experiments.lineDrafts.${experiment.id}`, {}, isMap);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [copyTo, setCopyTo] = useState('');
  const table = useTableSort(coreApi, lines, COLUMNS, 'cryoem.experiments.samples');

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
  const save = line => act(coreApi.api.put(`${base}/lines/${line.id}`, drafts[line.id]), res => { drop(line.id); onChanged(res.data); });
  const remove = line => {
    if (!window.confirm(`Remove ${line.name} from this experiment? Its grid preparation here is lost. The sample itself stays.`)) return;
    act(coreApi.api.delete(`${base}/lines/${line.id}`), res => { drop(line.id); setOpenLine(null); onChanged(res.data); });
  };
  const copy = line => act(coreApi.api.post(`${base}/lines/${line.id}/copy`, { to: Number(copyTo) }),
    () => { setCopyTo(''); setNote(`${line.name} is now on that experiment too.`); });

  const others = experiments.filter(e => e.id !== experiment.id && e.status !== 'closed');

  function panel(line) {
    const draft = drafts[line.id] || draftOf(line);
    const change = patch => setDrafts(all => ({ ...all, [line.id]: { ...draftOf(line), ...all[line.id], ...patch } }));
    const newer = !!drafts[line.id] && drafts[line.id].version !== line.version;
    return (
      <div>
        {line.details ? (
          <div style={styles.hint}>
            {[['Symmetry', line.details.symmetry], ['Concentration', line.details.concentration], ['Buffer', line.details.buffer]]
              .filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join(' · ') || 'The sample record holds no more.'}
          </div>
        ) : (
          <div style={styles.hint}>{line.sample_there ? 'This sample is in a project you cannot see: its details are not shown.' : 'The sample record has been deleted.'}</div>
        )}
        <div style={gridStyle}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle} htmlFor={`line-${line.id}-reason`}>Reason for the decision</label>
            <input id={`line-${line.id}-reason`} style={inputStyle} value={draft.reason} disabled={!canManage} onChange={e => change({ reason: e.target.value })} />
          </div>
          <div style={{ gridColumn: '1 / -1', ...styles.hint }}>
            <Tip coreApi={coreApi} tab="experiments" tipKey="grid_preparation">Grid preparation</Tip>
          </div>
          {GRID_FIELDS.map(([key, label]) => (
            <div key={key}>
              <label style={labelStyle} htmlFor={`line-${line.id}-${key}`}>{label}</label>
              <input id={`line-${line.id}-${key}`} style={inputStyle} value={draft[key]} disabled={!canManage} onChange={e => change({ [key]: e.target.value })} />
            </div>
          ))}
        </div>
        {canManage && (
          <div style={styles.toolbar}>
            <button type="button" style={styles.button} disabled={!drafts[line.id]} onClick={() => save(line)}>Save</button>
            {drafts[line.id] && <button type="button" style={styles.smallButton} onClick={() => drop(line.id)}>{newer ? 'Load the saved one' : 'Undo changes'}</button>}
            <span style={{ flex: 1 }} />
            {others.length > 0 && (
              <>
                <select style={styles.input} value={copyTo} aria-label={`Experiment to copy ${line.name} to`} onChange={e => setCopyTo(e.target.value)}>
                  <option value="">Also put on…</option>
                  {others.map(e => <option key={e.id} value={e.id}>{experimentName(e)}</option>)}
                </select>
                <button type="button" style={styles.smallButton} disabled={!copyTo} onClick={() => copy(line)}>Copy</button>
              </>
            )}
            <button type="button" style={{ ...styles.smallButton, color: 'var(--danger)' }} onClick={() => remove(line)}>Remove from experiment</button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div>
      <div style={styles.toolbar}>
        {canManage && <button type="button" style={styles.button} aria-expanded={adding} onClick={() => setAdding(!adding)}>+ Add samples</button>}
        <Help coreApi={coreApi} page="experiments" anchor="samples" label="Samples" />
      </div>
      {adding && canManage && <AddSamples coreApi={coreApi} experimentId={experiment.id} onAdded={onChanged} onClose={() => setAdding(false)} />}
      {error && <div style={styles.error} role="alert">{error}</div>}
      {note && <div style={styles.info} role="status">{note}</div>}
      {!lines.length ? <div style={styles.hint}>No sample on this experiment yet.</div> : (
        <div style={styles.scroll}>
          <table style={styles.table}>
            <thead>
              <tr>
                {HEADS.map(([column, label]) => (
                  <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>
                    {headTip(coreApi, 'experiments', TIPS, column, label)}
                  </SortTh>
                ))}
                <th style={styles.th}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(line => (
                <React.Fragment key={line.id}>
                  <tr>
                    <td style={styles.td}>{line.name}</td>
                    <td style={styles.td}>{line.owner_name}</td>
                    <td style={styles.td}>{line.project_label}</td>
                    <td style={styles.td}>
                      {canManage ? (
                        <select style={styles.input} value={line.decision} aria-label={`Decision for ${line.name}`} onChange={e => decide(line, e.target.value)}>
                          {DECISIONS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                        </select>
                      ) : wordOf(DECISIONS, line.decision)}
                    </td>
                    <td style={styles.td}>{line.grid_type}</td>
                    <td style={styles.td}>
                      <button type="button" style={styles.smallButton} aria-expanded={openLine === line.id}
                        onClick={() => { setOpenLine(openLine === line.id ? null : line.id); setCopyTo(''); }}>
                        {openLine === line.id ? 'Close' : 'Details'}
                      </button>
                      {drafts[line.id] && <span style={styles.hint}> not saved</span>}
                    </td>
                  </tr>
                  {openLine === line.id && <tr><td style={{ ...styles.td, backgroundColor: 'var(--surface-alt)' }} colSpan={HEADS.length + 1}>{panel(line)}</td></tr>}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ExperimentSamples;
