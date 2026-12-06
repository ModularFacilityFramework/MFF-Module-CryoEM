// The disc part of the export's check, run in the disc worker
// (../cryosparc/worker.js): what the movie pattern matches, the sample's
// cremp_acquisition.json, the headers of three files (one EPU XML, one movie,
// the gain), and the folder a new project would go in. It only ever reads.
// `quick` stops at the first movie: it is how the form is filled in before the
// whole check.
//
// A link is followed only while it stays inside the dataset: the first step out
// of it or into a folder named "excluded" (movies set aside) is refused without
// looking at where it leads.
const fs = require('fs');
const path = require('path').posix;
const { cleanPath, isWithin, isStrictlyWithin } = require('../cryosparc/paths');
const { makeResolver } = require('../cryosparc/resolve');
const { readEpuXml, readEpuInstrument, readEpuSession, readAcquisition, readEerXml, readTiff, readMrc } = require('./readers');
const { isLeftOut, patternProblem, segmentRegex, extensionOf } = require('./pattern');
const { looksLikeGain, outsideGainProblem } = require('./gainFiles');
const { linesOf } = require('./documents');

const MAX_HOPS = 40;
const MAX_MATCHES = 200000;
const MAX_XML = 4 * 1024 * 1024;
// about 1.3 kB a collection
const MAX_ACQUISITION = 1024 * 1024;
// where CREMP's copy writes it, under the sample's folder
const ACQUISITION = ['collect', 'reports', 'cremp_acquisition.json'];
const MAX_READ = 2 * 1024 * 1024;
const EXAMPLES = 5;
const MAX_GAINS = 200;
const MAX_ENTRIES = 20000;

const errorText = err => String(err.code || err.message);

// resolve(realFolder, name): where the entry of a folder really leads, without
// leaving the dataset. { why } or { real, isDir, isFile, size, mtime }
function insideDataset(dataset) {
  const seen = new Map();
  function look(file) {
    let entry = seen.get(file);
    if (entry) return entry;
    try {
      const stat = fs.lstatSync(file);
      entry = stat.isSymbolicLink() ? { link: fs.readlinkSync(file) }
        : { isDir: stat.isDirectory(), isFile: stat.isFile(), size: stat.size, mtime: Math.round(stat.mtimeMs) };
    } catch (err) {
      entry = { why: err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'missing' : 'unreadable' };
    }
    if (seen.size < MAX_MATCHES) seen.set(file, entry);
    return entry;
  }
  return function resolve(folder, name) {
    let current = folder;
    let rest = [name];
    let found = { isDir: true, isFile: false };
    let hops = 0;
    while (rest.length) {
      const part = rest.shift();
      if (part === '' || part === '.') continue;
      if (part === '..') {
        if (current === dataset) return { why: 'outside' };
        current = path.dirname(current);
        found = { isDir: true, isFile: false };
        continue;
      }
      const next = path.join(current, part);
      if (isLeftOut(part)) return { why: 'excluded_folder' };
      const entry = look(next);
      if (entry.why) return { why: entry.why };
      if (entry.link !== undefined) {
        hops += 1;
        if (hops > MAX_HOPS) return { why: 'missing' };
        let target = entry.link;
        if (target.startsWith('/')) {
          if (!target.startsWith(`${dataset}/`)) return { why: 'outside', leadsTo: path.normalize(target) };
          current = dataset;
          target = target.slice(dataset.length + 1);
        }
        rest = [...target.split('/'), ...rest];
        continue;
      }
      current = next;
      found = entry;
    }
    return { real: current, isDir: found.isDir, isFile: found.isFile, size: found.size, mtime: found.mtime };
  };
}

// every file the pattern matches, as cryoSPARC's own wildcard would find them;
// no more than `most` of them
function matchPattern(dataset, pattern, resolve, most = MAX_MATCHES) {
  const refused = {};
  const examples = [];
  const refuse = (shown, at) => {
    refused[at.why] = (refused[at.why] || 0) + 1;
    if (examples.length < EXAMPLES) examples.push({ path: shown, why: at.why, leadsTo: at.leadsTo || '' });
  };
  const files = [];
  let capped = false;
  const parts = pattern.split('/');
  let folders = [{ shown: dataset, real: dataset }];
  parts.forEach((part, index) => {
    const last = index === parts.length - 1;
    const wild = part.includes('*');
    const next = [];
    for (const folder of folders) {
      if (capped) break;
      let names = [part];
      if (wild) {
        const wanted = segmentRegex(part);
        try {
          names = fs.readdirSync(folder.real).filter(n => wanted.test(n) && !n.startsWith('.') && !isLeftOut(n)).sort();
        } catch (err) {
          refuse(folder.shown, { why: 'unreadable' });
          continue;
        }
      }
      for (const name of names) {
        const shown = path.join(folder.shown, name);
        const at = resolve(folder.real, name);
        if (at.why) {
          refuse(shown, at);
        } else if (!last) {
          if (at.isDir) next.push({ shown, real: at.real });
          else if (!wild) refuse(shown, { why: 'missing' });
        } else if (!at.isFile) {
          refuse(shown, { why: 'not_a_file' });
        } else if (files.length >= most) {
          capped = true;
          break;
        } else {
          files.push({ shown, real: at.real, size: at.size, mtime: at.mtime });
        }
      }
    }
    folders = next;
  });
  return { files, refused, examples, capped };
}

