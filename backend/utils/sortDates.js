// Dates are ordered by the moment they stand for, never as text: a Date, a
// number of milliseconds, or ISO text ('2026-12-09' for a day, '2026-12-09T14:59'
// for a time). A day without a time is the start of that day where the server
// runs, as a time typed without a zone is. Empty or unreadable values come last,
// whichever way the order goes.
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

// milliseconds, or null for nothing and for what is not a date
function timeOf(value) {
  let time = null;
  if (value instanceof Date) time = value.getTime();
  else if (typeof value === 'number') time = value;
  else if (typeof value === 'string') {
    const text = value.trim();
    const day = DAY.exec(text);
    if (day) time = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime();
    else if (text) time = Date.parse(text);
  }
  return Number.isFinite(time) ? time : null;
}

// a comparator for Array.sort: direction 'asc' (oldest first) or 'desc' (newest first)
function compareDates(a, b, direction = 'asc') {
  const x = timeOf(a);
  const y = timeOf(b);
  if (x === null || y === null) return x === y ? 0 : (x === null ? 1 : -1);
  return direction === 'desc' ? y - x : x - y;
}

// a sorted copy; `then` orders rows with the same date
function sortByDate(rows, valueOf, direction = 'asc', then = null) {
  return [...rows].sort((a, b) => compareDates(valueOf(a), valueOf(b), direction) || (then ? then(a, b) : 0));
}

module.exports = { timeOf, compareDates, sortByDate };
