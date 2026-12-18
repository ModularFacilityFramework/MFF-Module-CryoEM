// The Results sub-tab of an experiment: for each dataset the final cryoSPARC job
// a person chose, with the figures read from cryoSPARC.
import React, { useCallback, useEffect, useState } from 'react';
import { messageOf } from '../experimentFormat';
import { useListSearch, hasWords } from '../listSearch';

const figure = (d, key) => (d.chosen && d.chosen.figures[key] !== undefined && d.chosen.figures[key] !== null ? d.chosen.figures[key] : '');
const where = d => (d.chosen ? [d.chosen.project, d.chosen.workspace, d.chosen.job].filter(Boolean).join(' ') : '');
const COLUMNS = {
  label: { value: d => d.label || '', type: 'text' },
  sample: { value: d => d.sample, type: 'text' },
  job: { value: where, type: 'text' },
  resolution: { value: d => figure(d, 'resolution_a'), type: 'number' },
  particles: { value: d => figure(d, 'particles'), type: 'number' },
  micrographs: { value: d => figure(d, 'micrographs'), type: 'number' }
};
const HEADS = [['label', 'Dataset'], ['sample', 'Sample'], ['job', 'Final job'], ['resolution', 'Resolution (Å)'], ['particles', 'Particles'], ['micrographs', 'Micrographs']];
const TIPS = { job: 'final_job' };
const FIGURES = [
  ['resolution_a', 'Resolution (Å)'], ['bfactor', 'B-factor (Å²)'], ['particles', 'Particles'], ['micrographs', 'Micrographs'],
  ['box_px', 'Box size (pixels)'], ['pixel_a', 'Pixel size (Å)'], ['symmetry', 'Symmetry'], ['defocus_min_um', 'Defocus, lowest (µm)'],
  ['defocus_max_um', 'Defocus, highest (µm)'], ['version', 'cryoSPARC version']
];
const isMap = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px 12px', margin: '8px 0' };

// project, then job: the finished jobs of the project, newest first
function Chooser({ coreApi, base, picked, onPick, onChoose, busy, onError }) {
  const [projects, setProjects] = useState(null);
  const [jobs, setJobs] = useState({ project: '', list: null });
  const { project, job } = picked;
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
  if (!projects.length) return <div className="mff-hint">This dataset has not been sent to cryoSPARC through MFF. Choosing another project needs the cryoSPARC right.</div>;
  const list = jobs.project === project && jobs.list ? [...jobs.list].reverse() : [];
  return (
    <div style={gridStyle}>
      <div>
        <label className="mff-label" htmlFor="result-project">cryoSPARC project</label>
        <select id="result-project" className="mff-input mff-input-block" value={offered ? project : ''} onChange={e => onPick({ project: e.target.value, job: '' })}>
          <option value="">Choose…</option>
          {projects.map(p => <option key={p.uid} value={p.uid}>{p.uid} {p.title}{p.exported ? ' (this data)' : ''}</option>)}
        </select>
      </div>
      <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
        <label className="mff-label" htmlFor="result-job">Final job</label>
        <select id="result-job" className="mff-input mff-input-block" value={list.some(j => j.uid === job) ? job : ''} disabled={!offered}
          onChange={e => onPick({ project, job: e.target.value })}>
          <option value="">{offered && !jobs.list ? 'Asking cryoSPARC…' : 'Choose…'}</option>
          {list.map(j => <option key={j.uid} value={j.uid}>{j.uid} {j.title || j.type}{j.workspace ? ` (${j.workspace})` : ''}</option>)}
        </select>
      </div>
      <div style={{ alignSelf: 'end' }}>
        <button type="button" className="mff-btn mff-btn-primary" disabled={busy || !list.some(j => j.uid === job)} onClick={onChoose}>
          {busy ? 'Reading…' : 'Use this job'}
        </button>
      </div>
    </div>
  );
}

