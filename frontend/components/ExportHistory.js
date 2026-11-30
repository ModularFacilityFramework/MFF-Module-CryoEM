// The exports of one dataset: what each made in cryoSPARC, what its jobs are
// doing, and for one that stopped, "Continue" or "Mark as checked". Which one is
// open (kept by the pop-up, which opens one it starts) and the sorting are page
// state.
import React, { useState } from 'react';
import { useTableSort } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatNumber } from '../cryosparcFormat';
import { Head, Badge, row, button, styles, formatWhen, datesInText } from './ExportParts';

const COLUMNS = {
  asked: { value: e => e.createdAt, type: 'date' },
  by: { value: e => e.createdByName, type: 'text' },
  state: { value: e => e.state.label, type: 'text' },
  project: { value: e => e.projectUid, type: 'text' },
  workspace: { value: e => e.workspaceUid, type: 'text' }
};
const JOB_COLUMNS = {
  job: { value: j => j.order, type: 'number' },
  number: { value: j => j.uid || '', type: 'text' },
  status: { value: j => j.status || '', type: 'text' },
  says: { value: j => j.says, type: 'text' }
};
const ITEMS = {
  imported_movies: 'movies imported', micrographs: 'micrographs', micrographs_incomplete: 'incomplete',
  exposures: 'exposures', exposures_incomplete: 'incomplete', exposures_accepted: 'accepted',
  exposures_rejected: 'rejected'
};

function Jobs({ coreApi, jobs }) {
  const rows = jobs.map((j, order) => ({
    ...j,
    order,
    says: [j.error, j.queueMessage,
      Object.entries(j.items || {}).filter(([key]) => ITEMS[key]).map(([key, n]) => `${formatNumber(n)} ${ITEMS[key]}`).join(', ')
    ].filter(Boolean).join('. ')
  }));
  const table = useTableSort(coreApi, rows, JOB_COLUMNS, 'cryoem.rawdata.export.jobs');
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '460px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table}
              heads={[['job', 'Job'], ['number', 'Number'], ['status', 'In cryoSPARC'], ['says', 'Details']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(j => (
            <tr key={j.key} data-job-row={j.key}>
              <td style={styles.td}>{j.label}</td>
              <td style={styles.td}>{j.uid || 'not made'}</td>
              <td style={styles.td}>{j.status || ''}</td>
              <td style={{ ...styles.td, minWidth: '180px', overflowWrap: 'anywhere' }}>{datesInText(j.says)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function One({ coreApi, item, writesOn, onChanged }) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const [asking, setAsking] = useState(false);
  const stopped = item.status === 'stopped' || item.status === 'unknown';
  const post = what => {
    setWorking(true);
    setProblem('');
    coreApi.api.post(`/cryoem/rawdata/exports/${item.id}/${what}`, {}, { timeout: 60000 })
      .then(() => { setAsking(false); onChanged(); })
      .catch(err => setProblem(errorText(err)))
      .finally(() => setWorking(false));
  };
  const settings = item.settings || {};
  const imported = settings.import || {};
  return (
    <div style={{ padding: '4px 0' }}>
      {item.detail && <div style={stopped ? styles.error : styles.warn}>{datesInText(item.detail)}</div>}
      <p style={{ ...styles.hint, marginTop: 0 }}>
        {item.projectTitle && <>Project &quot;{item.projectTitle}&quot;. </>}
        {item.projectDir && <>Folder <span style={styles.path}>{item.projectDir}</span>. </>}
        {item.account && <>Made as {item.account}. </>}
        {item.stateAt ? `Jobs last asked about ${formatWhen(item.stateAt)}.` : ''}
      </p>
      {item.jobs.length > 0 && <Jobs coreApi={coreApi} jobs={item.jobs} />}
      <p style={{ ...styles.hint, overflowWrap: 'anywhere' }}>
        Asked for: movies {item.files.pattern}; gain {item.files.gain || 'none'}; pixel size {imported.psize_A} Å,{' '}
        {imported.accel_kv} kV, Cs {imported.cs_mm} mm, total dose {imported.total_dose_e_per_A2} e⁻/Å².{' '}
        {settings.queue ? `Queue on ${settings.lane}.` : 'Not to be queued.'}
        {item.shared.length > 0 && ` Sharing: ${item.shared.map(s =>
          `${s.login} ${s.level === 'full' ? 'full access' : 'read-only'} (${s.result})`).join(', ')}.`}
      </p>
      {stopped && (
        <>
          <div style={row}>
            <button type="button" style={button(working || !writesOn || item.waitSeconds > 0)}
              disabled={working || !writesOn || item.waitSeconds > 0} onClick={() => post('continue')}>Continue</button>
            <button type="button" style={styles.smallButton} disabled={working} onClick={() => setAsking(!asking)}>
              Mark as checked
            </button>
          </div>
          <p style={styles.hint}>
            Continue first looks for what is there already, and makes only what is missing. Nothing is queued a second
            time and nothing is deleted.
            {!writesOn ? ' Creating in cryoSPARC is switched off.' : ''}
            {item.waitSeconds > 0
              ? ` cryoSPARC may still be doing what was last asked: wait about ${Math.ceil(item.waitSeconds / 60)} min.` : ''}
          </p>
          {asking && (
            <div style={styles.warn}>
              Have you looked in cryoSPARC? What was made there stays as it is, MFF stops working on this export, and the
              dataset can be exported again.
              <div style={{ ...row, marginTop: '6px' }}>
                <button type="button" style={styles.button} disabled={working} onClick={() => post('close')}>
                  Yes, I have looked
                </button>
                <button type="button" style={styles.smallButton} onClick={() => setAsking(false)}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
    </div>
  );
}

//   open, setOpen   the export chosen to be open; 0 for none, null for no choice
function ExportHistory({ coreApi, exports: list, writesOn, onChanged, open, setOpen }) {
  const table = useTableSort(coreApi, list, COLUMNS, 'cryoem.rawdata.export.history');
  // the one chosen; with no choice, or one that is gone, an unfinished one
  const shown = open === 0 || list.some(e => e.id === open) ? open
    : (list.find(e => ['creating', 'stopped', 'unknown'].includes(e.status)) || {}).id;
  return (
    <div style={styles.scroll}>
      <table style={{ ...styles.table, minWidth: '520px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table} heads={[['asked', 'Asked for'], ['by', 'By'], ['state', 'State'],
              ['project', 'Project'], ['workspace', 'Workspace']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(item => (
            <React.Fragment key={item.id}>
              <tr data-export={item.id}>
                <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>
                  <button type="button" aria-expanded={shown === item.id} style={{
                    border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '12px'
                  }} onClick={() => setOpen(shown === item.id ? 0 : item.id)}>
                    {shown === item.id ? '▾' : '▸'} {formatWhen(item.createdAt)}
                  </button>
                </td>
                <td style={styles.td}>{item.createdByName}</td>
                <td style={styles.td}><Badge state={item.state} /></td>
                <td style={styles.td}>{item.projectUid}</td>
                <td style={styles.td}>{item.workspaceUid}</td>
              </tr>
              {shown === item.id && (
                <tr>
                  <td colSpan={5} style={{ ...styles.td, backgroundColor: '#fcfcfd' }}>
                    <One coreApi={coreApi} item={item} writesOn={writesOn} onChanged={onChanged} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default ExportHistory;
