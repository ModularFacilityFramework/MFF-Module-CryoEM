// A table of files, and the page buttons of a listing the server pages.
import React from 'react';
import { formatBytes, formatNumber } from '../cryosparcFormat';
import { kindLabel } from '../rawdataFormat';

export const fileColumns = kinds => ({
  name: { value: f => f.name, type: 'text' },
  kind: { value: f => kindLabel(kinds, f.kind), type: 'text' },
  size: { value: f => f.size, type: 'number' },
  changed: { value: f => f.mtime, type: 'date' },
  dataset: { value: f => f.datasetName, type: 'text' },
  folder: { value: f => f.folder, type: 'text' }
});

//   extra   more columns, between the name and the kind: [{ key, label, cell }]
function FileTable({ coreApi, table, kinds, files, extra = [] }) {
  const head = (key, label) => (
    <coreApi.ui.SortHeader key={key} table={table} column={key} label={label}>{label}</coreApi.ui.SortHeader>
  );
  return (
    <div className="mff-table-wrap">
      <table className="mff-table" data-files="">
        <thead>
          <tr>
            {head('name', 'File')}
            {extra.map(c => head(c.key, c.label))}
            {head('kind', 'Kind (guess)')}
            {head('size', 'Size')}
            {head('changed', 'Date changed')}
          </tr>
        </thead>
        <tbody>
          {files.map(f => (
            <tr key={`${f.dirId || ''}/${f.name}`} style={f.goneSince ? { color: 'var(--ink-muted)' } : undefined}>
              <td style={{ overflowWrap: 'anywhere' }}>
                {f.name}
                {f.goneSince ? <span style={{ color: 'var(--danger)' }}> · gone since {coreApi.dates.formatDateTime(f.goneSince)}</span> : null}
              </td>
              {extra.map(c => <td key={c.key} style={{ overflowWrap: 'anywhere' }}>{c.cell(f)}</td>)}
              <td>{kindLabel(kinds, f.kind)}</td>
              <td className="mff-num">{formatBytes(f.size)}</td>
              <td style={{ whiteSpace: 'nowrap' }}>{coreApi.dates.formatDateTime(f.mtime)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Pager({ offset, size, total, capped, onGo }) {
  if (total <= size && !offset) return null;
  const end = Math.min(offset + size, total);
  return (
    <div className="mff-toolbar" style={{ marginTop: '8px' }}>
      <button type="button" className="mff-btn mff-btn-small" disabled={!offset} onClick={() => onGo(0)}>First</button>
      <button type="button" className="mff-btn mff-btn-small" disabled={!offset}
        onClick={() => onGo(Math.max(0, offset - size))}>Previous</button>
      <span>{formatNumber(Math.min(offset + 1, total))}–{formatNumber(end)} of {capped ? 'more than ' : ''}{formatNumber(total)}</span>
      <button type="button" className="mff-btn mff-btn-small" disabled={offset + size >= total && !capped}
        onClick={() => onGo(offset + size)}>Next</button>
    </div>
  );
}

export default FileTable;
