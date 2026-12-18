// Parts the export pop-up is made of.
import React from 'react';
import { datesInText } from '../dates';

//   help   a "?" or a tip beside the title (core's HelpIcon or HelpTip)
export function Section({ name, title, folded, toggle, help, children }) {
  const open = !folded.includes(name);
  return (
    <div className="mff-box" style={{ marginBottom: '10px' }} data-section={name}>
      <button type="button" aria-expanded={open} className="mff-btn mff-btn-link" style={{ fontWeight: 'bold' }} onClick={() => toggle(name)}>
        {open ? '▾' : '▸'} {title}
      </button>{' '}
      {help}
      {open && <div style={{ marginTop: '8px' }}>{children}</div>}
    </div>
  );
}

export function Head({ coreApi, table, heads }) {
  return heads.map(([column, label]) => (
    <coreApi.ui.SortHeader key={column} table={table} column={column} label={label}>{label}</coreApi.ui.SortHeader>
  ));
}

// the "?" of a part of the export pop-up: a section of the export's help page
export const exportHelp = (coreApi, anchor, label) => (
  <coreApi.ui.HelpIcon module="cryoem" page="cryosparc_export" anchor={anchor} label={label} />
);

export const row = { display: 'flex', flexWrap: 'wrap', gap: '10px', alignItems: 'flex-start' };
export const column = (basis = '170px') => ({ display: 'flex', flexDirection: 'column', gap: '2px', flex: `1 1 ${basis}` });
export const tick = { display: 'flex', gap: '6px', alignItems: 'flex-start' };

const CHIPS = { good: 'mff-chip-ok', bad: 'mff-chip-danger', busy: 'mff-chip-info', warn: 'mff-chip-warn', plain: 'mff-chip-muted' };

export function Badge({ state }) {
  return <span className={`mff-chip ${CHIPS[state.tone] || CHIPS.plain}`} data-export-state={state.key}>{state.label}</span>;
}

export { datesInText };
