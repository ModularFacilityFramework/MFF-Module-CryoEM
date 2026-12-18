// What core's date functions (coreApi.dates, coreApi.ui.DateInput) do not have:
// day month year in text that comes from elsewhere, the seconds and the clock of
// a log line, and putting dates in order by the moment they stand for. A day is
// formatted with coreApi.dates.formatDate, a day and time with formatDateTime.
// Year-first (ISO) text is for storage and the API only.
const two = n => String(n).padStart(2, '0');
// a day without a time, as the server sends it
const PLAIN = /^(\d{4})-(\d{2})-(\d{2})$/;

function asDate(value) {
  if (value === null || value === undefined || value === '') return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const dayOf = date => `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`;
const minuteOf = date => `${two(date.getHours())}:${two(date.getMinutes())}`;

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

export function formatDateTimeSeconds(value) {
  const date = asDate(value);
  return date ? `${dayOf(date)} ${minuteOf(date)}:${two(date.getSeconds())}` : '';
}

// the time of day alone: HH:mm:ss
export function formatClock(value) {
  const date = asDate(value);
  return date ? `${minuteOf(date)}:${two(date.getSeconds())}` : '';
}

// Year-first dates and times inside text that comes from elsewhere (a job's
// error, an instrument's reply). What is part of a path or a longer name is left
// as it is: a "/", letter, digit, "_", "." or "-" before it, or a "/", letter,
// digit, "_" or "-" after it
const IN_TEXT = /(?<![\w/.-])(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?(?![\w/-])/g;

export function datesInText(text) {
  if (typeof text !== 'string') return text;
  return text.replace(IN_TEXT, (all, year, month, day, hour, minute, second, zone) => {
    if (Number(month) < 1 || Number(month) > 12 || Number(day) < 1 || Number(day) > 31) return all;
    // with a time zone: shown in the browser's own time, as other times are
    if (zone) {
      const date = asDate(all);
      if (date) return second ? formatDateTimeSeconds(date) : `${dayOf(date)} ${minuteOf(date)}`;
      return all;
    }
    const time = hour ? ` ${hour}:${minute}${second ? `:${second}` : ''}` : '';
    return `${day}/${month}/${year}${time}`;
  });
}