function ExperimentResults({ coreApi, data, canManage }) {
  const base = `/cryoem/experiments/${data.experiment.id}`;
  const [shown, setShown] = useState(null);
  const [openId, setOpenId] = coreApi.usePageState(`cryoem.experiments.openResult.${data.experiment.id}`, null, v => v === null || Number.isInteger(v));
  const [picks, setPicks] = coreApi.usePageState(`cryoem.experiments.resultPicks.${data.experiment.id}`, {}, isMap);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { words, box } = useListSearch(coreApi, `cryoem.experiments.resultSearch.${data.experiment.id}`, 'Search dataset, sample…', 'Search the datasets');
  const table = coreApi.useSortedRows(((shown && shown.datasets) || []).filter(d => hasWords(words, d.label, d.sample)), COLUMNS, { rememberAs: 'cryoem.experiments.results', defaultSort: null });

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

  const openData = shown && shown.datasets.find(d => d.id === openId);
  if (!shown) return error ? <div className="mff-error" role="alert">{error}</div> : <div className="mff-hint">Loading…</div>;

  function panel(d, onClose) {
    const url = `${base}/datasets/${d.id}`;
    const picked = picks[d.id] || { project: (d.chosen && d.chosen.project) || (d.exports[0] && d.exports[0].project) || '', job: '' };
    const choose = () => act(coreApi.api.put(`${url}/final`, picked, { timeout: 180000 }), () => {
      setPicks(all => { const rest = { ...all }; delete rest[d.id]; return rest; });
      setChanging(false);
    });
    const c = d.chosen;
    return (
      <coreApi.ui.Dialog title={`Final job: ${d.label}`} width={900} onClose={onClose}
        actions={[<button key="close" type="button" className="mff-btn" onClick={onClose}>Close</button>]}>
        {c && (
          <div>
            <div className="mff-toolbar">
              <span><strong>{where(d)}</strong> {c.title}</span>
              {c.link && <a href={c.link}>Open in cryoSPARC</a>}
            </div>
            <div style={gridStyle}>
              {FIGURES.map(([key, label]) => (
                <div key={key}>
                  <div className="mff-label">{label}</div>
                  <div style={{ fontSize: '13px' }}>{figure(d, key) === '' ? <span className="mff-hint">not recorded</span> : String(figure(d, key))}</div>
                </div>
              ))}
            </div>
            <div className="mff-hint">
              Read from cryoSPARC on {coreApi.dates.formatDateTime(c.read_at)}{c.chosen_by ? `; job chosen by ${c.chosen_by}` : ''}.
              {c.figures.resolution_job ? ` The resolution and B-factor are those of ${c.figures.resolution_job}, the refinement before it.` : ''}
            </div>
          </div>
        )}
        {canManage && c && (
          <div className="mff-toolbar">
            <button type="button" className="mff-btn mff-btn-small" disabled={busy} onClick={() => act(coreApi.api.post(`${url}/final/read`, {}, { timeout: 180000 }))}>Read again</button>
            <button type="button" className="mff-btn mff-btn-small" aria-expanded={changing} onClick={() => setChanging(!changing)}>Choose another job</button>
            <span style={{ flex: 1 }} />
            <button type="button" className="mff-btn mff-btn-small" style={{ color: 'var(--danger)' }} disabled={busy}
              onClick={() => act(coreApi.api.delete(`${url}/final`))}>
              Remove choice
            </button>
          </div>
        )}
        {canManage && (!c || changing) && (
          <Chooser coreApi={coreApi} base={url} picked={picked} busy={busy} onError={setError} onChoose={choose}
            onPick={next => setPicks(all => ({ ...all, [d.id]: next }))} />
        )}
        {!canManage && !c && <div className="mff-hint">No final job is chosen yet.</div>}
        {error && <div className="mff-error" role="alert">{error}</div>}
      </coreApi.ui.Dialog>
    );
  }

  return (
    <div>
      <div className="mff-toolbar">{box}</div>
      {error && openId === null && <div className="mff-error" role="alert">{error}</div>}
      {!shown.datasets.length ? <div className="mff-hint">Add the datasets first, on the Data sub-tab.</div> : !table.rows.length ? <div className="mff-hint">No dataset matches the search.</div> : (
        <div className="mff-table-wrap">
          <table className="mff-table" aria-label="Results">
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
              {table.rows.map(d => (
                  <tr key={d.id}>
                    <td>{d.can_see ? d.label : 'A dataset'}</td>
                    <td>{d.sample}</td>
                    <td>{d.can_see ? where(d) : (d.chosen_there ? 'Chosen' : '')}</td>
                    <td className="mff-num">{figure(d, 'resolution_a')}</td>
                    <td className="mff-num">{figure(d, 'particles')}</td>
                    <td className="mff-num">{figure(d, 'micrographs')}</td>
                    <td>
                      {d.can_see && (
                        <button type="button" className="mff-btn mff-btn-small" onClick={() => { setOpenId(d.id); setChanging(false); setError(''); }}>
                          {canManage ? 'Edit' : 'Details'}
                        </button>
                      )}
                    </td>
                  </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {openData && openData.can_see && panel(openData, () => { setOpenId(null); setChanging(false); })}
    </div>
  );
}

export default ExperimentResults;
