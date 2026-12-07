// The eBIC template's own hints for the values of a session report's data table
// (backend/forms/reportRows.json), as warnings. They never stop a save: the
// reports often hold words ("same", "varied", "~ 13,000"). Pure functions.

// the first number of a text, "130k", "130,000" and "~ 13,000" included; null if none
export function numberIn(text) {
  const found = /-?\d+(?:[,\s]\d{3})*(?:\.\d+)?\s*(k\b)?/i.exec(String(text || ''));
  if (!found) return null;
  const value = Number(found[0].replace(/k/i, '').replace(/[,\s]/g, ''));
  if (!Number.isFinite(value)) return null;
  return found[1] ? value * 1000 : value;
}

const usual = row => `Not what the template expects. ${row.hint}`;

// '' when the value is as the template expects, or says nothing to check
export function warningFor(row, text) {
  const value = String(text || '').trim();
  if (!value || /^(same|n\/?a|-|—)$/i.test(value)) return '';
  const lower = value.toLowerCase();
  if (row.words && row.words.some(w => lower.includes(w.toLowerCase()))) return '';
  const number = numberIn(value);
  if (row.oneOf) {
    if (number === null) return row.words ? usual(row) : '';
    return row.oneOf.includes(number) ? '' : usual(row);
  }
  if (row.words) return usual(row);
  if (row.min === undefined || number === null) return '';
  return number < row.min || number > row.max ? usual(row) : '';
}

// a detector and energy filter that do not go together
export function pairWarning(values) {
  const detector = String(values.detector || '').toLowerCase();
  const filter = String(values.filter || '').toLowerCase();
  if (detector.includes('k3') && filter.includes('selectris')) return 'The K3 goes with the GIF, not the Selectris.';
  if (/f-?ivi|falcon/.test(detector) && filter.includes('gif')) return 'The F-IVi goes with the Selectris, not the GIF.';
  return '';
}
