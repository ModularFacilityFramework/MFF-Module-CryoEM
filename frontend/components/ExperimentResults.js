// The Results sub-tab of an experiment: for each sample, the cryoSPARC project,
// workspace and final job (and a local refinement) a person chose, with the
// figures read from cryoSPARC. Every update is a new record; the earlier ones
// stay as the history. A person validates a record, or deletes it.
import React, { useCallback, useEffect, useState } from 'react';
import { messageOf } from '../experimentFormat';

const figureOf = (record, key) => (record && record.figures && record.figures[key] !== undefined && record.figures[key] !== null ? record.figures[key] : '');
const latestOf = s => s.records[0] || null;
const placeOf = r => (r ? [r.project, r.workspace, r.job].filter(Boolean).join(' ') : '');
const stateOf = r => (!r ? '' : r.legacy ? 'Earlier choice' : r.validated ? 'Validated' : 'Not validated');
const COLUMNS = {
  sample: { value: s => s.sample, type: 'text' },
  job: { value: s => placeOf(latestOf(s)), type: 'text' },
  resolution: { value: s => figureOf(latestOf(s), 'resolution_a'), type: 'number' },
  symmetry: { value: s => figureOf(latestOf(s), 'symmetry'), type: 'text' },
  particles: { value: s => figureOf(latestOf(s), 'particles'), type: 'number' },
  records: { value: s => s.records.length, type: 'number' },
  state: { value: s => stateOf(latestOf(s)), type: 'text' }
};
const HEADS = [['sample', 'Sample'], ['job', 'Latest final job'], ['resolution', 'Resolution (Å)'], ['symmetry', 'Symmetry'], ['particles', 'Particles'], ['records', 'Records'], ['state', 'State']];
const FIGURES = [
  ['resolution_a', 'Resolution (Å)'], ['symmetry', 'Symmetry'], ['particles', 'Particles'], ['bfactor', 'B-factor (Å²)'], ['micrographs', 'Micrographs'],
  ['box_px', 'Box size (pixels)'], ['pixel_a', 'Pixel size (Å)'], ['defocus_min_um', 'Defocus, lowest (µm)'], ['defocus_max_um', 'Defocus, highest (µm)']
];
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: '8px 12px', margin: '8px 0' };
const cardStyle = { border: '1px solid var(--line)', borderRadius: '6px', padding: '8px 10px', margin: '8px 0', backgroundColor: 'var(--surface)' };

