// User help (core v0.1.303+): the "?" next to a heading and the tip on a field
// or column name. The texts are in MFF-Module-Help-Documentation under docs/help/cryoem/ (pages, and
// tips.md for the tips). An older core has neither component: the label shows
// as it is and the "?" is left out.
import React from 'react';

const MODULE = 'cryoem';

// "?" that opens the help page `page` (at `anchor`) in core's side panel
export function Help({ coreApi, page, anchor, label }) {
  const HelpIcon = coreApi.ui && coreApi.ui.HelpIcon;
  if (!HelpIcon) return null;
  return <HelpIcon module={MODULE} page={page} anchor={anchor} label={label} />;
}

// the tip `tipKey` of the group `tab` in tips.md, on the words it wraps;
// without words, a small "i"
export function Tip({ coreApi, tab, tipKey, anchor, children }) {
  const HelpTip = coreApi.ui && coreApi.ui.HelpTip;
  if (!HelpTip) return children || null;
  return <HelpTip module={MODULE} tab={tab} tipKey={tipKey} anchor={anchor}>{children}</HelpTip>;
}

// a column name with its tip, for SortTh's children; `tips` is { column: tipKey }
export function headTip(coreApi, tab, tips, column, label) {
  const tipKey = tips[column];
  return tipKey ? <Tip coreApi={coreApi} tab={tab} tipKey={tipKey}>{label}</Tip> : label;
}
