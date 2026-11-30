// Parts the export pop-up is made of.
import React from 'react';
import { SortTh } from '../tableSort';
import { formatWhen, styles } from '../cryosparcFormat';
import { datesInText } from '../dates';

const sectionButton = {
  border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold'
};

export function Section({ name, title, folded, toggle, children }) {
  const open = !folded.includes(name);
  return (
    <div style={{ ...styles.section, marginBottom: '10px' }} data-section={name}>
      <button type="button" aria-expanded={open} onClick={() => toggle(name)} style={sectionButton}>
        {open ? '▾' : '▸'} {title}
      </button>
      {open && <div style={{ marginTop: '8px' }}>{children}</div>}
    </div>
  );
}

export function Head({ coreApi, table, heads }) {
  return heads.map(([column, label]) => (
    <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
  ));
}

export const row = { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' };
export const column = (basis = '170px') => ({ display: 'flex', flexDirection: 'column', gap: '2px', flex: `1 1 ${basis}` });
export const tick = { display: 'flex', gap: '6px', alignItems: 'flex-start' };
export const input = { ...styles.input, fontSize: '12px', width: '100%', boxSizing: 'border-box' };
// a button, looking off when it is off
export const button = off => ({ ...styles.button, ...(off ? { opacity: 0.5, cursor: 'default' } : {}) });

const TONES = {
  good: { color: '#155724', backgroundColor: '#d4edda', borderColor: '#c3e6cb' },
  bad: { color: '#721c24', backgroundColor: '#f8d7da', borderColor: '#f5c6cb' },
  busy: { color: '#0c5460', backgroundColor: '#d1ecf1', borderColor: '#bee5eb' },
  warn: { color: '#856404', backgroundColor: '#fff3cd', borderColor: '#ffe8a1' },
  plain: { color: '#383d41', backgroundColor: '#e2e3e5', borderColor: '#d6d8db' }
};

export function Badge({ state }) {
  return (
    <span data-export-state={state.key} style={{
      display: 'inline-block', padding: '1px 8px', borderRadius: '10px', fontSize: '11px', border: '1px solid',
      ...(TONES[state.tone] || TONES.plain)
    }}>
      {state.label}
    </span>
  );
}

export { formatWhen, datesInText, styles };
