// Words and colours of the EPU tab.
import { formatBytes, formatNumber, formatWhen } from './cryosparcFormat';
import { datesInText } from './dates';

export const FOLDER_STATES = [
  { key: 'arrived', label: 'Arrived', tone: 'plain' },
  { key: 'importing', label: 'Importing', tone: 'busy' },
  { key: 'import_failed', label: 'Import failed', tone: 'bad' },
  { key: 'imported', label: 'Imported', tone: 'good' },
  { key: 'copying', label: 'Copying', tone: 'busy' },
  { key: 'copy_failed', label: 'Copy failed', tone: 'bad' },
  { key: 'copied', label: 'Copied', tone: 'good' },
  { key: 'in_rawdata', label: 'In Raw data', tone: 'good' }
];

const TONES = {
  good: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--status-ok) 18%, var(--surface))', borderColor: 'var(--status-ok)' },
  bad: { color: 'var(--danger)', backgroundColor: 'color-mix(in srgb, var(--danger) 14%, var(--surface))', borderColor: 'var(--danger)' },
  busy: { color: 'var(--ink)', backgroundColor: 'color-mix(in srgb, var(--info) 15%, var(--surface))', borderColor: 'var(--info)' },
  plain: { color: 'var(--ink)', backgroundColor: 'var(--line)', borderColor: 'var(--line)' }
};

export const stateLabel = key => (FOLDER_STATES.find(s => s.key === key) || { label: key }).label;

export const badgeStyle = key => ({
  display: 'inline-block', padding: '1px 8px', borderRadius: '10px', fontSize: '11px', border: '1px solid',
  ...TONES[(FOLDER_STATES.find(s => s.key === key) || {}).tone || 'plain']
});

const JOB_STATES = {
  queued: 'waiting', running: 'running', succeeded: 'finished', failed: 'failed', cancelled: 'cancelled', unknown: 'state not known'
};

// one line about a record of a job: what it is and when
export function recordLine(r) {
  const what = r.kind === 'import' ? 'Import' : 'Copy';
  const state = JOB_STATES[r.state] || r.state;
  const when = r.endedAt || r.startedAt || r.at;
  const old = r.origin === 'old' ? ` (old CREMP ${r.oldJob})` : '';
  const by = r.by ? ` by ${r.by}` : '';
  return `${what} ${state}${when ? ` ${formatWhen(when)}` : ''}${by}${old}`;
}

// what is known of how a record went, or ''
export function recordDetail(r) {
  const parts = [];
  if (r.state === 'running' && r.progress) {
    const percent = Number.isFinite(r.progress.fraction) ? `${Math.round(r.progress.fraction * 100)}% ` : '';
    parts.push(`${percent}${r.progress.message || ''}`.trim());
  }
  if (r.files !== null && r.files !== undefined) parts.push(`${formatNumber(r.files)} files`);
  if (r.bytes) parts.push(formatBytes(r.bytes));
  if (r.failed) parts.push(`${formatNumber(r.failed)} failed`);
  if (r.note) parts.push(r.note);
  if (r.error) parts.push(datesInText(r.error));
  if (r.stale) parts.push('last known: Nucleo could not be asked');
  return parts.filter(Boolean).join(' · ');
}

// the latest record of a kind, or null (records come newest first)
export const latestOf = (folder, kind) => folder.records.find(r => r.kind === kind) || null;

// the latest import asked for through MFF that has finished well: a copy needs it
export const copyableImport = folder => folder.records.find(r => r.origin === 'job' && r.kind === 'import' && r.state === 'succeeded') || null;

export const runningJob = folder => folder.records.find(r => r.origin === 'job' && (r.state === 'queued' || r.state === 'running')) || null;
