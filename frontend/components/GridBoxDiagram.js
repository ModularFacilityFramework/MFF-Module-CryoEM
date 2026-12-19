// The grid box drawn from above, so that people can check MFF against the
// physical box. The notch is at the bottom (the way the box is usually kept).
// One row of four slots: 1 is the slot at the notch, 4 the farthest from it.
// Each slot says what is in it: the sample, and clipped or unclipped. (SCAUP
// numbers the boxes differently: MFF's numbering is the right one.)
//
// `box`: { number, sample_name, grids: [{ position, clipped, note }] }. Colours
// come from core's variables.
import React from 'react';

const POSITIONS = [1, 2, 3, 4];
const clippedWord = clipped => (clipped === true ? 'Clipped' : clipped === false ? 'Unclipped' : 'Not said');
const shorten = (text, max) => (String(text || '').length > max ? `${String(text).slice(0, max - 1)}…` : String(text || ''));

function describe(box, grids) {
  const slots = POSITIONS.map(p => `${p}: ${clippedWord((grids.find(g => g.position === p) || {}).clipped).toLowerCase()}`).join(', ');
  return `Grid box ${box.number || ''}${box.sample_name ? `, ${box.sample_name}` : ''}. Notch at the bottom, position 1 at the notch. ${slots}.`;
}

function GridBoxDiagram({ box, small }) {
  const grids = box.grids || [];
  const gridAt = p => grids.find(g => Number(g.position) === p) || {};
  const fill = clipped => (clipped === true ? 'color-mix(in srgb, var(--brand) 18%, var(--surface))' : 'var(--surface)');

  if (small) {
    // four squares in a column, 1 at the bottom by the notch
    const size = 14;
    const gap = 3;
    const height = 4 * size + 3 * gap + 18;
    return (
      <svg role="img" aria-label={describe(box, grids)} width="34" height={height * 0.9} viewBox={`0 0 34 ${height}`} style={{ display: 'block' }}>
        <title>{describe(box, grids)}</title>
        <rect x="1" y="1" width="32" height={height - 9} rx="4" fill="var(--surface-alt)" stroke="var(--line)" />
        <path d={`M12 ${height - 8} a5 5 0 0 0 10 0`} fill="var(--surface)" stroke="var(--line)" />
        {POSITIONS.map(p => {
          const y = height - 14 - p * size - (p - 1) * gap;
          const g = gridAt(p);
          return (
            <g key={p}>
              <rect x="6" y={y} width="22" height={size} rx="2" fill={fill(g.clipped)} stroke="var(--ink-muted)" />
              <text x="17" y={y + size - 3} textAnchor="middle" fontSize="9" fill="var(--ink)">{p}</text>
            </g>
          );
        })}
      </svg>
    );
  }

  const slotH = 58;
  const gap = 8;
  const top = 18;
  const bottom = top + 4 * slotH + 3 * gap;
  const boxBottom = bottom + 14;
  const total = boxBottom + 34;
  return (
    <svg role="img" aria-label={describe(box, grids)} width="270" height={total} viewBox={`0 0 270 ${total}`} style={{ display: 'block', maxWidth: '100%' }}>
      <title>{describe(box, grids)}</title>
      <rect x="10" y="4" width="250" height={boxBottom - 4} rx="10" fill="var(--surface-alt)" stroke="var(--line)" strokeWidth="2" />
      {/* the notch, in the middle of the bottom edge */}
      <path d={`M115 ${boxBottom} a20 14 0 0 0 40 0`} fill="var(--surface)" stroke="var(--line)" strokeWidth="2" />
      <text x="135" y={boxBottom + 28} textAnchor="middle" fontSize="12" fill="var(--ink-muted)">Notch (slot 1 is next to it)</text>
      {POSITIONS.map(p => {
        const y = bottom - p * slotH - (p - 1) * gap;
        const g = gridAt(p);
        return (
          <g key={p}>
            <rect x="24" y={y} width="222" height={slotH} rx="6" fill={fill(g.clipped)} stroke="var(--ink-muted)" />
            <circle cx="46" cy={y + slotH / 2} r="14" fill="var(--surface)" stroke="var(--ink-muted)" />
            <text x="46" y={y + slotH / 2 + 5} textAnchor="middle" fontSize="15" fontWeight="bold" fill="var(--ink)">{p}</text>
            <text x="70" y={y + 21} fontSize="13" fill="var(--ink)">{shorten(box.sample_name, 24) || 'No sample'}</text>
            <text x="70" y={y + 38} fontSize="12" fontWeight="bold" fill={g.clipped === true ? 'var(--brand)' : 'var(--ink-muted)'}>{clippedWord(g.clipped)}</text>
            {g.note && <text x="70" y={y + 52} fontSize="11" fill="var(--ink-muted)">{shorten(g.note, 30)}</text>}
          </g>
        );
      })}
    </svg>
  );
}

export default GridBoxDiagram;
