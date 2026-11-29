// What kind of file it is, guessed from its name, its extension and the folders
// it is in, never from its contents. All the rules are here. Raise RULES_VERSION
// when a rule changes: kinds are then worked out again from the stored names,
// with no new scan. The numbers are stored: add new ones, never reuse them.
const RULES_VERSION = 1;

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
  { code: 0, key: 'other', label: 'Other' }
];
const CODE = Object.fromEntries(KINDS.map(k => [k.key, k.code]));

const set = text => new Set(text.split(' '));
const ARCHIVE = set('gz zip tar tgz bz2 tbz2 xz txz 7z rar zst');
// what a detector or microscope program writes pictures as
const IMAGE = set('tif tiff mrc mrcs dm3 dm4 eer');
const METADATA = set('mdoc xml sxml star json yaml yml dm');
const OVERVIEW = set('jpg jpeg png gif bmp');
const PROCESSING = set('cs map ccp4 pkl npy npz pdb cif mrcc bild ctf rec ali');
const TEXT = set('log txt csv tsv out err pdf doc docx xls xlsx ppt pptx md rtf html htm');
const TILT = set('st rawtlt tlt');
const PROCESSING_FOLDER = new RegExp('^(processing|processed|relion|cryosparc|motioncorr|motioncor2|ctffind|' +
  'extract|import|class2d|class3d|refine3d|postprocess|picking|autopick|topaz|particles)$', 'i');
// "gain" or "defect" as a word of its own, so that "against" is not one
const REFERENCE_NAME = /(^|[^a-z])(gain|defects?)(s|ref|reference|map|norm)?([^a-z]|$)|gainref|countref|superref/;
const MOVIE_NAME = /fractions|frames|movie/;
const TILT_NAME = /tilt[ _-]?series|(^|[ _.-])ts[ _-]?\d+([ _.-]|$)/;

const extensionOf = name => {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

// folders: the names of the folders it is in, from the dataset folder down
function classify(name, folders = [], isLink = false) {
  if (isLink) return CODE.link;
  const lower = String(name).toLowerCase();
  const ext = extensionOf(lower);
  if (ARCHIVE.has(ext)) return CODE.archive;
  if (ext === 'gain') return CODE.reference;
  const image = IMAGE.has(ext);
  const inFolder = test => folders.some(f => test.test(f));
  if ((image || ext === 'txt') && (REFERENCE_NAME.test(lower) || (image && inFolder(/^gains?(ref)?$/i)))) {
    return CODE.reference;
  }
  if (ext === 'eer') return CODE.movie;
  if (image && MOVIE_NAME.test(lower)) return CODE.movie;
  if (TILT.has(ext) || (image && TILT_NAME.test(lower))) return CODE.tilt;
  if (image) {
    if (inFolder(PROCESSING_FOLDER)) return CODE.processing;
    return ext === 'mrcs' ? CODE.processing : CODE.micrograph;
  }
  if (METADATA.has(ext)) return CODE.metadata;
  if (OVERVIEW.has(ext)) return CODE.overview;
  if (PROCESSING.has(ext)) return CODE.processing;
  if (TEXT.has(ext)) return CODE.text;
  return CODE.other;
}

module.exports = { RULES_VERSION, KINDS, CODE, classify, extensionOf };
