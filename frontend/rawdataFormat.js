// Words and styles shared by the Raw data tab's parts.
import { formatNumber, formatWhen, styles } from './cryosparcFormat';

export const STATES = {
  never: { label: 'Never scanned', color: '#6c757d' },
  scanning: { label: 'Scanning…', color: '#0c5460' },
  complete: { label: 'Complete', color: '#155724' },
  incomplete: { label: 'Incomplete', color: '#856404' },
  not_found: { label: 'Folder not found', color: '#721c24' },
  disc_unavailable: { label: 'Disc not available', color: '#856404' },
  not_looked_at: { label: 'Not looked at', color: '#856404' }
};

export const stateLabel = state => (STATES[state] ? STATES[state].label : state);
export const stateColor = state => (STATES[state] ? STATES[state].color : '#333');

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
// "Rescan" pressed, and no scan started since
export const rescanWaiting = f => !!f.rescanRequestedAt &&
  (!f.scanStartedAt || f.rescanRequestedAt > f.scanStartedAt);

export const linkButton = {
  border: 'none', background: 'none', padding: 0, color: '#0056b3', cursor: 'pointer', textAlign: 'left',
  fontSize: '12px', overflowWrap: 'anywhere'
};

export const filterRow = { ...styles.toolbar, marginBottom: '8px' };
