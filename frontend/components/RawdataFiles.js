// A table of files, and the page buttons of a listing the server pages.
import React from 'react';
import { SortTh } from '../tableSort';
import { formatBytes, formatNumber, formatWhen, styles } from '../cryosparcFormat';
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
    <SortTh key={key} coreApi={coreApi} table={table} column={key} label={label} style={styles.th}>{label}</SortTh>
  );
  return (
    <div style={styles.scroll}>
      <table style={styles.table} data-files="">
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
              <td style={{ ...styles.td, overflowWrap: 'anywhere' }}>
                {f.name}
                {f.goneSince ? <span style={{ color: 'var(--danger)' }}> · gone since {formatWhen(f.goneSince)}</span> : null}
              </td>
              {extra.map(c => <td key={c.key} style={{ ...styles.td, overflowWrap: 'anywhere' }}>{c.cell(f)}</td>)}
              <td style={styles.td}>{kindLabel(kinds, f.kind)}</td>
              <td style={styles.number}>{formatBytes(f.size)}</td>
              <td style={{ ...styles.td, whiteSpace: 'nowrap' }}>{formatWhen(f.mtime)}</td>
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
    <div style={{ ...styles.toolbar, marginTop: '8px' }}>
      <button type="button" style={styles.smallButton} disabled={!offset} onClick={() => onGo(0)}>First</button>
      <button type="button" style={styles.smallButton} disabled={!offset}
        onClick={() => onGo(Math.max(0, offset - size))}>Previous</button>
      <span>{formatNumber(Math.min(offset + 1, total))}–{formatNumber(end)} of {capped ? 'more than ' : ''}{formatNumber(total)}</span>
      <button type="button" style={styles.smallButton} disabled={offset + size >= total && !capped}
        onClick={() => onGo(offset + size)}>Next</button>
    </div>
  );
}

export default FileTable;
