// The picture of a grid box: core's drawing (coreApi.ui.GridBoxDiagram), the real
// NanoSoft Hybrid Grid Box with its round notch, the 2 autogrid pockets (clipped
// grids), the 4 diamond pockets (unclipped grids) and the positions counted from
// the notch. This module only says what is in the box; nothing is drawn here.
//
// `box`: { number, colour ("#RRGGBB" or null = grey), sample_name, grids: [{ position, clipped, note }] }.
// A position with "not said" is shown empty. Needs MFF-core 0.1.429.
import React from 'react';

// what core's drawing is given (one place to change if core's names differ)
export function diagramProps(box) {
  const grids = (box.grids || []).filter(g => g.clipped === true || g.clipped === false);
  const label = g => [box.sample_name, g.note].filter(Boolean).join(': ');
  const place = clipped => grids.filter(g => g.clipped === clipped).map(g => ({ position: Number(g.position), label: label(g) }));
  return { boxNumber: box.number || '', colour: box.colour || null, clipped: place(true), unclipped: place(false) };
}

function BoxPicture({ coreApi, box, small }) {
  const Diagram = coreApi.ui.GridBoxDiagram;
  if (!Diagram) return <div className="mff-hint">The picture of the box needs MFF-core 0.1.429.</div>;
  return <Diagram {...diagramProps(box)} size={small ? 'small' : 'normal'} />;
}

export default BoxPicture;
