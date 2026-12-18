// Words and styles shared by the Raw data tab's parts.
import { formatNumber, styles } from './cryosparcFormat';
import { datesInText } from './dates';

const STATES = {
  never: { label: 'Never scanned', color: 'var(--ink-muted)' },
  scanning: { label: 'Scanning…', color: 'var(--ink)' },
  rescan_waiting: { label: 'Waiting for rescan', color: 'var(--ink)' },
  not_rescanned: { label: 'Not rescanned', color: 'var(--ink)' },
  complete: { label: 'Complete', color: 'var(--ink)' },
  incomplete: { label: 'Incomplete', color: 'var(--ink)' },
  not_found: { label: 'Folder not found', color: 'var(--danger)' },
  disc_unavailable: { label: 'Disc not available', color: 'var(--ink)' },
  not_looked_at: { label: 'Not looked at', color: 'var(--ink)' }
};

export const stateLabel = state => (STATES[state] ? STATES[state].label : state);
export const stateColor = state => (STATES[state] ? STATES[state].color : 'var(--ink)');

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
export function scanNote(d, dates) {
  const asked = d.rescanAskedAt ? `Rescan was asked for on ${dates.formatDateTime(d.rescanAskedAt)}.` : '';
  if (d.state === 'rescan_waiting') return asked;
  if (d.state === 'not_rescanned') return `${asked} It has not been scanned since.`;
  return d.unfinishedScan ? 'A scan of it did not finish.' : '';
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

export const lastScan = (d, dates) => (d.scannedAt ? dates.formatDateTime(d.scannedAt) : '');

// what the scanner says of a data folder (scan_state)
const FOLDER_SCANS = {
  never: { label: 'Not scanned yet', color: 'var(--ink-muted)' },
  running: { label: 'Scanning…', color: 'var(--ink)' },
  ok: { label: 'Scanned', color: 'var(--ink)' },
  incomplete: { label: 'Scan incomplete', color: 'var(--ink)' },
  error: { label: 'Scan failed', color: 'var(--danger)' },
  unreachable: { label: 'The scanner could not reach it', color: 'var(--ink)' }
};
export const folderScan = state => FOLDER_SCANS[state] || { label: state, color: 'var(--ink)' };

// what to say once a folder is added, on either tab: { text, bad? }. On the Raw
// data tab the server also says whether a scan could be asked for. `again`:
// "Rescan" can ask once more (not where core cannot send jobs at all)
export function addedMessage({ added, scan }, again = true) {
  if (!scan) return { text: `Added ${added}.` };
  if (scan.asked) return { text: `Added ${added}. A scan was asked for.` };
  const problem = datesInText(scan.problem);
  const what = scan.mayHaveStarted
    ? `${problem} The scan may have been asked for all the same.`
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
  const line = (text, color = 'var(--ink)') => ({ text: `${datesInText(text)}${known}`, color });
  const why = job.error ? `: ${job.error}` : '';
  if (job.state === 'failed') return line(`The scan job failed${why}`, 'var(--danger)');
  if (job.state === 'cancelled') return line(`The scan job was cancelled${why}`, 'var(--ink)');
  if (job.state === 'done') {
    return folder.scanState === 'never' || folder.scanState === 'running'
      ? line('The scan job ended, but the scanner did not record how the scan went', 'var(--ink)') : null;
  }
  if (job.paused) return line('Scan job paused');
  if (job.state === 'queued') return line(job.message ? `Scan job queued: ${job.message}` : 'Scan job queued');
  const percent = job.fraction > 0 ? ` ${Math.floor(Math.min(job.fraction, 1) * 100)}%` : '';
  return line(`Scan job running${percent}${job.message ? `: ${job.message}` : ''}`);
}

export const linkButton = {
  border: 'none', background: 'none', padding: 0, color: 'var(--brand-dark)', cursor: 'pointer', textAlign: 'left',
  fontSize: '12px', overflowWrap: 'anywhere'
};

export const filterRow = { ...styles.toolbar, marginBottom: '8px' };
