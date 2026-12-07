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
import { Help } from '../help';

const VIEWS = [{ key: 'dashboard', label: 'Dashboard' }, { key: 'projects', label: 'Projects' }];

const viewStyle = active => ({
  ...styles.smallButton, fontSize: '13px', padding: '5px 16px',
  ...(active ? { backgroundColor: 'var(--brand)', border: '1px solid var(--brand)', color: 'var(--on-chrome)' } : {})
});

const removeDiscQuestion = point => `Remove the disc at ${point} from MFF?

Only for a disc that is not coming back. MFF forgets that the folders were on it, so this warning goes away. Nothing is deleted, on any disc or in cryoSPARC.

Folders that cryoSPARC still has a project for stay listed as "Unknown, not available".`;

// onRemoveDisc: given to managers only
function Notices({ coreApi, data, onRemoveDisc }) {
  const added = data.addedFolders || [];
  const addedPaths = new Set(added.map(f => f.path));
  return (
    <>
      {data.recordsError && (
        <div style={styles.warn} data-records-problem="">
          {datesInText(data.recordsError)} {data.recordsAt ? `Records were last read ${formatWhen(data.recordsAt)}.` : ''}
        </div>
      )}
      {added.filter(f => f.away).map(f => (
        <div key={f.id} style={styles.warn}>
          {f.path} is not available: {f.away}.
        </div>
      ))}
      {data.missing.filter(point => !addedPaths.has(point)).map(point => (
        <div key={point} style={styles.warn} data-missing-disc={point}>
          The disc at {point} is not mounted.
          {onRemoveDisc && (
            <>
              {' '}
              <button type="button" style={styles.smallButton} onClick={() => onRemoveDisc(point)}>Remove disc</button>
              {' '}
              <Help coreApi={coreApi} page="cryosparc" anchor="remove-disc" label="Remove disc" />
            </>
          )}
        </div>
      ))}
      {data.stuckServers.map(server => (
        <div key={server} style={styles.warn}>A disc of {server} is not answering.</div>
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

  const removeDisc = point => {
    if (!window.confirm(removeDiscQuestion(point))) return;
    coreApi.api.post('/cryoem/cryosparc/discs/forget', { point })
      .then(() => setMessage(`The disc at ${point} has been removed.`))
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
          <button type="button" style={styles.smallButton} onClick={recountAll}>
            Recount all
          </button>
        )}
      </div>
      {message && <div style={styles.info}>{message}</div>}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
      <Notices coreApi={coreApi} data={data} onRemoveDisc={canManage ? removeDisc : undefined} />
      <FoldersPanel coreApi={coreApi} tab="cryosparc" title="Folders searched for projects"
        added={data.addedFolders}
        canManage={canManage} reload={reload} />
      <UnresolvedActions api={coreApi.api} actions={data.unresolved || []} canManage={canManage} reload={reload} />
      {view === 'dashboard'
        ? <CryosparcDashboard coreApi={coreApi} data={data} onRemoveDisc={canManage ? removeDisc : undefined} />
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
