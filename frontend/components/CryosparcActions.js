// The cryoSPARC page's actions, as the page shows them: the buttons of a row,
// the confirmation, what is unresolved and a folder's log. Whether a button
// works, and every check, is the server's (backend/cryosparc/actions.js).
//
// An open confirmation and anything typed into it are deliberately not kept.
import React, { useEffect, useRef, useState } from 'react';
import { useTableSort, SortTh } from '../tableSort';
import { errorText } from '../cryosparcFeed';
import { formatBytes, formatNumber, formatWhen, styles } from '../cryosparcFormat';
import { datesInText } from '../dates';

// the first request reads cryoSPARC and the folders again
const SLOW = { timeout: 5 * 60 * 1000 };

const KINDS = {
  detach: {
    label: 'Detach',
    effects: [
      'cryoSPARC writes the project\'s data into its folder, removes the lock file and takes the project out of use.',
      'The files stay where they are. Queued jobs go back to "building".'
    ],
    undo: 'To undo it, attach the folder again in cryoSPARC (who may do that is set in cryoSPARC). It gets a new ' +
      'project number, queued jobs are not queued again, and it cannot be attached while a lock file remains. ' +
      'MFF does not offer attaching.'
  },
  clear: {
    label: 'Remove intermediate files',
    effects: [
      'cryoSPARC deletes the intermediate outputs of this project\'s jobs that no job of the same project uses. ' +
        'Final results are always kept. Where an output is a link, the link goes and what it leads to stays.'
    ],
    undo: 'This cannot be undone. Running the jobs again may not give identical results. cryoSPARC does not report ' +
      'whether every job succeeded.'
  },
  delete: {
    label: 'Delete',
    effects: ['cryoSPARC deletes the project\'s jobs, then its whole folder with everything in it, then its records. ' +
      'What links in the folder lead to, outside it, stays.'],
    undo: 'This cannot be undone: only a backup could bring it back.'
  },
  records: {
    label: 'Delete records',
    warning: 'The files stay on disc and no space is freed.',
    effects: ['cryoSPARC deletes its records of this detached project: its jobs and workspaces no longer appear there.'],
    undo: 'The records cannot be restored. The files remain; attaching the folder again should make a new record ' +
      '(not tested).'
  }
};
// what no check can see, said before files are removed
const UNSEEN = 'MFF checked the links of the other project folders and the paths in other projects\' job settings. ' +
  'It cannot see paths written inside cryoSPARC\'s own result files, nor anything outside the project folders MFF ' +
  'knows: those cryoSPARC records inside /home and those found in added folders.';
const REMOVES_FILES = ['clear', 'delete'];
export const kindLabel = kind => (KINDS[kind] ? KINDS[kind].label : kind);

const STATUS = {
  sending: 'Being sent',
  running: 'Under way',
  done: 'Finished',
  failed: 'Failed',
  unknown: 'Outcome unknown',
  refused: 'Stopped by a check, nothing sent',
  checked: 'Unknown outcome, marked as checked'
};
const statusLabel = status => STATUS[status] || status;

export function ActionButtons({ row, onStart }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', alignItems: 'stretch' }}>
      {Object.entries(row.buttons || {}).map(([kind, button]) => (
        // the reason shows on the wrapper: a disabled button may not show its own
        <span key={kind} title={button.why}>
          <button type="button" disabled={!button.enabled} aria-label={`${button.label} ${row.path}`}
            style={{ ...styles.smallButton, width: '100%', ...(button.enabled ? {} : { cursor: 'default', color: '#999' }) }}
            onClick={() => onStart(row, kind)}>
            {button.label}
          </button>
        </span>
      ))}
    </div>
  );
}

// under an open row: why each greyed button is greyed
export function GreyReasons({ row }) {
  const greyed = Object.values(row.buttons || {}).filter(b => !b.enabled);
  if (!greyed.length) return null;
  // the row it sits in is as wide as the table: the text must not be
  return (
    <div style={{ ...styles.hint, marginTop: '8px', maxWidth: 'min(720px, calc(100vw - 80px))', overflowWrap: 'anywhere' }}
      data-grey-reasons="">
      {greyed.map(b => <div key={b.label}>{b.label} is not available: {datesInText(b.why)}</div>)}
    </div>
  );
}

