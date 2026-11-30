// What can be a gain reference. The records offer the dataset's own; a person
// may also point at one kept outside the dataset, by choosing its folder.
// Pure functions: used by the routes and by the disc worker.
const path = require('path').posix;
const { extensionOf } = require('./pattern');
const { cleanPath } = require('../cryosparc/paths');

const GAIN_EXTENSIONS = ['gain', 'mrc', 'mrcs', 'tif', 'tiff', 'dm4'];
const GAIN_NAME = /gain|countref|superref/i;
const GAIN_FOLDER = /^gains?(ref)?$/i;

// whether a file outside the records is taken for a gain reference. A folder of
// processing results holds many images, so an image's name or its folder must
// say what it is
function looksLikeGain(name, folder) {
  const ext = extensionOf(name);
  if (!GAIN_EXTENSIONS.includes(ext) || /defect/i.test(name)) return false;
  return ext === 'gain' || ext === 'dm4' || GAIN_NAME.test(name) || GAIN_FOLDER.test(path.basename(folder));
}

// why a gain given by its full path cannot be one, or ''
function outsideGainProblem(gain) {
  if (typeof gain !== 'string' || cleanPath(gain) !== gain || Buffer.byteLength(gain) > 2000 || /\p{Cc}|\*|\?|\[/u.test(gain)) {
    return 'The gain reference is not a usable path.';
  }
  return looksLikeGain(path.basename(gain), path.dirname(gain)) ? ''
    : 'That file is not named like a gain reference.';
}

module.exports = { GAIN_EXTENSIONS, looksLikeGain, outsideGainProblem };
