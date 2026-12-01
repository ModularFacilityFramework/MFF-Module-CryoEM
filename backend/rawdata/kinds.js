// The kinds of file a scanner records, by the number stored in
// cryoem_rd_files.kind. The scanner guesses the kind from names; the rules are
// part of the table contract (see the module's documentation). The numbers are
// stored: add new ones, never reuse them.
const KINDS = [
  { code: 1, key: 'movie', label: 'Movie' },
  { code: 2, key: 'micrograph', label: 'Micrograph' },
  { code: 3, key: 'reference', label: 'Gain or defect reference' },
  { code: 4, key: 'tilt', label: 'Tilt series' },
  { code: 5, key: 'metadata', label: 'Metadata' },
  { code: 6, key: 'overview', label: 'Overview image' },
  { code: 7, key: 'processing', label: 'Processing file' },
  { code: 8, key: 'text', label: 'Log or text' },
  { code: 9, key: 'archive', label: 'Archive' },
  { code: 10, key: 'link', label: 'Link' },
  { code: 11, key: 'acquisition', label: 'Acquisition values' },
  { code: 0, key: 'other', label: 'Other' }
];

module.exports = { KINDS };
