// The exports of one dataset: what each made in cryoSPARC and what its jobs are
// doing. One that is not in cryoSPARC any more is not listed. Which one is open
// (kept by the pop-up, which opens one it starts) and the sorting are page state.
import React, { useState } from 'react';
import { errorText } from '../cryosparcFeed';
import { formatNumber } from '../cryosparcFormat';
import { Head, Badge, row, datesInText } from './ExportParts';
import { useListSearch, hasWords } from '../listSearch';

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

function Jobs({ coreApi, jobs }) {
  const rows = jobs.map((j, order) => ({
    ...j,
    order,
    says: [j.error, j.queueMessage,
      Object.entries(j.items || {}).filter(([key]) => ITEMS[key]).map(([key, n]) => `${formatNumber(n)} ${ITEMS[key]}`).join(', ')
    ].filter(Boolean).join('. ')
  }));
  const table = coreApi.useSortedRows(rows, JOB_COLUMNS, { rememberAs: 'cryoem.rawdata.export.jobs', defaultSort: null });
  return (
    <div className="mff-table-wrap">
      <table className="mff-table" style={{ minWidth: '460px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table}
              heads={[['job', 'Job'], ['number', 'Number'], ['status', 'In cryoSPARC'], ['says', 'Details']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(j => (
            <tr key={j.key} data-job-row={j.key}>
              <td>{j.label}</td>
              <td>{j.uid || 'not made'}</td>
              <td>{j.status === 'gone' ? 'Deleted in cryoSPARC' : (j.status || '')}</td>
              <td style={{ minWidth: '180px', overflowWrap: 'anywhere' }}>{datesInText(j.says)}</td>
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
  const table = coreApi.useSortedRows(rows, SHARE_COLUMNS, { rememberAs: 'cryoem.rawdata.export.shares', defaultSort: null });
  const made = !!item.projectUid;
  const off = working || sharing.waitSeconds > 0;
  return (
    <div data-sharing={sharing.state} style={{ margin: '8px 0' }}>
      {sharing.state === 'pending' && (
        <div className="mff-note" role="status">
          {sharing.again
            ? `Shared with nobody while the export runs: given back ${sharing.moment}, or as soon as the export stops.`
            : `Not shared yet: to be shared ${sharing.moment}.`}
          {sharing.detail ? ` ${datesInText(sharing.detail)}` : ''}
        </div>
      )}
      {sharing.state === 'sharing' && <div className="mff-note" role="status">The project is being shared.</div>}
      {sharing.state === 'shared' && (
        <p className="mff-hint">
          {sharing.again ? 'Shared again' : 'Shared'} {coreApi.dates.formatDateTime(sharing.sharedAt)}{' '}
          {sharing.sharedByName ? `by ${sharing.sharedByName}, with "Share now".` : 'by MFF.'}
        </p>
      )}
      {sharing.state === 'held' && <div className="mff-error" role="alert">Not shared. {datesInText(sharing.detail)}</div>}
      <div className="mff-table-wrap">
        <table className="mff-table" style={{ minWidth: '320px' }}>
          <thead>
            <tr>
              <Head coreApi={coreApi} table={table}
                heads={[['person', sharing.again ? 'Give back to' : 'Share with'], ['access', 'Access'], ['result', 'Done']]} />
            </tr>
          </thead>
          <tbody>
            {table.rows.map(p => (
              <tr key={p.login} data-share-row={p.login}>
                <td>{p.login}</td>
                <td>{p.access}</td>
                <td>{p.result}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {sharing.canShareNow && made && (
        <>
          <button type="button" className="mff-btn mff-btn-primary" style={{ marginTop: '6px' }} disabled={off} onClick={shareNow}>
            Share now
          </button>
          {sharing.waitSeconds > 0 && <p className="mff-hint">Wait about {Math.ceil(sharing.waitSeconds / 60)} min.</p>}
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
  const table = coreApi.useSortedRows(rows, MAIL_COLUMNS, { rememberAs: 'cryoem.rawdata.export.mails', defaultSort: null });
  return (
    <div className="mff-table-wrap" data-mails>
      <table className="mff-table" style={{ minWidth: '460px' }}>
        <thead>
          <tr>
            <Head coreApi={coreApi} table={table}
              heads={[['at', 'When'], ['what', 'E-mail'], ['state', 'State'], ['to', 'Sent to, all in To']]} />
          </tr>
        </thead>
        <tbody>
          {table.rows.map(m => (
            <tr key={m.mark} data-mail-row={m.mark}>
              <td>{coreApi.dates.formatDateTime(m.at)}</td>
              <td>{m.label}</td>
              <td>{MAIL_STATES[m.state] || m.state}</td>
              <td style={{ minWidth: '220px', overflowWrap: 'anywhere' }}>{m.to}</td>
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
        <div className={stopped || item.status === 'failed' ? 'mff-error' : 'mff-warning'} role="alert">
          {datesInText(item.detail)}
        </div>
      )}
      {item.todo && (
        <div className="mff-note" data-todo><b>What to do:</b> {datesInText(item.todo)}</div>
      )}
      <p className="mff-hint" style={{ marginTop: 0 }}>
        {item.projectTitle && <>Project &quot;{item.projectTitle}&quot;. </>}
        {item.projectDir && <>Folder <span className="mff-mono mff-meta">{item.projectDir}</span>. </>}
        {item.checkedAt ? `Checked in cryoSPARC ${coreApi.dates.formatDateTime(item.checkedAt)}.` : ''}
      </p>
      {item.projectGone && (
        <div className="mff-warning" role="status" data-project-gone={item.projectGone}>
          The project was {item.projectGone} in cryoSPARC. Its sharing and e-mails still to come were cancelled.
        </div>
      )}
      {item.jobs.length > 0 && <Jobs coreApi={coreApi} jobs={item.jobs} />}
      {item.sharing && (
        <Sharing coreApi={coreApi} item={item} working={working} shareNow={() => post('share')} />
      )}
      {(item.mails || []).length > 0 && <Mails coreApi={coreApi} mails={item.mails} />}
      {item.mailProblem && (
        <div className="mff-error" role="alert" data-mail-problem>E-mail not sent: {datesInText(item.mailProblem)}</div>
      )}
      {/* canResend: the server's own answer for this person */}
      {item.state.key === 'done' && item.status === 'created' && (item.canResend || (item.resent || []).length > 0) && (
        <div style={{ ...row, marginTop: '6px' }}>
          {item.canResend && (
            <button type="button" className="mff-btn mff-btn-small" disabled={working} data-resend onClick={() => post('resend')}>
              Send the finished e-mail again
            </button>
          )}
          {(item.resent || []).length > 0 && (
            <span className="mff-hint" data-resent>
              Sent again: {item.resent.map(r => `${coreApi.dates.formatDateTime(r.at)}${r.state === 'sent' ? '' : ` (${r.state === 'failed' ? 'not sent' : 'on its way'})`}`).join(', ')}
            </span>
          )}
        </div>
      )}
      {problem && <div className="mff-error" role="alert">{problem}</div>}
    </div>
  );
}

//   open, setOpen   the export chosen to be open; 0 for none, null for no choice
function ExportHistory({ coreApi, exports: list, onChanged, open, setOpen }) {
  const { words, box } = useListSearch(coreApi, 'cryoem.rawdata.export.historySearch', 'Search person, project, state…', 'Search the exports');
  const found = list.filter(e => hasWords(words, e.createdByName, e.state.label, e.projectUid, e.workspaceUid, coreApi.dates.formatDateTime(e.createdAt)));
  const table = coreApi.useSortedRows(found, COLUMNS, { rememberAs: 'cryoem.rawdata.export.history', defaultSort: null });
  // the one chosen; with no choice, or one that is gone, an unfinished one, else
  // one whose project MFF did not share
  const shown = open === 0 || list.some(e => e.id === open) ? open
    : (list.find(e => ['creating', 'stopped', 'unknown'].includes(e.status)) ||
      list.find(e => e.sharing && e.sharing.state === 'held') || (list[0] && list[0].status === 'failed' ? list[0] : {})).id;
  return (
    <div>
    <div className="mff-toolbar">{box}</div>
    {!found.length && <div className="mff-hint">No export matches the search.</div>}
    <div className="mff-table-wrap">
      <table className="mff-table" style={{ minWidth: '520px' }}>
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
                <td style={{ whiteSpace: 'nowrap' }}>
                  <button type="button" aria-expanded={shown === item.id} className="mff-btn mff-btn-link" onClick={() => setOpen(shown === item.id ? 0 : item.id)}>
                    {shown === item.id ? '▾' : '▸'} {coreApi.dates.formatDateTime(item.createdAt)}
                  </button>
                </td>
                <td>
                  {item.createdByName}
                  {item.origin === 'ai' && <div style={{ color: 'var(--ink-muted)', fontSize: '11px' }} data-from-ai>Started from AI chat</div>}
                </td>
                <td>
                  <Badge state={item.state} />
                  {item.sharing && item.sharing.state === 'held' && (
                    <div style={{ color: 'var(--danger)', marginTop: '2px' }} data-not-shared>Not shared</div>
                  )}
                </td>
                <td>{item.projectUid}</td>
                <td>
                  {item.workspaceUid}
                  {item.workspaceMissing && <div style={{ color: 'var(--danger)' }}>not in cryoSPARC</div>}
                </td>
              </tr>
              {shown === item.id && (
                <tr>
                  <td colSpan={5} style={{ backgroundColor: 'var(--surface-alt)' }}>
                    <One coreApi={coreApi} item={item} onChanged={onChanged} />
                  </td>
                </tr>
              )}
            </React.Fragment>
          ))}
        </tbody>
      </table>
    </div>
    </div>
  );
}

export default ExportHistory;
