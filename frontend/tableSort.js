// Natural table sorting - every table in this module goes through here:
//   const table = useTableSort(coreApi, rows, columns, 'cryoem.page.table');
//   <SortTh coreApi={coreApi} table={table} column="name" style={thStyle}>Name</SortTh>
//   table.rows.map(...)
// The sorting itself is core's (coreApi.useSortedRows + coreApi.ui.SortHeader,
// core v0.1.223+; see "Sortable tables" in
// docs/MFF-Core_module-core-api.md): two buttons per column, natural order,
// empty values last, the choice saved per user. On an older core the tables
// still show, in the order the rows arrive, without sort buttons.
import React from 'react';

// Call at the top level of a component, before any early return. `columns` maps
// a column name to { value: row => rawValue, type }. Which branch runs depends
// only on the core version, so the hook order never changes between renders.
export function useTableSort(coreApi, rows, columns, rememberAs) {
  if (coreApi.useSortedRows) {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    return coreApi.useSortedRows(rows, columns, { rememberAs, defaultSort: null });
  }
  return { rows };
}

export function SortTh({ coreApi, table, column, label, style, children }) {
  const SortHeader = coreApi.ui && coreApi.ui.SortHeader;
  if (!SortHeader || !coreApi.useSortedRows) return <th style={style}>{children}</th>;
  return <SortHeader table={table} column={column} label={label} style={style}>{children}</SortHeader>;
}