// act(read, size) on one file, open for reading only
function withFile(file, act) {
  const handle = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(handle);
    if (!stat.isFile()) throw new Error('not a file');
    const read = (offset, length) => {
      if (offset < 0 || length < 0 || length > MAX_READ || offset >= stat.size) throw new Error('a damaged file');
      const buffer = Buffer.alloc(length);
      const got = fs.readSync(handle, buffer, 0, length, offset);
      // only the first bytes of a header may be cut short by the end of a file
      if (got < length && offset !== 0) throw new Error('a damaged file');
      return buffer;
    };
    return act(read, stat.size);
  } finally {
    fs.closeSync(handle);
  }
}

// a file of the dataset named by its path from the dataset folder
function datasetFile(dataset, rel, resolve) {
  const parts = String(rel).split('/');
  const name = parts.pop();
  let folder = dataset;
  for (const part of parts) {
    const at = resolve(folder, part);
    if (at.why || !at.isDir) return { why: at.why || 'missing' };
    folder = at.real;
  }
  const at = resolve(folder, name);
  if (at.why) return at;
  return at.isFile ? at : { why: 'not_a_file' };
}

// a path inside the home folder that is there and goes through no link:
// { real, isDir } or { why }
function plainPath(target, home) {
  if (!isStrictlyWithin(target, home)) return { why: 'outside' };
  const at = makeResolver()(target);
  if (at.status !== 'ok') return { why: at.status === 'unchecked' ? 'unreadable' : 'missing' };
  if (at.via.length) return { why: 'a_link' };
  return { real: at.path, isDir: at.isDir };
}

// a gain reference kept outside the dataset, given by its full path
function outsideGain(gain, home) {
  if (outsideGainProblem(gain)) return { why: 'not_a_file' };
  const at = plainPath(gain, home);
  if (at.why) return at;
  try {
    return fs.lstatSync(at.real).isFile() ? at : { why: 'not_a_file' };
  } catch (err) {
    return { why: 'unreadable' };
  }
}

// The files of one folder that can be a gain reference: names, sizes and dates
// only. Links are not followed, and counted. { ok, gains, links, capped } or
// { ok: false, problem }
function gainFiles({ folder, home }) {
  const target = cleanPath(folder);
  const no = problem => ({ ok: false, problem });
  if (!target) return no('it is not a folder');
  const at = plainPath(target, home);
  if (at.why) {
    return no({ outside: `it is not a folder inside ${home}`, a_link: 'it is, or goes through, a link' }[at.why] ||
      'there is no folder under that path');
  }
  if (!at.isDir) return no('there is no folder under that path');
  const gains = [];
  let links = 0;
  let seen = 0;
  let capped = false;
  try {
    const directory = fs.opendirSync(at.real);
    try {
      for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
        seen += 1;
        if (seen > MAX_ENTRIES || gains.length >= MAX_GAINS) {
          capped = true;
          break;
        }
        const file = path.join(target, entry.name);
        if (!looksLikeGain(entry.name, target) || outsideGainProblem(file)) continue;
        if (entry.isSymbolicLink()) links += 1;
        else if (entry.isFile()) {
          const stat = fs.lstatSync(file);
          gains.push({ path: file, name: entry.name, size: stat.size, newest: Math.round(stat.mtimeMs) });
        }
      }
    } finally {
      directory.closeSync();
    }
  } catch (err) {
    return no(`it could not be read (${errorText(err)})`);
  }
  gains.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return { ok: true, gains, links, capped };
}

function xmlValues(dataset, rel, resolve) {
  const shown = path.join(dataset, rel);
  const at = datasetFile(dataset, rel, resolve);
  if (at.why) return { path: shown, why: at.why };
  if (at.size > MAX_XML) return { path: shown, problem: 'it is too large to be an acquisition XML' };
  try {
    return { path: shown, values: withFile(at.real, (read, size) => readEpuXml(read(0, Math.min(size, MAX_READ)).toString('utf8'))) };
  } catch (err) {
    return { path: shown, problem: errorText(err) };
  }
}

