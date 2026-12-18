// The person's AI runs, on the Raw data tab: each chain of cryoSPARC jobs the AI
// chat carries on by itself after their one click, what it queued, which 2D
// classes it kept and why, every round of 2D it tuned, and "Stop". Shown only
// once there is a run. Which run
// is open, whether the section is folded and the sorting are page state.
import React, { useEffect, useState } from 'react';
import { errorText } from '../cryosparcFeed';
import { useListSearch, hasWords } from '../listSearch';

const EVERY_MS = 30 * 1000;
const RUN_STATES = { running: 'AI is carrying on', stopped: 'Stopped', done: 'Finished' };
const STEP_STATES = {
  running: 'Not finished', completed: 'Done', failed: 'Failed', killed: 'Killed or deleted', waiting: 'Waiting for a person'
};
const KINDS = {
  export: 'Export', class2d: '2D Classification', select2d: 'Select 2D Classes', pick_blob: 'Blob Picker',
  extract: 'Extract From Micrographs', abinit: 'Ab-Initio Reconstruction', nu_refine: 'Non-Uniform Refinement',
  ctf_global: 'Global CTF Refinement', ctf_local: 'Local CTF Refinement', local_resolution: 'Local Resolution'
};

const placeOf = run => [run.project, run.workspace].filter(Boolean).join(' ');
const COLUMNS = {
  started: { value: r => r.startedAt, type: 'date' },
  dataset: { value: r => r.dataset, type: 'text' },
  place: { value: r => placeOf(r), type: 'text' },
  state: { value: r => RUN_STATES[r.status] || r.status, type: 'text' },
  jobs: { value: r => r.steps.length, type: 'number' }
};
const STEP_COLUMNS = {
  n: { value: s => s.n, type: 'number' },
  what: { value: s => KINDS[s.kind] || s.kind, type: 'text' },
  number: { value: s => s.job || '', type: 'text' },
  state: { value: s => STEP_STATES[s.status] || s.status, type: 'text' },
  kept: { value: s => s.keep.length || null, type: 'number' },
  why: { value: s => s.why, type: 'text' },
  at: { value: s => s.at, type: 'date' }
};

const STAGES = { A: 'A: removing junk', B: 'B: improving particles' };
const SETTINGS = {
  classes: 'Classes', maxResolutionA: 'Maximum resolution (Å)', maxAlignResolutionA: 'Maximum alignment resolution (Å)',
  minAlignResolutionA: 'Minimum alignment resolution (Å)', uncertaintyFactor: 'Initial uncertainty factor',
  circularMask: 'Circular mask', maskDiameterA: 'Mask diameter (Å)', maskDiameterOuterA: 'Outer mask diameter (Å)',
  recentre: 'Re-centre', recentreThreshold: 'Re-centring threshold', recentreBinaryMask: 'Binary re-centring mask',
  onlineEmIterations: 'Online-EM iterations', batchPerClass: 'Batch per class', fullIterations: 'Final full iterations',
  forceMax: 'Force max over poses', clampSolvent: 'Clamp solvent', removeDuplicates: 'Remove duplicates',
  minSeparationA: 'Minimum separation (Å)'
};
const settingsText = params => Object.entries(params || {})
  .filter(([, value]) => value !== null)
  .map(([name, value]) => `${SETTINGS[name] || name}: ${typeof value === 'boolean' ? (value ? 'yes' : 'no') : value}`)
  .join('\n');
const numberOf = (round, name) => (round.numbers && typeof round.numbers[name] === 'number' ? round.numbers[name] : null);
const minutes = seconds => Math.round(seconds / 60);
const ROUND_COLUMNS = {
  stage: { value: i => `${i.stage}${String(i.n).padStart(3, '0')}`, type: 'text' },
  number: { value: i => i.job, type: 'text' },
  settings: { value: i => settingsText(i.params), type: 'text' },
  classes: { value: i => numberOf(i, 'classes'), type: 'number' },
  particles: { value: i => numberOf(i, 'particles'), type: 'number' },
  best: { value: i => numberOf(i, 'bestResolutionA'), type: 'number' },
  median: { value: i => numberOf(i, 'medianResolutionA'), type: 'number' },
  gpu: { value: i => i.gpuSeconds || null, type: 'number' },
  state: { value: i => STEP_STATES[i.status] || i.status, type: 'text' },
  why: { value: i => i.reason, type: 'text' },
  at: { value: i => i.at, type: 'date' }
};

