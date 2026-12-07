// The Results sub-tab of an experiment: for each dataset the final cryoSPARC job
// a person chose, with the figures read from cryoSPARC.
import React, { useCallback, useEffect, useState } from 'react';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Help, headTip } from '../help';
import { formatDateTime } from '../dates';
import { messageOf } from '../experimentFormat';
import { styles } from '../cryosparcFormat';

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
const labelStyle = { display: 'block', fontSize: '11px', fontWeight: 'bold', marginBottom: '2px' };
const inputStyle = { ...styles.input, width: '100%', fontSize: '12px', padding: '4px 6px' };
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

  if (!projects) return <div style={styles.hint}>Asking cryoSPARC…</div>;
  if (!projects.length) return <div style={styles.hint}>This dataset has not been sent to cryoSPARC through MFF. Choosing another project needs the cryoSPARC right.</div>;
  const list = jobs.project === project && jobs.list ? [...jobs.list].reverse() : [];
  return (
    <div style={gridStyle}>
      <div>
        <label style={labelStyle} htmlFor="result-project">cryoSPARC project</label>
        <select id="result-project" style={inputStyle} value={offered ? project : ''} onChange={e => onPick({ project: e.target.value, job: '' })}>
          <option value="">Choose…</option>
          {projects.map(p => <option key={p.uid} value={p.uid}>{p.uid} {p.title}{p.exported ? ' (this data)' : ''}</option>)}
        </select>
      </div>
      <div style={{ gridColumn: 'span 2', minWidth: 0 }}>
        <label style={labelStyle} htmlFor="result-job">Final job</label>
        <select id="result-job" style={inputStyle} value={list.some(j => j.uid === job) ? job : ''} disabled={!offered}
          onChange={e => onPick({ project, job: e.target.value })}>
          <option value="">{offered && !jobs.list ? 'Asking cryoSPARC…' : 'Choose…'}</option>
          {list.map(j => <option key={j.uid} value={j.uid}>{j.uid} {j.title || j.type}{j.workspace ? ` (${j.workspace})` : ''}</option>)}
        </select>
      </div>
      <div style={{ alignSelf: 'end' }}>
        <button type="button" style={styles.button} disabled={busy || !list.some(j => j.uid === job)} onClick={onChoose}>
          {busy ? 'Reading…' : 'Use this job'}
        </button>
      </div>
    </div>
  );
}

function ExperimentResults({ coreApi, data, canManage }) {
  const base = `/cryoem/experiments/${data.experiment.id}`;
  const [shown, setShown] = useState(null);
  const [openId, setOpenId] = usePageState(coreApi, `experiments.openResult.${data.experiment.id}`, null, v => v === null || Number.isInteger(v));
  const [picks, setPicks] = usePageState(coreApi, `experiments.resultPicks.${data.experiment.id}`, {}, isMap);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const table = useTableSort(coreApi, (shown && shown.datasets) || [], COLUMNS, 'cryoem.experiments.results');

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

  if (!shown) return error ? <div style={styles.error} role="alert">{error}</div> : <div style={styles.hint}>Loading…</div>;

  function panel(d) {
    const url = `${base}/datasets/${d.id}`;
    const picked = picks[d.id] || { project: (d.chosen && d.chosen.project) || (d.exports[0] && d.exports[0].project) || '', job: '' };
    const choose = () => act(coreApi.api.put(`${url}/final`, picked, { timeout: 180000 }), () => {
      setPicks(all => { const rest = { ...all }; delete rest[d.id]; return rest; });
      setChanging(false);
    });
    const c = d.chosen;
    return (
      <div>
        {c && (
          <div>
            <div style={styles.toolbar}>
              <span><strong>{where(d)}</strong> {c.title}</span>
              {c.link && <a href={c.link} target="_blank" rel="noreferrer">Open in cryoSPARC</a>}
            </div>
            <div style={gridStyle}>
              {FIGURES.map(([key, label]) => (
                <div key={key}>
                  <div style={labelStyle}>{label}</div>
                  <div style={{ fontSize: '13px' }}>{figure(d, key) === '' ? <span style={styles.hint}>not recorded</span> : String(figure(d, key))}</div>
                </div>
              ))}
            </div>
            <div style={styles.hint}>
              Read from cryoSPARC on {formatDateTime(c.read_at)}{c.chosen_by ? `; job chosen by ${c.chosen_by}` : ''}.
              {c.figures.resolution_job ? ` The resolution and B-factor are those of ${c.figures.resolution_job}, the refinement before it.` : ''}
            </div>
          </div>
        )}
        {canManage && c && (
          <div style={styles.toolbar}>
            <button type="button" style={styles.smallButton} disabled={busy} onClick={() => act(coreApi.api.post(`${url}/final/read`, {}, { timeout: 180000 }))}>Read again</button>
            <button type="button" style={styles.smallButton} aria-expanded={changing} onClick={() => setChanging(!changing)}>Choose another job</button>
            <span style={{ flex: 1 }} />
            <button type="button" style={{ ...styles.smallButton, color: 'var(--danger)' }} disabled={busy}
              onClick={() => { if (window.confirm('Remove the choice of the final job? Nothing in cryoSPARC is touched.')) act(coreApi.api.delete(`${url}/final`)); }}>
              Remove choice
            </button>
          </div>
        )}
        {canManage && (!c || changing) && (
          <Chooser coreApi={coreApi} base={url} picked={picked} busy={busy} onError={setError} onChoose={choose}
            onPick={next => setPicks(all => ({ ...all, [d.id]: next }))} />
        )}
        {!canManage && !c && <div style={styles.hint}>No final job is chosen yet.</div>}
      </div>
    );
  }

  return (
    <div>
      <div style={styles.toolbar}><Help coreApi={coreApi} page="experiments" anchor="results" label="Results" /></div>
      {error && <div style={styles.error} role="alert">{error}</div>}
      {!shown.datasets.length ? <div style={styles.hint}>Add the datasets first, on the Data sub-tab.</div> : (
        <div style={styles.scroll}>
          <table style={styles.table} aria-label="Results">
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
              {table.rows.map(d => (
                <React.Fragment key={d.id}>
                  <tr>
                    <td style={styles.td}>{d.can_see ? d.label : 'A dataset'}</td>
                    <td style={styles.td}>{d.sample}</td>
                    <td style={styles.td}>{d.can_see ? where(d) : (d.chosen_there ? 'Chosen' : '')}</td>
                    <td style={styles.number}>{figure(d, 'resolution_a')}</td>
                    <td style={styles.number}>{figure(d, 'particles')}</td>
                    <td style={styles.number}>{figure(d, 'micrographs')}</td>
                    <td style={styles.td}>
                      {d.can_see && (
                        <button type="button" style={styles.smallButton} aria-expanded={openId === d.id}
                          onClick={() => { setOpenId(openId === d.id ? null : d.id); setChanging(false); setError(''); }}>
                          {openId === d.id ? 'Close' : 'Details'}
                        </button>
                      )}
                    </td>
                  </tr>
                  {openId === d.id && d.can_see && <tr><td style={{ ...styles.td, backgroundColor: 'var(--surface-alt)' }} colSpan={HEADS.length + 1}>{panel(d)}</td></tr>}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default ExperimentResults;
