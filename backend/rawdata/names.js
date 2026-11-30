// What a dataset folder's name suggests. Pure functions. The usual name is place_sample_date, for example
// Place_Sample_050923; real names often differ, so everything read from a name
// is a guess a person can change.
//
// A date in a name is day, month, year (050923 is 05/09/2023). It is read year
// first only when day first is not a possible date, or when only year first
// agrees with the year folder (and then a person is asked to look).

const SEPARATED = [
  /^(\d{4})([-.])(\d{2})\2(\d{2})$/, // year first
  /^(\d{2})([-.])(\d{2})\2(\d{4})$/, // day first
  /^(\d{2})([-.])(\d{2})\2(\d{2})$/ // either way round, two-digit year
];

function iso(year, month, day) {
  if (year < 1990 || year > 2099 || month < 1 || month > 12 || day < 1) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// Does the text have the shape of a date? If so, every reading that is a real
// date, the day-first one first (none if it is an impossible one); null if it has
// not that shape.
function readings(text) {
  const found = [];
  const add = (y, m, d) => {
    const value = iso(Number(y), Number(m), Number(d));
    if (value && !found.includes(value)) found.push(value);
  };
  const two = y => 2000 + Number(y);
  if (/^\d{8}$/.test(text)) {
    add(text.slice(4), text.slice(2, 4), text.slice(0, 2)); // DDMMYYYY
    add(text.slice(0, 4), text.slice(4, 6), text.slice(6)); // YYYYMMDD
    return found;
  }
  if (/^\d{6}$/.test(text)) {
    add(two(text.slice(4)), text.slice(2, 4), text.slice(0, 2)); // DDMMYY
    add(two(text.slice(0, 2)), text.slice(2, 4), text.slice(4)); // YYMMDD
    return found;
  }
  for (const [i, shape] of SEPARATED.entries()) {
    const m = shape.exec(text);
    if (!m) continue;
    if (i === 0) add(m[1], m[3], m[4]);
    else if (i === 1) add(m[4], m[3], m[1]);
    else {
      add(two(m[4]), m[3], m[1]);
      add(two(m[1]), m[3], m[4]);
    }
    return found;
  }
  return null;
}

// The readings that can be meant: not in the future, and, when the year folder
// agrees with any of them, only those it agrees with.
function possible(text, year, today) {
  const all = readings(text);
  if (all === null) return null;
  const past = all.filter(d => d <= today);
  const inYear = year ? past.filter(d => d.startsWith(`${year}-`)) : [];
  const dates = inYear.length ? inYear : past;
  // true when a possible day-first reading was passed over for a year-first one
  const yearFirst = dates.length > 0 && past.length > 1 && dates[0] !== past[0];
  return { dates, matchesYear: inYear.length > 0, yearFirst };
}

// the shapes a date between other words may have, with no year folder to agree with
const standsAlone = (part, here) => here !== null && here.dates.length > 0 &&
  dayFirstText(part) === here.dates[0];

// the day-first reading of the text, or null
function dayFirstText(text) {
  const m = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(text) || /^(\d{2})[-.](\d{2})[-.](\d{4}|\d{2})$/.exec(text);
  if (!m) return null;
  return iso(Number(m[3].length === 2 ? `20${m[3]}` : m[3]), Number(m[2]), Number(m[1]));
}

// { place, sample, date, check }
//   year    the year folder it is in, or null
//   today   'YYYY-MM-DD'
//   check   '' or why the date needs a person to look
// The place is what stands before the first underscore. The date is the last
// part if it reads as one; otherwise (what follows it belongs to the sample) the
// last part that reads as a date of the year folder's year, or, with no year
// folder, as a day-first date. The sample is the rest.
function parseName(name, year = null, today = new Date().toISOString().slice(0, 10)) {
  const parts = String(name).split('_');
  const place = parts.length > 1 ? parts[0] : '';
  const rest = parts.length > 1 ? parts.slice(1) : parts;
  let at = -1;
  let found = rest.length ? possible(rest[rest.length - 1], year, today) : null;
  if (found && parts.length > 1) at = rest.length - 1;
  else {
    found = null;
    for (let i = rest.length - 1; i >= 0 && at < 0; i -= 1) {
      const here = parts.length > 1 ? possible(rest[i], year, today) : null;
      if (year ? here && here.matchesYear : standsAlone(rest[i], here)) { at = i; found = here; }
    }
  }
  const sample = rest.filter((p, i) => i !== at).join('_');
  let date = '';
  let check = '';
  if (at >= 0) {
    if (found.dates.length) {
      [date] = found.dates;
      if (year && !found.matchesYear) check = 'the date is not in the year of its folder';
      else if (found.yearFirst) check = `"${rest[at]}" was read as year, month, day to agree with its year folder`;
    } else {
      check = `"${rest[at]}" looks like a date but is not one`;
    }
  }
  return { place, sample, date, check };
}

module.exports = { parseName, readings };
