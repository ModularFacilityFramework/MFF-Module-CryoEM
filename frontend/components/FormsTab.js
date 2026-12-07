// The Forms page: every form of the selected project in one list, whatever its
// type, and "+ New form". A form is opened in its own editor:
//   eBIC sample proposal   ProposalTab.js (which keeps its own open record)
//   eBIC session report    SessionReportEditor.js
// A new form type is added to TYPES and given an editor.
//
// Page state, per user and per project tab: the open form and its unsaved draft,
// the type filter, the search text and the sort.
import React, { useEffect, useState } from 'react';
import ProposalTab, { STATUSES } from './ProposalTab';
import SessionReportEditor from './SessionReportEditor';
import { downloadBlob } from '../download';
import { usePageState } from '../usePageState';
import { useTableSort, SortTh } from '../tableSort';
import { Tip, headTip } from '../help';
import { formatDate, formatDateTime } from '../dates';
import { CreateTask, InfoNote, WarningNote, WriteButton, inSelectedProject, isReadOnly, pageScope, refreshTabs } from '../projects';

const TYPES = {
  proposal: { label: 'eBIC sample proposal', about: 'The BAG time request: sample, preliminary data and what to collect.' },
  report: { label: 'eBIC session report', about: 'One microscope session: the data collection table, a paragraph and pictures for each sample.' }
};
const statusLabel = value => (STATUSES.find(s => s[0] === value) || STATUSES[0])[1];

const COLUMNS = {
  type: { value: f => TYPES[f.type].label, type: 'text' },
  title: { value: f => f.title, type: 'text' },
  session: { value: f => f.session, type: 'text' },
  dates: { value: f => f.start, type: 'date' },
  owner: { value: f => f.owner, type: 'text' },
  edited: { value: f => f.edited, type: 'date' },
  status: { value: f => statusLabel(f.status), type: 'text' }
};
const HEADS = [['type', 'Type'], ['title', 'Title'], ['session', 'BAG / session'], ['dates', 'Dates'], ['owner', 'Owner'], ['edited', 'Last edit'], ['status', 'Status']];
const TIPS = { session: 'bag_session', status: 'status' };