// CREMP's record in the sample's own folder: { rel, path } and then why (it was
// not opened), problem (it could not be read) or records
function acquisitionValues(dataset, sampleRoot, resolve) {
  const rel = [sampleRoot, ...ACQUISITION].filter(Boolean).join('/');
  const shown = { rel, path: path.join(dataset, rel) };
  const at = datasetFile(dataset, rel, resolve);
  if (at.why) return { ...shown, why: at.why };
  if (at.size > MAX_ACQUISITION) return { ...shown, problem: 'it is too large' };
  try {
    return { ...shown, records: withFile(at.real, (read, size) => readAcquisition(size ? read(0, size).toString('utf8') : '')) };
  } catch (err) {
    return { ...shown, problem: errorText(err) };
  }
}

// the header of a movie or a gain reference; `movie` also counts the frames (`countAll`: an
// EER's too, one image directory each)
function headerOf(shown, real, movie, countAll = false) {
  const ext = extensionOf(shown);
  const tiffs = movie ? ['eer', 'tif', 'tiff'] : ['gain', 'tif', 'tiff'];
  try {
    if (['mrc', 'mrcs'].includes(ext)) {
      const m = withFile(real, read => readMrc(read));
      return { path: shown, format: 'MRC', width: m.width, height: m.height, frames: movie ? m.sections : null, pixelSizeA: m.pixelSizeA };
    }
    if (!tiffs.includes(ext)) return { path: shown, problem: `MFF cannot read the header of a .${ext} file` };
    return withFile(real, read => {
      const eer = movie && ext === 'eer';
      const tiff = readTiff(read, { countFrames: movie && (!eer || countAll) });
      let meta = null;
      if (eer && tiff.metadata) {
        try {
          meta = readEerXml(tiff.metadata);
        } catch (err) {
          meta = null;
        }
      }
      return {
        path: shown, format: eer ? 'EER' : 'TIFF', width: tiff.width, height: tiff.height,
        frames: eer ? ((countAll && tiff.frames) || (meta && meta.frames) || null) : tiff.frames, eer: meta,
        tags: { bitsPerSample: tiff.bitsPerSample, compression: tiff.compression }
      };
    });
  } catch (err) {
    return { path: shown, problem: errorText(err) };
  }
}

// The folder a new project would go in: it must be there already (cryoSPARC
// does not make it), outside the raw data and every cryoSPARC project
function parentFolder({ parent, home, rawFolders, projectMarks }) {
  const target = cleanPath(parent);
  const no = problem => ({ path: parent, ok: false, problem });
  if (!target || !isStrictlyWithin(target, home)) return no(`it is not a folder inside ${home}`);
  const raw = rawFolders.find(folder => isWithin(target, folder));
  if (raw) return no(`it is inside the raw data folder ${raw}`);
  const at = makeResolver()(target);
  if (at.status === 'unchecked') return no('it could not be looked at');
  if (at.status !== 'ok' || !at.isDir) return no('there is no folder under that path');
  if (at.via.length) return no(`it is, or goes through, a link: it leads to ${at.path}`);
  try {
    for (let folder = target; isStrictlyWithin(folder, home); folder = path.dirname(folder)) {
      const names = ['cs.lock', 'project.json'].filter(name => fs.existsSync(path.join(folder, name)));
      if (names.length && projectMarks(folder, names)) return no(`it is inside the cryoSPARC project folder ${folder}`);
    }
    const space = fs.statfsSync(target);
    return { path: target, ok: true, free: space.bavail * space.bsize, total: space.blocks * space.bsize };
  } catch (err) {
    return no(`it could not be looked at (${errorText(err)})`);
  }
}

//   dataset     its folder
//   pattern     the movie pattern, from the dataset folder
//   xml, gain   paths from the dataset folder, or null; gain may be a full path
//               to a file outside it
//   parent      a folder, or null
//   sampleRoot  the movies' sample folder from the dataset folder ('' is the
//               dataset itself), to read its values; null: not asked
function exportCheck({ dataset, pattern, xml, gain, parent, home, rawFolders, quick, sampleRoot = null }, { projectMarks }) {
  const result = { dataset: { ok: false }, match: null, movie: null, acquisition: null, xml: null, gain: null, parent: null };
  if (parent) result.parent = parentFolder({ parent, home, rawFolders, projectMarks });
  if (!isStrictlyWithin(dataset, home)) {
    result.dataset.why = `it is not a folder inside ${home}`;
    return result;
  }
  const at = makeResolver()(dataset);
  if (at.status !== 'ok' || !at.isDir || at.via.length) {
    result.dataset.why = at.status === 'unchecked' ? 'it could not be looked at'
      : (at.via.length ? 'it is, or goes through, a link' : 'the folder was not found');
    return result;
  }
  const wrong = patternProblem(pattern);
  if (wrong) {
    result.dataset.why = wrong;
    return result;
  }
  result.dataset.ok = true;
  const resolve = insideDataset(dataset);
  const { files, refused, examples, capped } = matchPattern(dataset, pattern, resolve, quick ? 1 : MAX_MATCHES);
  result.match = {
    count: files.length,
    bytes: files.reduce((sum, f) => sum + f.size, 0),
    newest: files.reduce((last, f) => Math.max(last, f.mtime), 0) || null,
    files: files.map(f => [f.shown, f.size]),
    refused,
    examples,
    capped
  };
  if (files.length) result.movie = headerOf(files[0].shown, files[0].real, true);
  if (sampleRoot !== null) result.acquisition = acquisitionValues(dataset, sampleRoot, resolve);
  if (xml) result.xml = xmlValues(dataset, xml, resolve);
  if (gain) {
    const outside = path.isAbsolute(gain);
    const found = outside ? outsideGain(gain, home) : datasetFile(dataset, gain, resolve);
    const shown = outside ? gain : path.join(dataset, gain);
    result.gain = found.why ? { path: shown, why: found.why } : headerOf(shown, found.real, false);
  }
  return result;
}

