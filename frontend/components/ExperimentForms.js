// The Forms sub-tab of an experiment, shown where its facility uses the eBIC
// forms: the visit's session report and each sample's proposal. They are the
// same forms as on the Forms page (in their projects); one is opened here in its
// own editor.
import React, { useEffect, useState } from 'react';
import ProposalTab, { STATUSES } from './ProposalTab';
import SessionReportEditor from './SessionReportEditor';
import { downloadBlob } from '../download';
import { useListSearch, hasWords } from '../listSearch';
import { DECISIONS, wordOf, messageOf } from '../experimentFormat';

const statusOf = value => wordOf(STATUSES, value);
const COLUMNS = {
  name: { value: l => l.name, type: 'text' },
  decision: { value: l => wordOf(DECISIONS, l.decision), type: 'text' },
  form: { value: l => (l.proposal ? l.proposal.title : ''), type: 'text' },
  status: { value: l => (l.proposal ? statusOf(l.proposal.status) : ''), type: 'text' },
  project: { value: l => (l.proposal ? l.proposal.project_label : ''), type: 'text' }
};
const HEADS = [['name', 'Sample'], ['decision', 'Decision'], ['form', 'Sample proposal'], ['status', 'Status'], ['project', 'Project']];
const isOpen = v => v === null || (typeof v === 'object' && ['report', 'proposal'].includes(v.type) && Number.isInteger(v.id));
const safeName = text => String(text || 'form').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'form';

// what the editors need of a project: the one the form is in
const selectionOf = form => ({
  ready: true, available: true, projectId: form.project_id, project: { id: form.project_id, number: form.project_label },
  isTemplate: !!form.in_template, canCreate: false, reason: ''
});

