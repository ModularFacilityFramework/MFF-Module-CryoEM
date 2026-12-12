// The exports of one dataset: what each made in cryoSPARC, what its jobs are
// doing, and for one that stopped, "Continue" or "Close export". Which one is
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
const MAIL_COLUMNS = {
  at: { value: m => m.at, type: 'date' },
  what: { value: m => m.label, type: 'text' },
  state: { value: m => m.state, type: 'text' },
  to: { value: m => m.to, type: 'text' }
};
const MAIL_STATES = { sent: 'Sent', failed: 'Not sent', pending: 'To be sent', sending: 'Being sent' };
const ITEMS = {
  imported_movies: 'movies imported', micrographs: 'micrographs', micrographs_incomplete: 'incomplete',
  exposures: 'exposures', exposures_incomplete: 'incomplete', exposures_accepted: 'accepted',
  exposures_rejected: 'rejected'
};

// where the diameter was tuned: the window kept, once the tries have finished
function Tuned({ tune }) {
  const kept = tune.chosen === null ? null : tune.windows[tune.chosen];
  return (
    <div style={styles.hint} data-tuned>
      {kept
        ? `Tuning chose ${kept.minDiameterA} to ${kept.maxDiameterA} Å (${kept.particles.toLocaleString('en-GB')} particles in classes better than 10 Å).`
        : 'Tuning found no class better than 10 Å.'}
    </div>
  );
}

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
              <td style={styles.td}>{j.status === 'gone' ? 'Deleted in cryoSPARC' : (j.status || '')}</td>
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
function Sharing({ coreApi, item, working, shareNow }) {
  const { sharing } = item;
  const rows = sharing.people.map(p => {
    const done = sharing.results.find(r => r.login === p.login);
    return { login: p.login, access: p.level === 'full' ? 'Full access' : 'Read-only', result: done ? done.result : 'not yet' };
  });
  const table = useTableSort(coreApi, rows, SHARE_COLUMNS, 'cryoem.rawdata.export.shares');
  const made = !!item.projectUid;
  const off = working || sharing.waitSeconds > 0;
  return (
    <div data-sharing={sharing.state} style={{ margin: '8px 0' }}>
      {sharing.state === 'pending' && (
        <div style={styles.info} role="status">
          {sharing.again
            ? `Shared with nobody while the export runs: given back ${sharing.moment}, or as soon as the export stops.`
            : `Not shared yet: to be shared ${sharing.moment}.`}
          {sharing.detail ? ` ${datesInText(sharing.detail)}` : ''}
        </div>
      )}
      {sharing.state === 'sharing' && <div style={styles.info} role="status">The project is being shared.</div>}
      {sharing.state === 'shared' && (
        <p style={styles.hint}>
          {sharing.again ? 'Shared again' : 'Shared'} {formatWhen(sharing.sharedAt)}{' '}
          {sharing.sharedByName ? `by ${sharing.sharedByName}, with "Share now".` : 'by MFF.'}
        </p>
      )}
      {sharing.state === 'held' && <div style={styles.error} role="alert">Not shared. {datesInText(sharing.detail)}</div>}
      <div style={styles.scroll}>
        <table style={{ ...styles.table, minWidth: '320px' }}>
          <thead>
            <tr>
              <Head coreApi={coreApi} table={table}
                heads={[['person', sharing.again ? 'Give back to' : 'Share with'], ['access', 'Access'], ['result', 'Done']]} />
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
          {sharing.waitSeconds > 0 && <p style={styles.hint}>Wait about {Math.ceil(sharing.waitSeconds / 60)} min.</p>}
        </>
      )}
    </div>
  );
}