// What three files of a dataset say of the microscope: one EPU image XML, EPU's
// session file and the first movie's header. Read only, inside the dataset.
//   xml, session   paths from the dataset folder, or null
//   pattern        the movie pattern, or null for no movie
// -> { ok: false, why } or { ok: true, xml, session, movie }; each of the three
// is null (not asked for), { why }, { problem } or what was read, with the
// file's name and not its path
function microscopeFiles({ dataset, pattern, xml, session, documents = [], gains = [], home }) {
  if (!isStrictlyWithin(dataset, home)) return { ok: false, why: 'outside' };
  const at = makeResolver()(dataset);
  if (at.status !== 'ok' || !at.isDir || at.via.length) return { ok: false, why: at.status === 'unchecked' ? 'unreadable' : (at.via.length ? 'a_link' : 'missing') };
  const resolve = insideDataset(dataset);
  const text = (rel, reader) => {
    if (!rel) return null;
    const name = path.basename(rel);
    const found = datasetFile(dataset, rel, resolve);
    if (found.why) return { file: name, why: found.why };
    if (found.size > MAX_XML) return { file: name, problem: 'too_large' };
    try {
      return { file: name, values: withFile(found.real, (read, size) => reader(read(0, Math.min(size, MAX_READ)).toString('utf8'))) };
    } catch (err) {
      return { file: name, problem: 'not_readable' };
    }
  };
  let movie = null;
  if (pattern && !patternProblem(pattern)) {
    const { files } = matchPattern(dataset, pattern, resolve, 1);
    if (files.length) {
      const header = headerOf(files[0].shown, files[0].real, true, true);
      movie = header.problem ? { file: path.basename(files[0].shown), problem: 'not_readable' }
        : { file: path.basename(files[0].shown), format: header.format, width: header.width, height: header.height,
          frames: header.frames || null, tags: header.tags || null,
          pixelSizeA: header.pixelSizeA === undefined ? null : header.pixelSizeA, camera: (header.eer && header.eer.camera) || '',
          eerPixelSizeM: (header.eer && header.eer.pixelSizeM) || null, eerFrames: (header.eer && header.eer.frames) || null };
    }
  }
  // collection-parameters documents: only the lines that say how the data was taken
  const MAX_DOCUMENT = 20 * 1024 * 1024;
  const lines = (documents || []).slice(0, 3).map(rel => {
    const file = path.basename(rel);
    const kind = /\.docx$/i.test(file) ? 'docx' : (/\.txt$/i.test(file) ? 'txt' : '');
    const found = kind ? datasetFile(dataset, rel, resolve) : { why: 'not_a_file' };
    if (found.why) return { file, why: found.why };
    if (found.size > MAX_DOCUMENT) return { file, problem: 'too_large' };
    try {
      return { file, lines: withFile(found.real, (read, size) => linesOf(kind, read, size)) };
    } catch (err) {
      return { file, problem: 'not_readable' };
    }
  });
  // the size and bit depth of the gain references, where a TIFF or MRC header says
  const gainHeaders = [];
  for (const rel of (gains || []).slice(0, 5)) {
    const found = datasetFile(dataset, rel, resolve);
    if (found.why) continue;
    const header = headerOf(path.join(dataset, rel), found.real, false);
    if (!header.problem && header.width) {
      gainHeaders.push({ file: path.basename(rel), width: header.width, height: header.height, bits: (header.tags && header.tags.bitsPerSample) || null });
    }
  }
  return { ok: true, xml: text(xml, readEpuInstrument), session: text(session, readEpuSession), movie, documents: lines, gainHeaders };
}

module.exports = { exportCheck, gainFiles, microscopeFiles };
