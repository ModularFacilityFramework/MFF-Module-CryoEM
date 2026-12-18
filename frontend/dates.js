// Dates are core's (coreApi.dates, coreApi.ui.DateInput). What is left here is
// putting dates in order by the moment they stand for, and the way into core's
// formatDatesInText for helpers that have no coreApi at hand.
// a day without a time, as the server sends it
const PLAIN = /^(\d{4})-(\d{2})-(\d{2})$/;

// The moment a date stands for, in milliseconds, or null for nothing and for
// what is not a date. Dates are put in order by this, never as text. A day
// without a time ('2026-12-09') is the start of that day here, as a time typed
// without a zone ('2026-12-09T14:59') is, so the two can be compared.
export function timeOf(value) {
  let time = null;
  if (value instanceof Date) time = value.getTime();
  else if (typeof value === 'number') time = value;
  else if (typeof value === 'string') {
    const text = value.trim();
    const day = PLAIN.exec(text);
    if (day) time = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
    else if (text) time = Date.parse(text);
  }
  return Number.isFinite(time) ? time : null;
}

// for Array.sort; 'asc' oldest first, 'desc' newest first; no date comes last
export function compareDates(a, b, direction = 'asc') {
  const x = timeOf(a);
  const y = timeOf(b);
  if (x === null || y === null) return x === y ? 0 : (x === null ? 1 : -1);
  return direction === 'desc' ? y - x : x - y;
}

let core = null;

// called once, when the module is registered
export function setCoreDates(dates) {
  core = dates;
}

// Year-first dates and times inside text that comes from elsewhere (a job's
// error, an instrument's reply), turned round by core
export const datesInText = text => (core && typeof text === 'string' ? core.formatDatesInText(text) : text);
