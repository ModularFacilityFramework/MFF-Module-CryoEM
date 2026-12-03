// Projects on the module's pages ("Projects" in docs/MFF-Core_module-core-api.md).
// Core's coreApi.ui.ProjectTabs sits at the top of the module page
// (components/Dashboard.js). The Sample and Proposal pages show the records of
// the selected project, and a new record goes into that project. The backend
// decides what the user may do and sends it with every record: can_write,
// read_only_reason, project_label and in_template (backend/utils/projects.js).
// The tabs and the greyed forms are only a screen aid.
import React, { useEffect } from 'react';
import { usePageState } from './usePageState';

const hintStyle = { fontSize: '11px', color: 'var(--ink-muted)', margin: '4px 0' };
const noteStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', border: '1px solid var(--status-warn)', borderRadius: '4px', padding: '8px 12px', margin: '10px 0' };
const infoStyle = { fontSize: '12px', color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', border: '1px solid var(--info)', borderRadius: '4px', padding: '8px 12px', margin: '0 0 12px' };
const moveButtonStyle = { padding: '5px 10px', color: 'var(--on-chrome)', border: 'none', borderRadius: '4px', cursor: 'pointer', fontSize: '12px', backgroundColor: 'var(--ink-muted)' };

// What the pages get from a core without the project tabs (older than v0.1.227)
export const NO_PROJECT_TABS = { ready: true, available: false, projectId: null, project: null, isTemplate: false, canCreate: false };

// A record saved before projects existed: it is in the Project template, or has
// no project yet.
export function isOldRecord(record) {
  return !!record && (!!record.in_template || record.project_id === null || record.project_id === undefined);
}

export function isReadOnly(record) {
  return !!record && record.can_write === false;
}

// Whether a record is listed under the selected project tab. The Project
// template tab shows the records from before projects.
export function inSelectedProject(record, selection) {
  if (!selection.available) return true; // no projects here: show what the server sent
  if (selection.isTemplate) return isOldRecord(record);
  if (selection.projectId === null || selection.projectId === undefined) return record.project_id === null;
  return !record.in_template && Number(record.project_id) === Number(selection.projectId);
}

// The open record and the unsaved draft are kept separately for each project tab.
export function pageScope(selection) {
  return selection.projectId === null || selection.projectId === undefined ? 'none' : `p${selection.projectId}`;
}

// Tells the tabs to count their items again.
export function refreshTabs(selection) {
  if (selection.refresh) selection.refresh();
}

const isEditing = v => v === null || v === 'new' || typeof v === 'number';

// Before the project tabs each page kept one open record and one draft
// (`editingKey` and `draftKey`). This moves them to the tab they belong to the
// first time that tab is shown, so the change loses no unsaved work.
export function useEarlierDraft(coreApi, { editingKey, draftKey, emptyDraft, isDraft, records, selection, editing, setEditing, setDraft }) {
  const [oldEditing, , resetOldEditing] = usePageState(coreApi, editingKey, null, isEditing);
  const [oldDraft, , resetOldDraft] = usePageState(coreApi, draftKey, emptyDraft, isDraft);
  useEffect(() => {
    if (oldEditing === null || editing !== null || !records) return;
    let belongsHere;
    if (oldEditing === 'new') {
      belongsHere = oldDraft.project_id ? Number(oldDraft.project_id) === Number(selection.projectId) : !!selection.canCreate;
    } else {
      const record = records.find(r => r.id === oldEditing);
      belongsHere = !!record && inSelectedProject(record, selection);
      if (!record) { resetOldEditing(); resetOldDraft(); }
    }
    if (!belongsHere) return;
    // the old draft's project said where the record was, not where to move it
    setDraft({ ...oldDraft, project_id: '' });
    setEditing(oldEditing);
    resetOldEditing();
    resetOldDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [oldEditing, oldDraft, editing, records, selection.projectId, selection.canCreate]);
}

// Greys the controls inside, with core's reason, unless something can be
// created in the selected project.
export function CreateTask({ coreApi, selection, children }) {
  const ProjectTask = coreApi.ui && coreApi.ui.ProjectTask;
  return ProjectTask ? <ProjectTask selection={selection}>{children}</ProjectTask> : null;
}

// Where a new record will be saved.
export function NewRecordProject({ selection }) {
  const project = selection.project;
  if (!project) return null;
  return <div style={hintStyle}>It will be saved in {[project.number, project.title].filter(Boolean).join(' ')}.</div>;
}

// Moving a saved record to another project: a one-off choice, made with core's
// picker. `value` is the chosen new project ('' keeps the record where it is)
// and `open` whether the choice is showing; both are part of the form draft.
// A read-only record gets nothing.
export function MoveField({ coreApi, record, selection, value, open, onChange, rememberAs }) {
  if (!record || isReadOnly(record)) return null;
  const ProjectPicker = coreApi.ui && coreApi.ui.ProjectPicker;
  const target = value && Number(value) !== Number(record.project_id) ? Number(value) : null;
  return (
    <div style={{ marginTop: '10px' }}>
      {!inSelectedProject(record, selection) && <div style={noteStyle}>This record is now in {record.project_label || 'another project'}.</div>}
      {isOldRecord(record) && <div style={hintStyle}>Made before projects.</div>}
      {ProjectPicker && (
        <button type="button" style={moveButtonStyle} aria-expanded={!!open}
          onClick={() => onChange({ project_id: '', moving: !open })}>
          {open ? 'Do not move' : 'Move to another project…'}
        </button>
      )}
      {open && ProjectPicker && (
        <div>
          <div style={hintStyle}>Pick the project, then save.</div>
          {/* only the new choice is passed: with requireWrite the picker would drop any other shown project */}
          <ProjectPicker mode="single" requireWrite rememberAs={rememberAs} value={target}
            onChange={id => onChange({ project_id: id ? Number(id) : '', moving: true })} />
        </div>
      )}
    </div>
  );
}

export function movedMessage(saved) {
  return `Moved to ${saved.project_label || 'the chosen project'}. It is listed under that project's tab.`;
}

export function InfoNote({ text }) {
  return text ? <div style={infoStyle} role="status">{text}</div> : null;
}

export function ReadOnlyNote({ record }) {
  if (!isReadOnly(record)) return null;
  return <div style={noteStyle} role="status">Read-only: {record.read_only_reason || 'you cannot change this record.'}</div>;
}

export function WarningNote({ text }) {
  return text ? <div style={noteStyle} role="alert">{text}</div> : null;
}

// A button that is greyed out, with the reason, when the record is read-only.
export function WriteButton({ record, style, onClick, disabled, children }) {
  const locked = isReadOnly(record);
  return (
    <button type="button" onClick={onClick} disabled={locked || disabled}
      title={locked ? record.read_only_reason || 'Read-only' : undefined}
      style={locked ? { ...style, backgroundColor: 'var(--ink-muted)', cursor: 'not-allowed' } : style}>
      {children}
    </button>
  );
}
