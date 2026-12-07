// What a dataset's own files say, as values for the rows of a session report's
// data table (reportRows.json). Only what a file states plainly: a row whose
// value would have to be worked out or guessed is left empty (apertures, the
// defocus range, the dose and the flux are not filled). Pure functions.

//   evidence   microscopeEvidence rows ({ source, field, value, unit })
//   dataset    { movies }: the number of movie files recorded
//   known      the facility's microscopes (config), to give an instrument its name
// -> { values: { rowKey: text }, sources: { rowKey: where it was read } }
function fromEvidence(evidence, dataset = {}, known = []) {
  const values = {};
  const sources = {};
  const first = (field, source) => evidence.find(e => e.field === field && (!source || e.source === source));
  const set = (row, value, where) => {
    if (values[row] === undefined && value !== undefined && value !== null && String(value) !== '') {
      values[row] = String(value);
      sources[row] = where;
    }
  };
  const number = (fact, places) => {
    const n = fact ? Number(fact.value) : NaN;
    return Number.isFinite(n) && n > 0 ? String(Number(n.toFixed(places))) : '';
  };
  const xml = 'EPU image XML';

  const model = first('InstrumentModel');
  const id = first('InstrumentID');
  const same = (list, fact) => !!fact && (list || []).some(v => String(v).toLowerCase() === String(fact.value).toLowerCase());
  // by its serial number first: two microscopes of one model share the model's name
  const byId = known.filter(m => same(m.instrumentIds, id));
  const matches = byId.length ? byId : known.filter(m => same(m.instrumentModels, model));
  if (matches.length === 1) {
    set('microscope', matches[0].name, 'the facility\'s list of microscopes');
    if (matches[0].csMm !== null && matches[0].csMm !== undefined) set('cs', `${matches[0].csMm} mm`, 'the facility\'s list of microscopes');
  }

  set('voltage', number(first('AccelerationVoltage', 'epu_movie_xml'), 0), xml);
  set('magnification', number(first('optics/NominalMagnification'), 0), xml);
  const pixel = first('pixelSize', 'movie_header') || first('pixelSize', 'epu_movie_xml');
  set('pixel_size', number(pixel, 3), pixel && pixel.source === 'movie_header' ? 'movie header' : xml);

  const camera = first('detector/CommercialName') || first('custom/DetectorCommercialName') || first('camera/Name') ||
    first('Detector/CameraName') || first('cameraName');
  if (camera) {
    const name = String(camera.value);
    const detector = /falcon\s*-?\s*(4\s*i|iv\s*i)/i.test(name) ? 'F-IVi' : (/\bk3\b/i.test(name) ? 'K3' : name);
    set('detector', detector, camera.source === 'movie_header' ? 'movie header' : xml);
  }
  set('exposure', number(first('camera/ExposureTime'), 2), xml);

  const inserted = first('filter/EnergySelectionSlitInserted');
  if (inserted && /^true$/i.test(String(inserted.value))) {
    const width = number(first('filter/EnergySelectionSlitWidth'), 1);
    if (width) set('slit', `${width} eV`, xml);
    if (values.detector === 'F-IVi') set('filter', 'Selectris', xml);
    if (values.detector === 'K3') set('filter', 'GIF', xml);
  }

  const format = first('format', 'movie_header');
  if (format) set('format', /eer/i.test(format.value) ? 'EER' : (/tif/i.test(format.value) ? 'TIFF' : String(format.value).toUpperCase()), 'movie header');
  const frames = first('numberOfFrames', 'movie_header') || first('frames', 'movie_header');
  set('frames', number(frames, 0), 'movie header');
  if (dataset.movies > 0) set('micrographs', dataset.movies, 'the movie files recorded in Raw data');
  return { values, sources };
}

module.exports = { fromEvidence };