// actions still under way or of unknown outcome, above both views
export function UnresolvedActions({ api, actions, canManage, reload }) {
  const [problem, setProblem] = useState('');
  const check = action => {
    // eslint-disable-next-line no-alert
    const sure = window.confirm(`Have you looked in cryoSPARC at what happened to ${action.projectUid}?\n\n` +
      'This lets its buttons be used again. It changes nothing in cryoSPARC.');
    if (!sure) return;
    setProblem('');
    api.post(`/cryoem/cryosparc/actions/${action.id}/checked`, {})
      .catch(err => setProblem(errorText(err)))
      .finally(reload);
  };
  return (
    <>
      {actions.map(action => (
        <div key={action.id} data-unresolved={action.id} style={action.status === 'unknown' ? styles.warn : styles.info}>
          <strong>{kindLabel(action.kind)} of {action.projectUid}: {statusLabel(action.status).toLowerCase()}.</strong>{' '}
          {datesInText(action.detail)} <span style={styles.path}>{action.path}</span>{' '}
          Asked by {action.userName || `user ${action.userId}`}, {formatWhen(action.requestedAt)}.
          {canManage && action.status === 'unknown' && (
            <button type="button" style={{ ...styles.smallButton, marginLeft: '8px' }} onClick={() => check(action)}>
              Mark as checked
            </button>
          )}
        </div>
      ))}
      {problem && <div style={styles.error} role="alert">{problem}</div>}
    </>
  );
}

const before = a => {
  const f = a.before;
  if (!f || f.bytes === null || f.bytes === undefined) return '';
  return `${formatBytes(f.bytes)}, ${formatNumber(f.files)} files, ${formatNumber(f.links)} links`;
};

const LOG_COLUMNS = [
  { key: 'when', label: 'When', type: 'date', value: a => a.requestedAt, show: a => formatWhen(a.requestedAt) },
  { key: 'action', label: 'Action', type: 'text', value: a => kindLabel(a.kind) },
  { key: 'project', label: 'Number', type: 'text', value: a => a.projectUid },
  { key: 'who', label: 'Who', type: 'text', value: a => a.userName || `user ${a.userId}` },
  { key: 'outcome', label: 'Outcome', type: 'text', value: a => statusLabel(a.status) },
  { key: 'detail', label: 'Details', type: 'text', value: a => a.detail, show: a => datesInText(a.detail) },
  { key: 'before', label: 'Before', type: 'number', value: a => (a.before ? a.before.bytes : null), show: before }
];

