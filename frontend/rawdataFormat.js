// Words and styles shared by the Raw data tab's parts.
import { formatNumber, formatWhen, styles } from './cryosparcFormat';
import { datesInText } from './dates';

export const STATES = {
  never: { label: 'Never scanned', color: '#6c757d' },
  scanning: { label: 'Scanning…', color: '#0c5460' },
  rescan_waiting: { label: 'Waiting for rescan', color: '#0c5460' },
  not_rescanned: { label: 'Not rescanned', color: '#856404' },
  complete: { label: 'Complete', color: '#155724' },
  incomplete: { label: 'Incomplete', color: '#856404' },
  not_found: { label: 'Folder not found', color: '#721c24' },
  disc_unavailable: { label: 'Disc not available', color: '#856404' },
  not_looked_at: { label: 'Not looked at', color: '#856404' }
};

export const stateLabel = state => (STATES[state] ? STATES[state].label : state);
export const stateColor = state => (STATES[state] ? STATES[state].color : '#333');

// why "Export to cryoSPARC" is off for a dataset, or ''. The server decides
// again, and also knows whether the disc is there now
const NO_EXPORT = {
  not_looked_at: 'MFF may not look at it now.',
  disc_unavailable: 'Its disc is not available.',
  not_found: 'Its folder was not found.',
  scanning: 'A scan of it is still open.'
};
export const noExport = d => NO_EXPORT[d.state] || (d.scanOpen ? NO_EXPORT.scanning : '') ||
  (d.files ? '' : 'No file is recorded: it has to be scanned first.');

// what a state's label leaves unsaid about a rescan, or ''
export function scanNote(d) {
  const asked = d.rescanAskedAt ? `Rescan was asked for on ${formatWhen(d.rescanAskedAt)}.` : '';
  if (d.state === 'rescan_waiting') return `${asked} It shows complete again once this dataset has been scanned again.`;
  if (d.state === 'not_rescanned') {
    return `${asked} No scan job of its folder is under way, and this dataset has not been scanned since. ` +
      'Press Rescan on its folder.';
  }
  return d.unfinishedScan ? 'A scan of it did not finish: no scan job of its folder is under way.' : '';
}

export const NO_YEAR = 'none';
export const datasetName = d => (d.loose ? '(loose files)' : d.name);

export const kindLabel = (kinds, code) => {
  const found = kinds.find(k => k.code === code);
  return found ? found.label : 'Other';
};

// "Micrograph 12 · Metadata 30": the kinds present besides movies
export function otherKinds(dataset, kinds) {
  return kinds.filter(k => k.key !== 'movie' && k.key !== 'link' && dataset.kinds[k.key])
    .map(k => `${k.label} ${formatNumber(dataset.kinds[k.key][0])}`).join(' · ');
}

export const movies = dataset => (dataset.files === null ? null : ((dataset.kinds.movie || [0])[0]));
export const nonMovies = dataset => (dataset.files === null ? null : dataset.files - movies(dataset));

export const lastScan = d => (d.scannedAt
  ? `${formatWhen(d.scannedAt)}${d.scannedMode ? ` (${d.scannedMode})` : ''}` : '');

// what the scanner says of a data folder (scan_state)
export const FOLDER_SCANS = {
  never: { label: 'Not scanned yet', color: '#6c757d' },
  running: { label: 'Scanning…', color: '#0c5460' },
  ok: { label: 'Scanned', color: '#155724' },
  incomplete: { label: 'Scan incomplete', color: '#856404' },
  error: { label: 'Scan failed', color: '#721c24' },
  unreachable: { label: 'The scanner could not reach it', color: '#856404' }
};
export const folderScan = state => FOLDER_SCANS[state] || { label: state, color: '#333' };

// what to say once a folder is added, on either tab: { text, bad? }. On the Raw
// data tab the server also says whether a scan could be asked for. `again`:
// "Rescan" can ask once more (not where core cannot send jobs at all)
export function addedMessage({ added, scan }, again = true) {
  if (!scan) return { text: `Added ${added}.` };
  if (scan.asked) return { text: `Added ${added}. A scan was asked for.` };
  const problem = datesInText(scan.problem);
  const what = scan.mayHaveStarted
    ? `${problem} The scan may have been asked for all the same: its job then appears in the list.`
    : `No scan was asked for. ${problem}`;
  return { bad: true, text: `Added ${added}. ${what}${again ? ' Press Rescan to ask again.' : ''}` };
}

// a job Nucleo has not finished, as last heard
export const jobUnderWay = job => !!job && !job.finished;

// Nucleo's job for a data folder, in a line beside the scanner's own account:
// { text, color }, or null when that account says enough
export function jobLine(folder) {
  const { job } = folder;
  if (!job) return null;
  const known = job.stale ? ' (last known)' : '';
  // the job's error and progress are Nucleo's and the scanner's own words
  const line = (text, color = '#0c5460') => ({ text: `${datesInText(text)}${known}`, color });
  const why = job.error ? `: ${job.error}` : '';
  if (job.state === 'failed') return line(`The scan job failed${why}`, '#721c24');
  if (job.state === 'cancelled') return line(`The scan job was cancelled${why}`, '#856404');
  if (job.state === 'done') {
    return folder.scanState === 'never' || folder.scanState === 'running'
      ? line('The scan job ended, but the scanner did not record how the scan went', '#856404') : null;
  }
  if (job.paused) return line('Scan job paused');
  if (job.state === 'queued') return line(job.message ? `Scan job queued: ${job.message}` : 'Scan job queued');
  const percent = job.fraction > 0 ? ` ${Math.floor(Math.min(job.fraction, 1) * 100)}%` : '';
  return line(`Scan job running${percent}${job.message ? `: ${job.message}` : ''}`);
}

export const linkButton = {
  border: 'none', background: 'none', padding: 0, color: '#0056b3', cursor: 'pointer', textAlign: 'left',
  fontSize: '12px', overflowWrap: 'anywhere'
};

export const filterRow = { ...styles.toolbar, marginBottom: '8px' };