// project, workspace, then the finished jobs of the workspace: the final job and a local refinement
function Chooser({ coreApi, base, picked, onPick, onSave, busy, onError }) {
  const [projects, setProjects] = useState(null);
  const [jobs, setJobs] = useState({ project: '', list: null });
  const { project, workspace, job, local } = picked;
  useEffect(() => {
    coreApi.api.get(`${base}/cryosparc`).then(res => setProjects(res.data.projects))
      .catch(err => { setProjects([]); onError(messageOf(err)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coreApi.api, base]);
  const offered = !!projects && projects.some(p => p.uid === project);
  useEffect(() => {
    if (!offered) return;
    setJobs({ project, list: null });
    coreApi.api.get(`${base}/cryosparc/${project}`).then(res => setJobs({ project, list: res.data.jobs }))
      .catch(err => { setJobs({ project, list: [] }); onError(messageOf(err)); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coreApi.api, base, project, offered]);

  if (!projects) return <div className="mff-hint">Asking cryoSPARC…</div>;
  if (!projects.length) return <div className="mff-hint">This sample's data has not been sent to cryoSPARC through MFF. Choosing another project needs the cryoSPARC right.</div>;
  const all = jobs.project === project && jobs.list ? [...jobs.list].reverse() : [];
  const workspaces = [...new Set(all.map(j => j.workspace).filter(Boolean))].sort();
  const list = workspace ? all.filter(j => j.workspace === workspace) : all;
  const label = j => `${j.uid} ${j.title || j.type}${j.workspace ? ` (${j.workspace})` : ''}`;
  return (
    <div style={gridStyle}>
      <div>
        <label className="mff-label" htmlFor="result-project">cryoSPARC project</label>
        <select id="result-project" className="mff-input mff-input-block" value={offered ? project : ''} onChange={e => onPick({ project: e.target.value, workspace: '', job: '', local: '' })}>
          <option value="">Choose…</option>
          {projects.map(p => <option key={p.uid} value={p.uid}>{p.uid} {p.title}{p.exported ? ' (this data)' : ''}</option>)}
        </select>
      </div>
      <div>
        <label className="mff-label" htmlFor="result-workspace">Workspace</label>
        <select id="result-workspace" className="mff-input mff-input-block" value={workspace} disabled={!offered} onChange={e => onPick({ workspace: e.target.value, job: '', local: '' })}>
          <option value="">All of the project</option>
          {workspaces.map(w => <option key={w} value={w}>{w}</option>)}
        </select>
      </div>
      <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
        <label className="mff-label" htmlFor="result-job">Final job (the best refinement)</label>
        <select id="result-job" className="mff-input mff-input-block" value={list.some(j => j.uid === job) ? job : ''} disabled={!offered} onChange={e => onPick({ job: e.target.value })}>
          <option value="">{offered && !jobs.list ? 'Asking cryoSPARC…' : 'Choose…'}</option>
          {list.map(j => <option key={j.uid} value={j.uid}>{label(j)}</option>)}
        </select>
      </div>
      <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
        <label className="mff-label" htmlFor="result-local">Local refinement (if there is one)</label>
        <select id="result-local" className="mff-input mff-input-block" value={list.some(j => j.uid === local) ? local : ''} disabled={!offered} onChange={e => onPick({ local: e.target.value })}>
          <option value="">None</option>
          {list.map(j => <option key={j.uid} value={j.uid}>{label(j)}</option>)}
        </select>
      </div>
      <div style={{ alignSelf: 'end' }}>
        <button type="button" className="mff-btn mff-btn-primary" disabled={busy || !list.some(j => j.uid === job)} onClick={onSave}>
          {busy ? 'Reading…' : 'Save as a new record'}
        </button>
      </div>
    </div>
  );
}

const EMPTY_PICK = { project: '', workspace: '', job: '', local: '' };

function ExperimentResults({ coreApi, data, canManage }) {
  const base = `/cryoem/experiments/${data.experiment.id}`;
  const [shown, setShown] = useState(null);
  const [openId, setOpenId] = coreApi.usePageState(`cryoem.experiments.openResult.${data.experiment.id}`, null, v => v === null || Number.isInteger(v));
  const [picks, setPicks] = coreApi.usePageState(`cryoem.experiments.resultPicks.${data.experiment.id}`, {}, isMap);
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const search = coreApi.useSearchedRows((shown && shown.samples) || [], { rememberAs: `cryoem.experiments.resultList.${data.experiment.id}`,
    text: s => [s.sample, placeOf(latestOf(s)), stateOf(latestOf(s))].join(' ') });
  const table = coreApi.useSortedRows(search.rows, COLUMNS, { rememberAs: 'cryoem.experiments.results', defaultSort: null });

  const load = useCallback(() => coreApi.api.get(`${base}/results`)
    .then(res => { setShown(res.data); setError(''); })
    .catch(err => setError(messageOf(err))), [coreApi.api, base]);
  useEffect(() => { load(); }, [load]);

  const act = (sent, done) => {
    setError('');
    setBusy(true);
    sent.then(res => { setShown(res.data); if (done) done(); })
      .catch(err => setError(messageOf(err)))
      .finally(() => setBusy(false));
  };

  if (!shown) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;
  const sample = shown.samples.find(s => s.line_id === openId);
  const showTime = value => (value ? coreApi.dates.formatDateTime(value) : '');

  function record(r) {
    const url = `${base}/results/${r.id}`;
    const local = r.local;
    return (
      <div key={r.id} style={cardStyle}>
        <div className="mff-toolbar">
          <span><strong>{placeOf(r)}</strong> {r.title}</span>
          {r.link && <a href={r.link}>Open in cryoSPARC</a>}
          <span style={{ flex: 1 }} />
          <span className="mff-hint">{stateOf(r)}</span>
        </div>
        <div style={gridStyle}>
          {FIGURES.map(([key, label]) => (
            <div key={key}>
              <div className="mff-label">{label}</div>
              <div style={{ fontSize: '13px' }}>{figureOf(r, key) === '' ? <span className="mff-hint">not recorded</span> : String(figureOf(r, key))}</div>
            </div>
          ))}
          {local && (
            <div style={{ gridColumn: 'span 2' }}>
              <div className="mff-label">Local refinement</div>
              <div style={{ fontSize: '13px' }}>
                {local.job} {local.title}
                {local.figures.resolution_a !== undefined && local.figures.resolution_a !== null ? `, ${local.figures.resolution_a} Å` : ''}
                {local.figures.symmetry ? `, ${local.figures.symmetry}` : ''}
              </div>
            </div>
          )}
        </div>
        {r.note && <div className="mff-hint">{r.note}</div>}
        <div className="mff-hint">
          {r.legacy
            ? `An earlier choice, made for the dataset ${r.label || ''}, before records were kept.`
            : `Read from cryoSPARC on ${showTime(r.read_at)}; chosen by ${r.chosen_by || 'someone no longer listed'} on ${showTime(r.chosen_at)}.`}
          {r.validated ? ` Validated by ${r.validated.by || 'someone no longer listed'} on ${showTime(r.validated.at)}.` : ''}
          {r.figures.resolution_job ? ` The resolution and B-factor are those of ${r.figures.resolution_job}, the refinement before it.` : ''}
        </div>
        {canManage && (
          <div className="mff-toolbar">
            {!r.legacy && (r.validated
              ? <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={() => act(coreApi.api.put(`${url}/validated`, { validated: false }))}>Take back the validation</button>
              : <button type="button" className="mff-btn mff-btn-small mff-btn-primary" disabled={busy} onClick={() => act(coreApi.api.put(`${url}/validated`, { validated: true }))}>Validate</button>)}
            {!r.legacy && <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={() => act(coreApi.api.post(`${url}/read`, {}, { timeout: 180000 }))}>Read again</button>}
            <span style={{ flex: 1 }} />
            <button type="button" className="mff-btn mff-btn-small" style={{ color: 'var(--danger)' }} disabled={busy}
              onClick={() => {
                if (!window.confirm('Delete this record for good? It cannot be brought back.')) return;
                act(r.legacy ? coreApi.api.delete(`${base}/datasets/${r.dataset_id}/final`) : coreApi.api.delete(url));
              }}>
              Delete
            </button>
          </div>
        )}
      </div>
    );
  }

  function panel(s, onClose) {
    const url = `${base}/samples/${s.line_id}`;
    const latest = latestOf(s);
    const picked = picks[s.line_id] || { ...EMPTY_PICK, project: (latest && latest.project) || (s.exported && s.exported[0]) || '' };
    const pick = patch => setPicks(all => ({ ...all, [s.line_id]: { ...picked, ...patch } }));
    const save = () => act(coreApi.api.post(`${url}/results`, { project: picked.project, job: picked.job, local_job: picked.local || null }, { timeout: 180000 }), () => {
      setPicks(all => { const rest = { ...all }; delete rest[s.line_id]; return rest; });
      setUpdating(false);
    });
    return (
      <coreApi.ui.Dialog title={`Results: ${s.sample}`} width={960} onClose={onClose}
        actions={[<button key="close" type="button" className="mff-btn" onClick={onClose}>Close</button>]}>
        {canManage && (
          <div className="mff-toolbar">
            <button type="button" className="mff-btn mff-btn-primary" aria-expanded={updating || !s.records.length} onClick={() => setUpdating(!updating)}>
              {s.records.length ? 'Update' : 'Link to cryoSPARC'}
            </button>
            <coreApi.ui.HelpTip module="cryoem" tab="experiments" tipKey="results_update">What does Update do?</coreApi.ui.HelpTip>
          </div>
        )}
        {canManage && (updating || !s.records.length) && (
          <Chooser coreApi={coreApi} base={url} picked={picked} busy={busy} onError={setError} onPick={pick} onSave={save} />
        )}
        {!s.records.length && !canManage && <div className="mff-hint">No results are recorded for this sample yet.</div>}
        {s.records.length > 1 && <div className="mff-hint">The newest record is first; the earlier ones are the history.</div>}
        {s.records.map(record)}
        {error && <div className="mff-error" role="alert">{error}</div>}
      </coreApi.ui.Dialog>
    );
  }

  const loose = shown.loose || [];
  return (
    <div>
      <div className="mff-toolbar"><coreApi.ui.SearchBox search={search} placeholder="Search sample, job…" /></div>
      {error && openId === null && <div className="mff-error" role="alert">{error}</div>}
      {!shown.samples.length ? <div className="mff-hint">Add the samples first, on the Samples part.</div> : !table.rows.length ? <div className="mff-hint">No sample matches the search.</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table" aria-label="Results">
            <thead>
              <tr>
                {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
                <th></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(s => {
                const r = latestOf(s);
                return (
                  <tr key={s.line_id}>
                    <td>{s.sample}</td>
                    <td>{s.can_see ? placeOf(r) : ''}</td>
                    <td className="mff-num">{s.can_see ? figureOf(r, 'resolution_a') : ''}</td>
                    <td>{s.can_see ? figureOf(r, 'symmetry') : ''}</td>
                    <td className="mff-num">{s.can_see ? figureOf(r, 'particles') : ''}</td>
                    <td className="mff-num">{s.can_see ? s.records.length : ''}</td>
                    <td>{s.can_see ? stateOf(r) : ''}</td>
                    <td>
                      {s.can_see && (
                        <button type="button" className="mff-btn mff-btn-small" onClick={() => { setOpenId(s.line_id); setUpdating(false); setError(''); }}>
                          {canManage ? 'Edit' : 'Details'}
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {loose.length > 0 && (
        <div>
          <div className="mff-label">Earlier choices of datasets that belong to no sample</div>
          {loose.map(r => <div key={r.id} style={cardStyle}>
            <strong>{placeOf(r)}</strong> {r.title} <span className="mff-hint">{r.label}</span>
            {canManage && <button type="button" className="mff-btn mff-btn-small" style={{ color: 'var(--danger)', marginLeft: '8px' }} disabled={busy}
              onClick={() => { if (window.confirm('Delete this choice for good?')) act(coreApi.api.delete(`${base}/datasets/${r.dataset_id}/final`)); }}>Delete</button>}
          </div>)}
        </div>
      )}
      {sample && sample.can_see && panel(sample, () => { setOpenId(null); setUpdating(false); })}
    </div>
  );
}

export default ExperimentResults;
