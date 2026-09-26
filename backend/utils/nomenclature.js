// Computes a sample's composition summary and oligomeric nomenclature live
// from its components - never stored, so it can't go stale as components
// are added/edited/removed. See backend/db/schema.sql's comment on
// cryoem_samples for why.
//
// stoichiometryCode follows the PDB/EMDB convention for describing
// biological assemblies: one letter per distinct component, assigned in the
// order components were added (sort_order), with its copy count as a
// subscript - e.g. human hemoglobin (2x alpha chain + 2x beta chain) is
// "A2B2". term follows the standard homo-/hetero- + Latin-count-+-"mer"
// naming (homodimer, heterotrimer, ...): "homo-" when every copy is of the
// same single component, "hetero-" when there's more than one distinct
// component, counting total copies across all components.
const TYPE_LABELS = { dna: 'DNA', rna: 'RNA', protein: 'Protein' };

const COUNT_PREFIXES = [
  null, 'mono', 'di', 'tri', 'tetra', 'penta', 'hexa', 'hepta', 'octa', 'nona', 'deca',
  'undeca', 'dodeca'
];

function countTerm(n) {
  return COUNT_PREFIXES[n] || `${n}-`;
}

function computeNomenclature(components) {
  const ordered = [...components].sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0));

  const typesPresent = [...new Set(ordered.map(c => c.component_type))];
  const compositionSummary = typesPresent.length
    ? typesPresent.map(t => TYPE_LABELS[t] || t).join(' + ')
    : 'No components yet';

  if (ordered.length === 0) {
    return { compositionSummary, stoichiometryCode: null, term: null };
  }

  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const stoichiometryCode = ordered
    .map((c, i) => `${letters[i] || `#${i + 1}`}${c.copies || 1}`)
    .join('');

  const totalCopies = ordered.reduce((sum, c) => sum + (c.copies || 1), 0);
  const distinctComponents = ordered.length;
  const prefix = distinctComponents <= 1 ? 'homo' : 'hetero';
  const term = totalCopies === 1
    ? 'Monomer'
    : `${prefix}${countTerm(totalCopies)}mer`.replace(/^./, c => c.toUpperCase());

  return { compositionSummary, stoichiometryCode, term };
}

module.exports = { computeNomenclature };
