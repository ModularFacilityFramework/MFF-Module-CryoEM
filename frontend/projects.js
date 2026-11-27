// Projects on the module's pages. A sample or proposal belongs to a project,
// chosen with core's coreApi.ui.ProjectPicker ("Projects" in
// docs/MFF-Core_module-core-api.md). The backend decides what the user may do
// and sends it with every record: can_write, read_only_reason, project_label
// and in_template (backend/utils/projects.js).
import React from 'react';

const labelStyle = { display: 'block', fontSize: '12px', fontWeight: 'bold', marginBottom: '4px', marginTop: '14px' };
const hintStyle = { fontSize: '11px', color: '#999', marginBottom: '4px' };
const noteStyle = { fontSize: '12px', color: '#856404', backgroundColor: '#fff3cd', border: '1px solid #ffc107', borderRadius: '4px', padding: '8px 12px', margin: '10px 0' };

// A record saved before projects existed: it may be saved without a project.
export function isOldRecord(record) {
  return !!record && (!!record.in_template || record.project_id === null || record.project_id === undefined);
}

// The value a form starts with: empty for a record from before projects (empty
// there means "leave it where it is").
export function draftProjectId(record) {
  return isOldRecord(record) ? '' : Number(record.project_id);
}

export function isReadOnly(record) {
  return !!record && record.can_write === false;
}

export function projectText(record) {
  return record.project_label || (record.in_template ? 'Project template' : '');
}

// What each project column sorts by
export const projectColumn = { value: projectText, type: 'text' };

// `rememberAs` names the page-state key for the picker's tab and search; the
// chosen project itself is part of the form draft (`value`, always passed, so a
// project the picker remembers never replaces it). A read-only record gets no
// picker: with requireWrite it would drop that project and clear the draft.
export function ProjectField({ coreApi, value, onChange, record, rememberAs }) {
  if (isReadOnly(record)) {
    return (
      <div>
        <label style={labelStyle}>Project</label>
        <div style={{ fontSize: '13px' }}>{projectText(record) || 'None'}</div>
      </div>
    );
  }
  const ProjectPicker = coreApi.ui && coreApi.ui.ProjectPicker;
  return (
    <div>
      <label style={labelStyle}>Project</label>
      {record && !isOldRecord(record) && record.project_label && (
        <div style={hintStyle}>Saved in {record.project_label}.</div>
      )}
      {isOldRecord(record) && (
        <div style={hintStyle}>
          {record.in_template ? 'Made before projects: it is in the Project template.' : 'Made before projects: it has no project yet.'}
          {' '}Pick a project to move it, or leave this empty to keep it where it is.
        </div>
      )}
      {ProjectPicker
        ? <ProjectPicker mode="single" requireWrite rememberAs={rememberAs} value={value || null} onChange={id => onChange(id ? Number(id) : '')} />
        : <div style={noteStyle}>Choosing a project needs a newer MFF-core (v0.1.218 or later).</div>}
    </div>
  );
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
      style={locked ? { ...style, backgroundColor: '#adb5bd', cursor: 'not-allowed' } : style}>
      {children}
    </button>
  );
}
