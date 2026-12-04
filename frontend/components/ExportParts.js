// Parts the export pop-up is made of.
import React from 'react';
import { SortTh } from '../tableSort';
import { formatWhen, styles } from '../cryosparcFormat';
import { datesInText } from '../dates';
import { Help } from '../help';

const sectionButton = {
  border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontSize: '13px', fontWeight: 'bold'
};

//   help   a "?" or a tip beside the title (../help.js)
export function Section({ name, title, folded, toggle, help, children }) {
  const open = !folded.includes(name);
  return (
    <div style={{ ...styles.section, marginBottom: '10px' }} data-section={name}>
      <button type="button" aria-expanded={open} onClick={() => toggle(name)} style={sectionButton}>
        {open ? '▾' : '▸'} {title}
      </button>{' '}
      {help}
      {open && <div style={{ marginTop: '8px' }}>{children}</div>}
    </div>
  );
}

export function Head({ coreApi, table, heads }) {
  return heads.map(([column, label]) => (
    <SortTh key={column} coreApi={coreApi} table={table} column={column} label={label} style={styles.th}>{label}</SortTh>
  ));
}

// the "?" of a part of the export pop-up: a section of the export's help page
export const exportHelp = (coreApi, anchor, label) => (
  <Help coreApi={coreApi} page="cryosparc_export" anchor={anchor} label={label} />
);

export const row = { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' };
export const column = (basis = '170px') => ({ display: 'flex', flexDirection: 'column', gap: '2px', flex: `1 1 ${basis}` });
export const tick = { display: 'flex', gap: '6px', alignItems: 'flex-start' };
export const input = { ...styles.input, fontSize: '12px', width: '100%', boxSizing: 'border-box' };
// a button, looking off when it is off
export const button = off => ({ ...styles.button, ...(off ? { opacity: 0.5, cursor: 'default' } : {}) });

const TONES = {
  good: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-ok) 18%, var(--surface))', borderColor: 'var(--status-ok)' },
  bad: { color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', borderColor: 'var(--danger)' },
  busy: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', borderColor: 'var(--info)' },
  warn: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-warn) 18%, var(--surface))', borderColor: 'color-mix(in srgb, var(--status-warn) 35%, var(--surface))' },
  plain: { color: 'var(--ink)', backgroundColor: 'var(--line)', borderColor: 'var(--line)' }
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
