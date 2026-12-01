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
const SHARE_COLUMNS = {
  person: { value: p => p.login, type: 'text' },
  access: { value: p => p.access, type: 'text' },
  result: { value: p => p.result, type: 'text' }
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

// the sharing of an export's new project: what waits, what was done, and where a
// person has to decide, "Share now"
function Sharing({ coreApi, item, writesOn, working, shareNow }) {
  const { sharing } = item;
  const rows = sharing.people.map(p => {
    const done = sharing.results.find(r => r.login === p.login);
    return { login: p.login, access: p.level === 'full' ? 'Full access' : 'Read-only', result: done ? done.result : 'not yet' };
  });
  const table = useTableSort(coreApi, rows, SHARE_COLUMNS, 'cryoem.rawdata.export.shares');
  const made = !!item.projectUid;
  const off = working || !writesOn || sharing.waitSeconds > 0;
  return (
    <div data-sharing={sharing.state} style={{ margin: '8px 0' }}>
      {sharing.state === 'pending' && (
        <div style={styles.info} role="status">
          The project is not shared yet. MFF shares it {sharing.moment}, and asks cryoSPARC every minute.
          {item.status !== 'created' ? ' The export has to be finished first.' : ''}
          {sharing.detail ? ` ${datesInText(sharing.detail)}` : ''}
        </div>
      )}
      {sharing.state === 'sharing' && <div style={styles.info} role="status">The project is being shared.</div>}
      {sharing.state === 'shared' && (
        <p style={styles.hint}>
          Shared {formatWhen(sharing.sharedAt)}{' '}
          {sharing.sharedByName ? `by ${sharing.sharedByName}, with "Share now".` : 'by MFF, when the jobs had finished.'}
        </p>
      )}
      {sharing.state === 'held' && <div style={styles.error} role="alert">Not shared. {datesInText(sharing.detail)}</div>}
      <div style={styles.scroll}>
        <table style={{ ...styles.table, minWidth: '320px' }}>
          <thead>
            <tr>
              <Head coreApi={coreApi} table={table}
                heads={[['person', 'Share with'], ['access', 'Access'], ['result', 'Done']]} />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.login} data-share-row={p.login}>
                <td style={styles.td}>{p.login}</td>
                <td style={styles.td}>{p.access}</td>
                <td style={styles.td}>{p.result}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sharing.canShareNow && made && (
        <>
          <button type="button" style={{ ...button(off), marginTop: '6px' }} disabled={off} onClick={shareNow}>
            Share now
          </button>
          <p style={styles.hint}>
            Share now gives the access above, whatever the jobs are doing. It only adds access.
            {!writesOn ? ' Creating in cryoSPARC is switched off.' : ''}
            {sharing.waitSeconds > 0
              ? ` cryoSPARC may still be doing what was last asked: wait about ${Math.ceil(sharing.waitSeconds / 60)} min.` : ''}
          </p>
        </>
      )}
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
    coreApi.api.post(`/cryoem/rawdata/exports/${item.id}/${what}`, {}, { timeout: 3 * 60 * 1000 })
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
      {item.sharing && (
        <Sharing coreApi={coreApi} item={item} writesOn={writesOn} working={working} shareNow={() => post('share')} />
      )}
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
  // the one chosen; with no choice, or one that is gone, an unfinished one, else
  // one whose project MFF did not share
  const shown = open === 0 || list.some(e => e.id === open) ? open
    : (list.find(e => ['creating', 'stopped', 'unknown'].includes(e.status)) ||
      list.find(e => e.sharing && e.sharing.state === 'held') || {}).id;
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
                <td style={styles.td}>
                  <Badge state={item.state} />
                  {item.sharing && item.sharing.state === 'held' && (
                    <div style={{ color: '#721c24', marginTop: '2px' }} data-not-shared>Not shared</div>
                  )}
                </td>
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