const heads = (coreApi, table, list) => list.map(([column, label]) => (
  <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>
));

function Steps({ coreApi, steps }) {
  const table = coreApi.useSortedRows(steps, STEP_COLUMNS, { rememberAs: 'cryoem.rawdata.airuns.steps', defaultSort: null });
  return (
    <table className="mff-table" style={{ minWidth: '620px' }}>
      <thead>
        <tr>
          {heads(coreApi, table, [['n', 'Step'], ['what', 'Job'], ['number', 'Number'], ['state', 'State'],
            ['kept', 'Classes kept'], ['why', 'Why'], ['at', 'Started']])}
        </tr>
      </thead>
      <tbody>
        {table.rows.map(s => (
          <tr key={s.n} data-step={s.n}>
            <td>{s.n}</td>
            <td>{KINDS[s.kind] || s.kind}</td>
            <td>{s.job || ''}</td>
            <td style={{ overflowWrap: 'anywhere' }}>
              {STEP_STATES[s.status] || s.status}{s.error ? `: ${s.error}` : ''}
            </td>
            <td style={{ overflowWrap: 'anywhere' }}>{s.keep.join(', ')}</td>
            <td style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', minWidth: '220px' }}>{s.why}</td>
            <td style={{ whiteSpace: 'nowrap' }}>{coreApi.dates.formatDateTime(s.at)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

// every round of 2D Classification: what was tried, what came out, and why
function Rounds({ coreApi, rounds, limits }) {
  const table = coreApi.useSortedRows(rounds, ROUND_COLUMNS, { rememberAs: 'cryoem.rawdata.airuns.rounds', defaultSort: null });
  const wrapped = { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' };
  return (
    <div style={{ marginTop: '10px' }} data-part="rounds">
      <div style={{ fontWeight: 'bold', margin: '4px 0' }}>2D iterations</div>
      {limits && (
        <div style={{ margin: '4px 0' }}>
          GPU time used: {limits.gpuHoursUsed} of {limits.maxGpuHours} hours. At most {limits.maxIterationsPerStage} iterations a stage.
        </div>
      )}
      <table className="mff-table" style={{ minWidth: '900px' }}>
        <thead>
          <tr>
            {heads(coreApi, table, [['stage', 'Stage and iteration'], ['number', 'Job'], ['settings', 'Settings'],
              ['classes', 'Classes'], ['particles', 'Particles'], ['best', 'Best Å'], ['median', 'Median Å'], ['gpu', 'GPU min'],
              ['state', 'State'], ['why', 'Why'], ['at', 'Started']])}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(i => (
            <tr key={`${i.stage}${i.n}`} data-round={`${i.stage}${i.n}`}>
              <td>{STAGES[i.stage] || i.stage}, {i.n}</td>
              <td>{i.job}</td>
              <td style={{ ...wrapped, minWidth: '180px' }}>{settingsText(i.params) || 'cryoSPARC\'s own'}</td>
              <td className="mff-num">{numberOf(i, 'classes')}</td>
              <td className="mff-num">{numberOf(i, 'particles')}</td>
              <td className="mff-num">{numberOf(i, 'bestResolutionA')}</td>
              <td className="mff-num">{numberOf(i, 'medianResolutionA')}</td>
              <td className="mff-num">{i.gpuSeconds ? minutes(i.gpuSeconds) : ''}</td>
              <td>{STEP_STATES[i.status] || i.status}</td>
              <td style={{ ...wrapped, minWidth: '200px' }}>{i.reason}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{coreApi.dates.formatDateTime(i.at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function AiRuns({ coreApi }) {
  const { api } = coreApi;
  const [runs, setRuns] = useState(null);
  const [problem, setProblem] = useState('');
  const [again, setAgain] = useState(0);
  const [folded, setFolded] = coreApi.usePageState('cryoem.rawdata.airuns.folded', false, [true, false]);
  const [open, setOpen] = coreApi.usePageState('cryoem.rawdata.airuns.open', null, v => v === null || Number.isInteger(v));

  useEffect(() => {
    let stopped = false;
    let timer = null;
    const ask = () => api.get('/cryoem/rawdata/ai-runs')
      .then(res => {
        if (stopped) return;
        setRuns((res.data && res.data.runs) || []);
        setProblem('');
        if (((res.data && res.data.runs) || []).some(r => r.status === 'running')) timer = setTimeout(ask, EVERY_MS);
      })
      .catch(err => {
        if (stopped) return;
        setProblem(errorText(err));
        timer = setTimeout(ask, EVERY_MS);
      });
    ask();
    return () => { stopped = true; clearTimeout(timer); };
  }, [api, again]);

  const { words, box } = useListSearch(coreApi, 'cryoem.rawdata.airunsSearch', 'Search dataset, project…', 'Search the AI runs');
  const found = (runs || []).filter(r => hasWords(words, r.dataset, placeOf(r), RUN_STATES[r.status] || r.status, coreApi.dates.formatDateTime(r.startedAt)));
  const table = coreApi.useSortedRows(found, COLUMNS, { rememberAs: 'cryoem.rawdata.airuns', defaultSort: null });
  const stop = id => {
    api.post(`/cryoem/rawdata/ai-runs/${id}/stop`)
      .then(() => setAgain(n => n + 1))
      .catch(err => setProblem(errorText(err)));
  };

  if (!problem && !(runs && runs.length)) return null;
  return (
    <div className="mff-box" data-section="ai-runs">
      <button type="button" aria-expanded={!folded} onClick={() => setFolded(!folded)}
        className="mff-btn mff-btn-link" style={{ fontWeight: 'bold' }}>
        {folded ? '▸' : '▾'} AI runs ({runs ? runs.length : 0})
      </button>{' '}
      <coreApi.ui.HelpIcon module="cryoem" page="rawdata" anchor="ai-runs" label="AI runs" />
      {problem && <div className="mff-error" role="alert">{problem}</div>}
      {!folded && !!(runs && runs.length) && (
        <div style={{ overflowX: 'auto', marginTop: '8px' }}>
          <div className="mff-toolbar">{box}</div>
          {!found.length && <div className="mff-hint">No run matches the search.</div>}
          <table className="mff-table" style={{ minWidth: '520px' }}>
            <thead>
              <tr>
                {heads(coreApi, table, [['started', 'Started'], ['dataset', 'Dataset'], ['place', 'cryoSPARC'], ['state', 'State'],
                  ['jobs', 'Jobs']])}
                <th />
              </tr>
            </thead>
            <tbody>
              {table.rows.map(run => (
                <React.Fragment key={run.id}>
                  <tr data-run={run.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button type="button" aria-expanded={open === run.id} onClick={() => setOpen(open === run.id ? null : run.id)}
                        className="mff-btn mff-btn-link">
                        {open === run.id ? '▾' : '▸'} {coreApi.dates.formatDateTime(run.startedAt)}
                      </button>
                    </td>
                    <td style={{ overflowWrap: 'anywhere' }}>{run.dataset}</td>
                    <td>{placeOf(run)}</td>
                    <td>{RUN_STATES[run.status] || run.status}{run.note ? `: ${run.note}` : ''}</td>
                    <td className="mff-num">{run.steps.length}</td>
                    <td>
                      {run.status === 'running' && (
                        <button type="button" className="mff-btn mff-btn-small" onClick={() => stop(run.id)}>Stop</button>
                      )}
                    </td>
                  </tr>
                  {open === run.id && (
                    <tr>
                      <td colSpan={6}>
                        <Steps coreApi={coreApi} steps={run.steps} />
                        {!!(run.iterations && run.iterations.length) && (
                          <Rounds coreApi={coreApi} rounds={run.iterations} limits={run.limits} />
                        )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default AiRuns;
