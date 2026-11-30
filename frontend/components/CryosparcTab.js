// The cryoSPARC page: cryoSPARC's project folders, by research group, with a
// dashboard of their sizes. These are cryoSPARC's own projects, so the MFF
// project tabs do not filter it. Everything goes through this module's backend.
//
// Who may use it is core's page access ("cryosparc" to see, "cryosparc_manage"
// to change things): Dashboard.js shows the tab and the backend checks it on
// every call.
import React, { useState } from 'react';
import CryosparcDashboard from './CryosparcDashboard';
import CryosparcProjects from './CryosparcProjects';
import FoldersPanel from './FoldersPanel';
import { ActionButtons, ConfirmAction, GreyReasons, UnresolvedActions } from './CryosparcActions';
import { usePageState } from '../usePageState';
import { useCryosparc, errorText } from '../cryosparcFeed';
import { age, formatWhen, styles } from '../cryosparcFormat';
import { datesInText } from '../dates';

const VIEWS = [{ key: 'dashboard', label: 'Dashboard' }, { key: 'projects', label: 'Projects' }];

const viewStyle = active => ({
  ...styles.smallButton, fontSize: '13px', padding: '5px 16px',
  ...(active ? { backgroundColor: '#007bff', border: '1px solid #007bff', color: 'white' } : {})
});

function Notices({ data }) {
  const added = data.addedFolders || [];
  const addedPaths = new Set(added.map(f => f.path));
  return (
    <>
      {data.recordsError && (
        <div style={styles.warn} data-records-problem="">
          {datesInText(data.recordsError)} {data.recordsAt ? `Records were last read ${formatWhen(data.recordsAt)}.` : ''}
          {' '}Until then no folder is judged against cryoSPARC.
        </div>
      )}
      {added.filter(f => f.away).map(f => (
        <div key={f.id} style={styles.warn}>
          The added folder {f.path} is not available: {f.away}. Nothing in it is judged or counted.
        </div>
      ))}
      {data.missing.filter(point => !addedPaths.has(point)).map(point => (
        <div key={point} style={styles.warn}>The disc at {point} is not mounted. Nothing on it is judged or counted.</div>
      ))}
      {data.stuckServers.map(server => (
        <div key={server} style={styles.warn}>A disc of {server} is not answering. It gets no more work until it does.</div>
      ))}
      {data.searchProblems.map(p => <div key={p} style={styles.warn}>{p}</div>)}
    </>
  );
}

function CryosparcTab({ coreApi, canManage }) {
  const { data, problem, reload } = useCryosparc(coreApi.api);
  const [view, setView] = usePageState(coreApi, 'cryosparc.view', 'dashboard', VIEWS.map(v => v.key));
  const [message, setMessage] = useState('');
  // { row, kind } of the open confirmation; not kept, on purpose
  const [confirming, setConfirming] = useState(null);

  const recountAll = () => {
    setMessage('Reading the folders again…');
    coreApi.api.post('/cryoem/cryosparc/recount-all', {}, { timeout: 5 * 60 * 1000 })
      .then(res => setMessage(`${res.data.queued} folder(s) queued for counting.`))
      .catch(err => setMessage(errorText(err)))
      .finally(reload);
  };

  if (!data) {
    return problem ? <div style={styles.error} role="alert">{problem}</div> : <div style={styles.hint}>Loading…</div>;
  }

  const { scan } = data;
  const busy = scan.running + scan.waiting;
  return (
    <div>
      <div style={styles.toolbar}>
        {VIEWS.map(v => (
          <button key={v.key} type="button" aria-pressed={view === v.key} style={viewStyle(view === v.key)}
            onClick={() => setView(v.key)}>{v.label}</button>
        ))}
        <span style={{ flex: 1 }} />
        <span role="status" style={styles.hint}>
          {data.refreshing ? 'Reading cryoSPARC and the folders…' :
            (data.refreshedAt ? `Folders read ${age(data.refreshedAt, data.now)}.` : 'The folders have not been read yet.')}
          {busy ? ` Counting: ${scan.running} now, ${scan.waiting} waiting.` : ''}
        </span>
        {canManage && (
          <button type="button" style={styles.smallButton} onClick={recountAll}
            title="Counts every folder again. This is also the link check; it can take an hour or more.">
            Recount all
          </button>
        )}
      </div>
      {message && <div style={styles.info}>{message}</div>}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      <Notices data={data} />
      <p style={{ ...styles.hint, marginTop: 0 }}>
        MFF looks at each project folder cryoSPARC records inside /home, and searches the folders added here for more.
        A missing disc is noticed by itself: nothing on it is judged. Files are only ever removed by cryoSPARC, in a
        project&apos;s own folder.
      </p>
      <FoldersPanel coreApi={coreApi} tab="cryosparc" title="Folders searched for projects"
        added={data.addedFolders}
        canManage={canManage} reload={reload}
        removeNote={'MFF stops searching this folder. Projects in it that cryoSPARC records are still looked at. ' +
          'Links in any other project there are no longer checked before files are removed elsewhere, so that check ' +
          'covers less. Nothing on disc is changed.'} />
      <UnresolvedActions api={coreApi.api} actions={data.unresolved || []} canManage={canManage} reload={reload} />
      {view === 'dashboard'
        ? <CryosparcDashboard coreApi={coreApi} data={data} />
        : (
          <CryosparcProjects coreApi={coreApi} data={data} reload={reload} canManage={canManage}
            renderActions={canManage ? row => (
              <ActionButtons row={row} onStart={(r, kind) => setConfirming({ row: r, kind })} />
            ) : undefined}
            renderDetailActions={canManage ? row => <GreyReasons row={row} /> : undefined} />
        )}
      {confirming && (
        <ConfirmAction api={coreApi.api} row={confirming.row} kind={confirming.kind} groups={data.groups}
          onClose={() => { setConfirming(null); reload(); }} />
      )}
    </div>
  );
}

export default CryosparcTab;