// each e-mail the export sent, and who it went to: one e-mail, everyone in To
function Mails({ coreApi, mails }) {
  const rows = mails.map(m => ({
    ...m, to: m.recipients.map(r => (r.name ? `${r.name} <${r.address}>` : r.address)).join(', ')
  }));
  const table = useTableSort(coreApi, rows, MAIL_COLUMNS, 'cryoem.rawdata.export.mails');
  return (
    <div style={styles.scroll} data-mails>
      <table style={{ ...styles.table, minWidth: '460px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table}
              heads={[['at', 'When'], ['what', 'E-mail'], ['state', 'State'], ['to', 'Sent to, all in To']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(m => (
            <tr key={m.mark} data-mail-row={m.mark}>
              <td style={styles.td}>{formatWhen(m.at)}</td>
              <td style={styles.td}>{m.label}</td>
              <td style={styles.td}>{MAIL_STATES[m.state] || m.state}</td>
              <td style={{ ...styles.td, minWidth: '220px', overflowWrap: 'anywhere' }}>{m.to}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function One({ coreApi, item, onChanged }) {
  const [working, setWorking] = useState(false);
  const [problem, setProblem] = useState('');
  const stopped = item.status === 'stopped' || item.status === 'unknown';
  const post = what => {
    setWorking(true);
    setProblem('');
    coreApi.api.post(`/cryoem/rawdata/exports/${item.id}/${what}`, {}, { timeout: 3 * 60 * 1000 })
      .then(() => onChanged())
      .catch(err => setProblem(errorText(err)))
      .finally(() => setWorking(false));
  };
  return (
    <div style={{ padding: '4px 0' }}>
      {item.detail && (
        <div style={stopped || item.status === 'failed' ? styles.error : styles.warn} role="alert">
          {datesInText(item.detail)}
        </div>
      )}
      {item.note && <div style={styles.warn} data-note>{datesInText(item.note)}</div>}
      {item.todo && (
        <div style={styles.info} data-todo><b>What to do:</b> {datesInText(item.todo)}</div>
      )}
      {/* right under what says to press them: the tables below are long */}
      {stopped && (
        <>
          <div style={{ ...row, margin: '6px 0' }} data-stopped-buttons>
            <button type="button" style={button(working || item.waitSeconds > 0)}
              disabled={working || item.waitSeconds > 0} onClick={() => post('continue')}>Continue</button>
            <button type="button" style={styles.smallButton} disabled={working} onClick={() => post('close')}>
              Close export
            </button>
          </div>
          {item.waitSeconds > 0 && <p style={styles.hint}>Wait about {Math.ceil(item.waitSeconds / 60)} min.</p>}
          {problem && <div style={styles.error} role="alert">{problem}</div>}
        </>
      )}
      <p style={{ ...styles.hint, marginTop: 0 }}>
        {item.projectTitle && <>Project &quot;{item.projectTitle}&quot;. </>}
        {item.projectDir && <>Folder <span style={styles.path}>{item.projectDir}</span>. </>}
        {item.checkedAt ? `Checked in cryoSPARC ${formatWhen(item.checkedAt)}.` : ''}
      </p>
      {item.projectGone && (
        <div style={styles.warn} role="status" data-project-gone={item.projectGone}>
          The project was {item.projectGone} in cryoSPARC. Its sharing and e-mails still to come were cancelled.
        </div>
      )}
      {item.tune && <Tuned tune={item.tune} />}
      {item.jobs.length > 0 && <Jobs coreApi={coreApi} jobs={item.jobs} />}
      {item.sharing && (
        <Sharing coreApi={coreApi} item={item} working={working} shareNow={() => post('share')} />
      )}
      {(item.mails || []).length > 0 && <Mails coreApi={coreApi} mails={item.mails} />}
      {item.mailProblem && (
        <div style={styles.error} role="alert" data-mail-problem>E-mail not sent: {datesInText(item.mailProblem)}</div>
      )}
      {/* canResend: the server's own answer for this person */}
      {item.state.key === 'done' && item.status === 'created' && (item.canResend || (item.resent || []).length > 0) && (
        <div style={{ ...row, marginTop: '6px' }}>
          {item.canResend && (
            <button type="button" style={styles.smallButton} disabled={working} data-resend onClick={() => post('resend')}>
              Send the finished e-mail again
            </button>
          )}
          {(item.resent || []).length > 0 && (
            <span style={styles.hint} data-resent>
              Sent again: {item.resent.map(r => `${formatWhen(r.at)}${r.state === 'sent' ? '' : ` (${r.state === 'failed' ? 'not sent' : 'on its way'})`}`).join(', ')}
            </span>
          )}
        </div>
      )}
      {!stopped && problem && <div style={styles.error} role="alert">{problem}</div>}
    </div>
  );
}

//   open, setOpen   the export chosen to be open; 0 for none, null for no choice
function ExportHistory({ coreApi, exports: list, onChanged, open, setOpen }) {
  const table = useTableSort(coreApi, list, COLUMNS, 'cryoem.rawdata.export.history');
  // the one chosen; with no choice, or one that is gone, an unfinished one, else
  // one whose project MFF did not share
  const shown = open === 0 || list.some(e => e.id === open) ? open
    : (list.find(e => ['creating', 'stopped', 'unknown'].includes(e.status)) ||
      list.find(e => e.sharing && e.sharing.state === 'held') || (list[0] && list[0].status === 'failed' ? list[0] : {})).id;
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
                <td style={styles.td}>
                  {item.createdByName}
                  {item.origin === 'ai' && <div style={{ color: 'var(--ink-muted)', fontSize: '11px' }} data-from-ai>Started from AI chat</div>}
                </td>
                <td style={styles.td}>
                  <Badge state={item.state} />
                  {/* its buttons are inside the row: said where the row is closed */}
                  {['stopped', 'unknown'].includes(item.status) && shown !== item.id && (
                    <div>
                      <button type="button" style={styles.smallButton} data-open-continue onClick={() => setOpen(item.id)}>
                        Open to continue
                      </button>
                    </div>
                  )}
                  {item.sharing && item.sharing.state === 'held' && (
                    <div style={{ color: 'var(--danger)', marginTop: '2px' }} data-not-shared>Not shared</div>
                  )}
                </td>
                <td style={styles.td}>{item.projectUid}</td>
                <td style={styles.td}>
                  {item.workspaceUid}
                  {item.workspaceMissing && <div style={{ color: 'var(--danger)' }}>not in cryoSPARC</div>}
                </td>
              </tr>
              {shown === item.id && (
                <tr>
                  <td colSpan={5} style={{ ...styles.td, backgroundColor: 'var(--surface-alt)' }}>
                    <One coreApi={coreApi} item={item} onChanged={onChanged} />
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