const wrapperStyle = { border: '1px solid var(--line)', borderRadius: '4px', overflow: 'auto' };
const tableStyle = { width: '100%', borderCollapse: 'collapse' };
const theadStyle = { backgroundColor: 'var(--surface-alt)' };
const thStyle = { padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px' };
const tdStyle = { padding: '8px 10px', textAlign: 'left', borderBottom: '1px solid var(--line)', fontSize: '13px', verticalAlign: 'top' };
const emptyStyle = { padding: '20px', color: 'var(--ink-muted)', fontStyle: 'italic', border: '1px solid var(--line)', borderRadius: '4px' };
const errorStyle = { padding: '10px 12px', color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 10%, var(--surface))', borderRadius: '4px', margin: '0 0 10px', fontSize: '13px' };
const barStyle = { display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px', fontSize: '12px' };
const inputStyle = { padding: '5px 8px', fontSize: '13px', border: '1px solid var(--line)', borderRadius: '4px' };
const pickerStyle = { border: '1px solid var(--line)', borderRadius: '4px', padding: '10px', marginBottom: '12px', backgroundColor: 'var(--surface-alt)', maxWidth: '620px' };
const pickStyle = { display: 'block', width: '100%', textAlign: 'left', padding: '8px 10px', marginBottom: '6px', border: '1px solid var(--line)', borderRadius: '4px', backgroundColor: 'var(--surface)', color: 'var(--ink)', cursor: 'pointer', fontSize: '13px' };
const hintStyle = { fontSize: '11px', color: 'var(--ink-muted)' };
const btnStyle = color => ({ padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: color, marginRight: '6px', marginBottom: '2px' });

const dates = f => [formatDate(f.start), formatDate(f.end)].filter(Boolean).filter((d, i, all) => all.indexOf(d) === i).join(' – ');

// `proposals` and what can be done with one come from ProposalTab
function FormsList({ coreApi, selection, proposals, reports, reportsError, proposal, openReport, newReport, removeReport, exportReport, busy }) {
  const scope = pageScope(selection);
  const [typeFilter, setTypeFilter] = usePageState(coreApi, `forms.${scope}.type`, 'all', ['all', ...Object.keys(TYPES)]);
  const [search, setSearch] = usePageState(coreApi, `forms.${scope}.search`, '', v => typeof v === 'string');
  const [choosing, setChoosing] = useState(false);

  const all = [
    ...proposals.map(p => ({ type: 'proposal', record: p, key: `p${p.id}`, title: p.title, session: p.bag_session || '', start: '', end: '', owner: p.owner_name || '', edited: p.updated_at, status: p.status || 'draft' })),
    ...(reports || []).map(r => ({ type: 'report', record: r, key: `r${r.id}`, title: r.shown_title, session: r.bag_session, start: r.start_at, end: r.end_at, owner: r.owner_name || '', edited: r.updated_at, status: r.status }))
  ].filter(f => inSelectedProject(f.record, selection));
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter(f => (typeFilter === 'all' || f.type === typeFilter) &&
    words.every(w => [TYPES[f.type].label, f.title, f.session, f.owner, statusLabel(f.status), dates(f)].join(' ').toLowerCase().includes(w)));
  const table = useTableSort(coreApi, shown, COLUMNS, 'cryoem.forms.list');

  const start = type => {
    setChoosing(false);
    if (type === 'proposal') proposal.startNew();
    else newReport();
  };

  return (
    <div>
      <WarningNote text={proposal.warning} />
      <InfoNote text={proposal.notice} />
      {proposal.formError && <div style={errorStyle}>{proposal.formError}</div>}
      {reportsError && <div style={errorStyle} role="alert">{reportsError}</div>}
      <div style={barStyle}>
        <CreateTask coreApi={coreApi} selection={selection}>
          <button type="button" style={btnStyle('var(--status-ok)')} aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>+ New form</button>
        </CreateTask>
        <select style={inputStyle} value={typeFilter} onChange={e => setTypeFilter(e.target.value)} aria-label="Type of form">
          <option value="all">All types</option>
          {Object.entries(TYPES).map(([key, type]) => <option key={key} value={key}>{type.label}</option>)}
        </select>
        <input style={{ ...inputStyle, width: '240px' }} type="search" value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Search title, session, owner…" aria-label="Search the forms" />
        <Tip coreApi={coreApi} tab="forms" tipKey="new_form" />
      </div>
      {choosing && selection.canCreate !== false && (
        <div style={pickerStyle} role="group" aria-label="Type of the new form">
          {Object.entries(TYPES).map(([key, type]) => (
            <button key={key} type="button" style={pickStyle} onClick={() => start(key)}>
              <strong>{type.label}</strong>
              <div style={hintStyle}>{type.about}</div>
            </button>
          ))}
        </div>
      )}
      {table.rows.length === 0 ? (
        <div style={emptyStyle}>
          {all.length ? 'No form matches the filter.' : (selection.isTemplate ? 'No forms from before projects.' : 'No forms in this project yet.')}
        </div>
      ) : (
        <div style={wrapperStyle}>
          <table style={tableStyle}>
            <thead style={theadStyle}>
              <tr>
                {HEADS.map(([column, label]) => (
                  <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={thStyle}>
                    {headTip(coreApi, 'forms', TIPS, column, label)}
                  </SortTh>
                ))}
                <th style={thStyle}></th>
              </tr>
            </thead>
            <tbody>
              {table.rows.map(f => {
                const locked = isReadOnly(f.record);
                const isProposal = f.type === 'proposal';
                return (
                  <tr key={f.key} style={locked ? { color: 'var(--ink-muted)', backgroundColor: 'var(--surface-alt)' } : undefined}>
                    <td style={tdStyle}>{TYPES[f.type].label}</td>
                    <td style={tdStyle}>{f.title}</td>
                    <td style={tdStyle}>{f.session}</td>
                    <td style={tdStyle}>{dates(f)}</td>
                    <td style={tdStyle}>{f.owner}</td>
                    <td style={tdStyle}>{formatDateTime(f.edited)}</td>
                    <td style={tdStyle}>{statusLabel(f.status)}</td>
                    <td style={tdStyle}>
                      <button type="button" style={btnStyle('var(--brand)')} onClick={() => (isProposal ? proposal.startEdit(f.record) : openReport(f.record.id))}>{locked ? 'View' : 'Edit'}</button>
                      <button type="button" style={btnStyle('var(--status-ok)')} disabled={busy || proposal.busy}
                        onClick={() => (isProposal ? proposal.exportDocx(f.record.id, f.record.title) : exportReport(f.record))}>Export .docx</button>
                      <WriteButton record={f.record} style={btnStyle('var(--danger)')} onClick={() => (isProposal ? proposal.remove(f.record) : removeReport(f.record))}>Delete</WriteButton>
                      {locked && <div style={hintStyle}>{f.record.read_only_reason}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function FormsTab({ coreApi, selection }) {
  const { api } = coreApi;
  const scope = pageScope(selection);
  const [reportOpen, setReportOpen] = usePageState(
    coreApi, `report.${scope}.editing`, null, v => v === null || v === 'new' || typeof v === 'number'
  );
  const [reports, setReports] = useState(null);
  const [reportsError, setReportsError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = () => api.get('/cryoem/session-reports')
    .then(res => { setReports(res.data); setReportsError(''); })
    .catch(err => { setReports([]); setReportsError(err.response?.data?.error || err.message); });
  // listed again each time the list is shown
  useEffect(() => {
    if (reportOpen === null) load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, reportOpen]);

  if (reportOpen !== null) {
    return <SessionReportEditor coreApi={coreApi} selection={selection} editing={reportOpen} setEditing={setReportOpen} />;
  }

  function removeReport(record) {
    if (!window.confirm(`Delete the session report "${record.shown_title}" with its pictures?`)) return;
    api.delete(`/cryoem/session-reports/${record.id}`)
      .then(res => { refreshTabs(selection); return load().then(() => setReportsError(res.data.project_item_warning || '')); })
      .catch(err => setReportsError(err.response?.data?.error || err.message));
  }

  function exportReport(record) {
    setBusy(true);
    api.get(`/cryoem/session-reports/${record.id}/export`, { responseType: 'blob' })
      .then(res => downloadBlob(res.data, `${(record.bag_session || 'session').replace(/[^A-Za-z0-9._-]+/g, '_')}_session_report.docx`))
      .catch(err => setReportsError(err.response?.data?.error || err.message))
      .finally(() => setBusy(false));
  }

  return (
    <ProposalTab coreApi={coreApi} selection={selection} list={proposal => (
      <FormsList coreApi={coreApi} selection={selection} proposals={proposal.proposals} reports={reports} reportsError={reportsError}
        proposal={proposal} openReport={setReportOpen} newReport={() => setReportOpen('new')}
        removeReport={removeReport} exportReport={exportReport} busy={busy} />
    )} />
  );
}

export default FormsTab;
