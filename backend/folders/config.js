// Settings of "Add folder" (both the cryoSPARC and the Raw data tab) and of the
// disc rules they share, from the module's configuration in core's one .env.
const { readConfig, pathList, settingIn, NO_PLACES } = require('../cryosparc/config');

function readFolderConfig(coreApi) {
  let raw = {};
  try {
    raw = (coreApi.getModuleConfig && coreApi.getModuleConfig()) || {};
  } catch (e) {
    raw = {};
  }
  const base = readConfig(coreApi);
  const bad = [];
  const places = pathList(raw.FOLDER_PLACES, bad, 'FOLDER_PLACES');
  const problems = bad.map(({ key, entry }) => `Not a usable folder path in ${settingIn(key)}: "${entry}". ` +
    "Until it is corrected and MFF's backend restarted, nothing can be added or looked at.");
  // a bad exclusion must not silently open up what it was meant to protect
  const unsafe = base.unsafe || bad.length > 0;
  // which setting it is, since the Raw data tab shows only these
  if (base.unsafe) problems.push(...base.badPaths);
  if (!places.length && !problems.length) problems.push(NO_PLACES);
  return { places: unsafe ? [] : places, exclude: base.exclude, unsafe, problems };
}

module.exports = { readFolderConfig };
