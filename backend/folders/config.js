// Settings of "Add folder" (both the cryoSPARC and the Raw data tab) and of the
// disc rules they share, from the module's configuration in core's one .env.
const { readConfig, pathList } = require('../cryosparc/config');

function readFolderConfig(coreApi) {
  let raw = {};
  try {
    raw = (coreApi.getModuleConfig && coreApi.getModuleConfig()) || {};
  } catch (e) {
    raw = {};
  }
  const base = readConfig(coreApi);
  const bad = [];
  const places = pathList(raw.FOLDER_PLACES, bad);
  const problems = bad.map(entry => `Not a usable folder path in FOLDER_PLACES: ${entry}`);
  // a bad exclusion must not silently open up what it was meant to protect
  const unsafe = base.unsafe || bad.length > 0;
  if (base.unsafe) problems.push('A folder path in the cryoSPARC settings cannot be read, so no folder is looked at.');
  return { places: unsafe ? [] : places, exclude: base.exclude, unsafe, problems };
}

module.exports = { readFolderConfig };