function ExperimentForms({ coreApi, data, canManage, onChanged, onReload }) {
  const { experiment, facility, lines, forms } = data;
  const base = `/cryoem/experiments/${experiment.id}`;
  const [open, setOpen] = coreApi.usePageState(`cryoem.experiments.openForm.${experiment.id}`, null, isOpen);
  const [choices, setChoices] = useState(null);
  const [project, setProject] = useState(null);
  const [error, setError] = useState('');
  const [warning, setWarning] = useState('');
  const [busy, setBusy] = useState(false);
  const mayMake = canManage && forms.may_make;
  const { ProjectPicker } = coreApi.ui;
  const { words, box } = useListSearch(coreApi, `cryoem.experiments.formSearch.${experiment.id}`, 'Search sample, proposal…', 'Search the samples');
  const shownLines = lines.filter(l => hasWords(words, l.name, wordOf(DECISIONS, l.decision), l.proposal ? `${l.proposal.title} ${statusOf(l.proposal.status)} ${l.proposal.project_label}` : ''));
  const table = coreApi.useSortedRows(shownLines, COLUMNS, { rememberAs: 'cryoem.experiments.forms', defaultSort: null });

  useEffect(() => {
    if (!mayMake || open) return;
    coreApi.api.get(`${base}/form-choices`).then(res => setChoices(res.data)).catch(err => setError(messageOf(err)));
  }, [coreApi.api, base, mayMake, open, data]);

  // a form of this experiment that the person may still open
  const linked = open && (open.type === 'report'
    ? forms.report
    : (lines.map(l => l.proposal).find(p => p && p.id === open.id) || null));
  const shownForm = linked && linked.id === open.id && linked.can_open ? linked : null;
  const back = () => { setOpen(null); onReload(); };

  const act = sent => {
    setError('');
    setWarning('');
    setBusy(true);
    return sent
      .then(res => { setWarning(res.data.project_item_warning || ''); onChanged(res.data); })
      .catch(err => setError(messageOf(err)))
      .finally(() => setBusy(false));
  };
  const exportForm = (path, name) => {
    setError('');
    coreApi.api.get(path, { responseType: 'blob' })
      .then(res => downloadBlob(res.data, name))
      .catch(err => setError(messageOf(err)));
  };
  // the chosen project is only for a sample that has none to put it in
  const makeProposal = line => act(coreApi.api.post(`${base}/lines/${line.id}/proposal`, !line.own_project && project ? { project_id: project } : {}));
  const attachProposal = (line, id) => act(coreApi.api.put(`${base}/lines/${line.id}/proposal`, { proposal_id: id }));
  const attachReport = id => act(coreApi.api.put(`${base}/report`, { report_id: id }));
  const button = (label, onClick, disabled) => (
    <button type="button" className="mff-btn mff-btn-small" style={{ marginRight: '4px' }} disabled={disabled || busy} onClick={onClick}>{label}</button>
  );

  const showReport = (facility && facility.uses_report) || forms.report;
  const showProposals = (facility && facility.uses_proposal) || lines.some(l => l.proposal);
  const report = forms.report;

  return (
    <div>
      {error && <div className="mff-error" role="alert">{error}</div>}
      {warning && <div className="mff-warning">{warning}</div>}
      {canManage && !forms.may_make && (
        <div className="mff-note">{forms.may_open ? 'Making forms needs write access to Forms.' : 'Making and opening forms needs the Forms right.'}</div>
      )}
      {mayMake && (
        <div className="mff-toolbar">
          <span>Project for new forms:</span>
          <ProjectPicker mode="single" requireWrite rememberAs="cryoem.experiments.formProject" value={project}
            onChange={id => setProject(id ? Number(id) : null)} />
          <span className="mff-hint">Used for the report. A new proposal goes into its sample&apos;s own project; this one is used if you cannot write there.</span>
        </div>
      )}

      {showReport && (
        <div className="mff-box">
          <h4 className="mff-box-title">eBIC session report</h4>
          {report ? (
            <div className="mff-toolbar">
              <span>
                {report.can_open ? <strong>{report.title}</strong> : 'A session report (not yours to open)'}
                {' · '}{statusOf(report.status)}{report.project_label ? ` · ${report.project_label}` : ''}
              </span>
              <span style={{ flex: 1 }} />
              {report.can_open && button(report.can_write ? 'Open' : 'View', () => setOpen({ type: 'report', id: report.id }))}
              {report.can_open && button('Export .docx', () => exportForm(`/cryoem/session-reports/${report.id}/export`, `${safeName(experiment.visit)}_session_report.docx`))}
              {canManage && button('Detach', () => attachReport(null))}
            </div>
          ) : (
            <div className="mff-toolbar">
              {mayMake ? (
                <>
                  {button('New report from this experiment', () => act(coreApi.api.post(`${base}/report`, { project_id: project })), !project)}
                  {!project && <span className="mff-hint">Choose the project for it above.</span>}
                  <select className="mff-input" value="" aria-label="Attach an existing session report" disabled={busy}
                    onChange={e => { if (e.target.value) attachReport(Number(e.target.value)); }}>
                    <option value="">Attach an existing report…</option>
                    {((choices && choices.reports) || []).map(r => <option key={r.id} value={r.id}>{r.title} · {r.project_label}</option>)}
                  </select>
                </>
              ) : <span className="mff-hint">No session report yet.</span>}
            </div>
          )}
        </div>
      )}

      {showProposals && (
        <div className="mff-box">
          <h4 className="mff-box-title">eBIC sample proposals</h4>
          {lines.length > 0 && <div className="mff-toolbar">{box}</div>}
          {!lines.length ? <div className="mff-hint">Add samples first, on the Samples sub-tab.</div> : !table.rows.length ? <div className="mff-hint">No sample matches the search.</div> : (
            <div className="mff-table-wrap">
              <table className="mff-table">
                <thead>
                  <tr>
                    {HEADS.map(([column, label]) => <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>)}
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map(line => {
                    const p = line.proposal;
                    return (
                      <tr key={line.id}>
                        <td>{line.name}</td>
                        <td>{wordOf(DECISIONS, line.decision)}</td>
                        <td>{p ? (p.can_open ? p.title : 'A proposal (not yours to open)') : 'None'}</td>
                        <td>{p ? statusOf(p.status) : ''}</td>
                        <td>{p ? p.project_label : ''}</td>
                        <td>
                          {p && p.can_open && button(p.can_write ? 'Open' : 'View', () => setOpen({ type: 'proposal', id: p.id }))}
                          {p && p.can_open && button('Export .docx', () => exportForm(`/cryoem/proposals/${p.id}/export`, `BAG_time_request_${safeName(p.title)}.docx`))}
                          {p && canManage && button('Detach', () => attachProposal(line, null))}
                          {!p && mayMake && button('New from sample', () => makeProposal(line), !line.can_see)}
                          {!p && mayMake && (
                            <select className="mff-input" value="" aria-label={`Attach an existing proposal to ${line.name}`} disabled={busy}
                              onChange={e => { if (e.target.value) attachProposal(line, Number(e.target.value)); }}>
                              <option value="">Attach…</option>
                              {((choices && choices.proposals) || []).map(c => <option key={c.id} value={c.id}>{c.title} · {c.project_label}</option>)}
                            </select>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      {shownForm && (open.type === 'report' ? (
        <SessionReportEditor coreApi={coreApi} selection={selectionOf(shownForm)} editing={shownForm.id} setEditing={back}
          stateScope={`experiment.${experiment.id}`} />
      ) : (
        <ProposalTab coreApi={coreApi} selection={selectionOf(shownForm)} only={shownForm.id} onClose={back}
          stateScope={`experiment.${experiment.id}.${shownForm.id}`} list={() => null} />
      ))}
    </div>
  );
}

export default ExperimentForms;