export function ActionLog({ coreApi, actions }) {
  const columns = {};
  for (const c of LOG_COLUMNS) columns[c.key] = { value: c.value, type: c.type };
  const table = useTableSort(coreApi, actions, columns, 'cryoem.cryosparc.log');
  if (!actions.length) return null;
  return (
    <div style={{ marginTop: '10px' }}>
      <strong>What MFF has done here</strong>
      <div style={{ ...styles.scroll, marginTop: '4px' }}>
        <table style={styles.table} data-table="actionlog">
          <thead>
            <tr>
              {LOG_COLUMNS.map(c => (
                <SortTh key={c.key} coreApi={coreApi} table={table} column={c.key} label={c.label} style={styles.th}>{c.label}</SortTh>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map(a => (
              <tr key={a.id}>
                {LOG_COLUMNS.map(c => <td key={c.key} style={styles.td}>{c.show ? c.show(a) : c.value(a)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const names = (list, name) => list.map(item => (
  <li key={name(item)}><span style={styles.path}>{name(item)}</span></li>
));

// what cryoSPARC says it will delete, and what MFF saw in the folder
function Preview({ preview, kind }) {
  const list = { margin: '4px 0 8px', paddingLeft: '18px', maxHeight: '130px', overflowY: 'auto' };
  return (
    <div data-preview="">
      <strong>
        cryoSPARC will delete {formatNumber(preview.jobCount)} job(s) and {formatNumber(preview.workspaceCount)} workspace(s)
      </strong>
      {preview.jobs.length > 0 && (
        <ul style={list}>
          {preview.jobs.map(j => <li key={j.uid}>{j.uid} {j.title || j.type}{j.status ? ` (${j.status})` : ''}</li>)}
          {preview.jobCount > preview.jobs.length && <li>and {formatNumber(preview.jobCount - preview.jobs.length)} more</li>}
        </ul>
      )}
      {preview.workspaces.length > 0 && (
        <ul style={list}>{preview.workspaces.map(w => <li key={w.uid}>{w.uid} {w.title}</li>)}</ul>
      )}
      {kind === 'delete' && (
        <>
          <strong>At the top of the folder, besides job folders (all of it goes)</strong>
          <ul style={list}>
            {preview.topItems.length
              ? names(preview.topItems, i => `${i.name} (${i.kind})`) : <li>nothing seen at the last count</li>}
          </ul>
          {preview.outsidePlaces > 0 && (
            <>
              <strong>Links here lead to {formatNumber(preview.outsidePlaces)} place(s) outside the folder. These stay.</strong>
              <ul style={list}>{names(preview.outsideExamples, l => l.target)}</ul>
            </>
          )}
        </>
      )}
    </div>
  );
}

const overlay = {
  position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.45)', zIndex: 1000,
  display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '5vh 12px', overflowY: 'auto'
};
const box = {
  backgroundColor: '#fff', color: '#222', borderRadius: '6px', padding: '18px 20px', width: '100%', maxWidth: '640px',
  boxShadow: '0 8px 30px rgba(0,0,0,0.3)', fontSize: '13px', boxSizing: 'border-box'
};

export function ConfirmAction({ api, row, kind, groups, onClose }) {
  // checking -> refused | confirm -> sending -> result
  const [step, setStep] = useState({ name: 'checking' });
  const [typed, setTyped] = useState('');
  const [hint, setHint] = useState('');
  const words = KINDS[kind] || { label: kindLabel(kind), effects: [], undo: '' };
  const cancel = useRef(null);

  useEffect(() => {
    let stopped = false;
    let expiry = null;
    api.post(`/cryoem/cryosparc/rows/${row.id}/actions/${kind}/prepare`, {}, SLOW)
      .then(res => {
        if (stopped) return;
        setStep({ name: 'confirm', ticket: res.data });
        expiry = setTimeout(() => setStep(now => (now.name === 'confirm'
          ? { name: 'refused', problems: ['This confirmation has expired. Start again.'] } : now)),
        res.data.expiresAt - res.data.now);
      })
      .catch(err => {
        if (stopped) return;
        const data = err.response && err.response.data;
        setStep({ name: 'refused', problems: (data && data.problems) || [errorText(err)] });
      });
    return () => {
      stopped = true;
      clearTimeout(expiry);
    };
  }, [api, row.id, kind]);

  useEffect(() => { if (cancel.current) cancel.current.focus(); }, [step.name]);

  const confirm = () => {
    const { ticket } = step;
    setStep({ name: 'sending', ticket });
    setHint('');
    api.post('/cryoem/cryosparc/actions/confirm', { ticket: ticket.ticket, typed }, SLOW)
      .then(res => setStep({ name: 'result', action: res.data.action }))
      .catch(err => {
        const data = err.response && err.response.data;
        if (data && data.retype) {
          setHint(data.error);
          setStep({ name: 'confirm', ticket });
          return;
        }
        setStep({
          name: 'refused',
          problems: (data && data.problems) || [`MFF gave no answer (${errorText(err)}). It is not known whether ` +
            'anything was sent: look at this folder\'s log before trying again.']
        });
      });
  };

  const waiting = step.name === 'sending';
  const { ticket } = step;
  const figures = (ticket && ticket.figures) || {};
  const group = groups.find(g => g.id === figures.groupId);
  const counted = figures.bytes !== null && figures.bytes !== undefined;
  const facts = ticket && ticket.target ? [
    ['Number', ticket.target.uid],
    ['Title', ticket.target.title],
    ['Folder', <span key="p" style={styles.path}>{ticket.target.path}</span>],
    ['cryoSPARC owner', figures.owner || 'not known'],
    ['Group', group ? group.name : 'Not assigned'],
    ['Files', counted ? formatNumber(figures.files) : 'not counted'],
    ['Links', counted ? formatNumber(figures.links) : 'not counted'],
    ['Size', counted ? formatBytes(figures.bytes) : 'not counted'],
    ['Counted', counted ? `${formatWhen(figures.countedAt)}${figures.countState === 'incomplete' ? ' (incomplete)' : ''}` : '']
  ] : [];

  return (
    <div style={overlay} onKeyDown={e => { if (e.key === 'Escape' && !waiting) onClose(); }}>
      <div style={box} role="dialog" aria-modal="true" aria-label={`${words.label} ${row.uid || row.path}`}>
        <h3 style={{ margin: '0 0 12px', fontSize: '16px' }}>{words.label}: {row.uid} {row.title}</h3>

        {step.name === 'checking' && (
          <div role="status">Checking cryoSPARC and the folder again. This can take a minute…</div>
        )}

        {step.name === 'refused' && (
          <div style={styles.error} role="alert" data-refused="">
            <strong>It cannot be done now.</strong>
            <ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>
              {step.problems.map(p => <li key={p}>{datesInText(p)}</li>)}
            </ul>
          </div>
        )}

        {(step.name === 'confirm' || waiting) && (
          <>
            <dl style={{ display: 'grid', gridTemplateColumns: 'max-content 1fr', gap: '2px 14px', margin: '0 0 12px' }}>
              {facts.filter(f => f[1]).map(([name, value]) => (
                <React.Fragment key={name}><dt style={{ color: '#666' }}>{name}</dt><dd style={{ margin: 0 }}>{value}</dd></React.Fragment>
              ))}
            </dl>
            {words.warning && <p style={{ ...styles.warn, fontSize: '13px' }}><strong>{words.warning}</strong></p>}
            {words.effects.map(effect => <p key={effect} style={{ margin: '0 0 6px' }}>{effect}</p>)}
            <p style={{ margin: '0 0 6px' }}>{words.undo}</p>
            {ticket.preview && <Preview preview={ticket.preview} kind={kind} />}
            {ticket.gone && ticket.gone.count > 0 && (
              <div style={styles.warn} data-gone="">
                {formatNumber(ticket.gone.count)} path(s) in other projects&apos; job settings point into folders that
                hold projects, at places that are not there, such as a project&apos;s folder before it was moved. MFF cannot
                tell what they meant, so check them before going on. For example:
                <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>{names(ticket.gone.examples, p => p)}</ul>
              </div>
            )}
            {REMOVES_FILES.includes(kind) && (
              <p style={{ margin: '0 0 6px' }}>
                {UNSEEN}
                {ticket.unfollowed > 0 && ` ${formatNumber(ticket.unfollowed)} path(s) in job settings could not be followed.`}
              </p>
            )}
            <p style={styles.hint}>Nobody should use the project in cryoSPARC while this runs. This confirmation lasts 5 minutes.</p>
            {ticket.type !== null && (
              <label style={{ display: 'block', margin: '10px 0 0' }}>
                Type <strong>{ticket.type}</strong> to confirm
                <input type="text" autoComplete="off" spellCheck="false" value={typed} disabled={waiting}
                  onChange={e => setTyped(e.target.value)} style={{ ...styles.input, display: 'block', marginTop: '4px' }} />
              </label>
            )}
            {hint && <div style={{ ...styles.error, marginTop: '8px' }}>{hint}</div>}
            {waiting && <div role="status" style={{ marginTop: '8px' }}>Checking once more, then asking cryoSPARC…</div>}
          </>
        )}

        {step.name === 'result' && (
          <div role="status" data-result={step.action.status}
            style={step.action.status === 'running' ? styles.info : (step.action.status === 'unknown' ? styles.warn : styles.error)}>
            <strong>{statusLabel(step.action.status)}.</strong> {datesInText(step.action.detail)}
            {step.action.status === 'running' && ' MFF is watching it and will notify you of the result.'}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
          <button ref={cancel} type="button" style={{ ...styles.smallButton, fontSize: '13px', padding: '6px 14px' }}
            disabled={waiting} onClick={onClose}>
            {step.name === 'confirm' || waiting || step.name === 'checking' ? 'Cancel' : 'Close'}
          </button>
          {(step.name === 'confirm' || waiting) && (
            <button type="button" style={{ ...styles.button, backgroundColor: '#a71d2a', opacity: waiting || (ticket.type !== null && typed !== ticket.type) ? 0.5 : 1 }}
              disabled={waiting || (ticket.type !== null && typed !== ticket.type)} onClick={confirm}>
              {words.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
