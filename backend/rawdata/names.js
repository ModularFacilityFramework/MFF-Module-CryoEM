// What a dataset folder's name suggests, and a form of a name that sorts
// naturally. Pure functions. The usual name is place_sample_date, for example
// Place_Sample_050923; real names often differ, so everything read from a name
// is a guess a person can change.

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
// date (none if it is an impossible one); null if it has not that shape.
function readings(text) {
  const found = [];
  const add = (y, m, d) => {
    const value = iso(Number(y), Number(m), Number(d));
    if (value && !found.includes(value)) found.push(value);
  };
  const two = y => 2000 + Number(y);
  if (/^\d{8}$/.test(text)) {
    add(text.slice(0, 4), text.slice(4, 6), text.slice(6)); // YYYYMMDD
    add(text.slice(4), text.slice(2, 4), text.slice(0, 2)); // DDMMYYYY
    return found;
  }
  if (/^\d{6}$/.test(text)) {
    add(two(text.slice(0, 2)), text.slice(2, 4), text.slice(4)); // YYMMDD
    add(two(text.slice(4)), text.slice(2, 4), text.slice(0, 2)); // DDMMYY
    return found;
  }
  for (const [i, shape] of SEPARATED.entries()) {
    const m = shape.exec(text);
    if (!m) continue;
    if (i === 0) add(m[1], m[3], m[4]);
    else if (i === 1) add(m[4], m[3], m[1]);
    else {
      add(two(m[1]), m[3], m[4]);
      add(two(m[4]), m[3], m[1]);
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
  return { dates: inYear.length ? inYear : past, matchesYear: inYear.length > 0 };
}

// { place, sample, date, check }
//   year    the year folder it is in, or null
//   today   'YYYY-MM-DD'
//   check   '' or why the date needs a person to look
// The place is what stands before the first underscore. The date is the last
// part if it reads as one; otherwise the last part that reads as a date of the
// year folder's year (what follows it belongs to the sample). The sample is the
// rest.
function parseName(name, year = null, today = new Date().toISOString().slice(0, 10)) {
  const parts = String(name).split('_');
  const place = parts.length > 1 ? parts[0] : '';
  const rest = parts.length > 1 ? parts.slice(1) : parts;
  let at = -1;
  let found = rest.length ? possible(rest[rest.length - 1], year, today) : null;
  if (found && parts.length > 1) at = rest.length - 1;
  else {
    found = null;
    for (let i = rest.length - 1; i >= 0 && at < 0 && year; i -= 1) {
      const here = parts.length > 1 ? possible(rest[i], year, today) : null;
      if (here && here.matchesYear) { at = i; found = here; }
    }
  }
  const sample = rest.filter((p, i) => i !== at).join('_');
  let date = '';
  let check = '';
  if (at >= 0) {
    if (found.dates.length === 1) {
      [date] = found.dates;
      if (year && !found.matchesYear) check = 'the date is not in the year of its folder';
    } else if (found.dates.length) {
      check = `"${rest[at]}" can be read as more than one date`;
    } else {
      check = `"${rest[at]}" looks like a date but is not one`;
    }
  }
  return { place, sample, date, check };
}

// A name in a form whose byte order is its natural order: case and accents
// ignored, and each run of digits written with its length before it, so that
// "2" comes before "10". Used where the server must sort (very large lists).
function naturalKey(text, limit = 768) {
  const key = String(text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/\d+/g, run => {
      const digits = run.replace(/^0+(?=\d)/, '');
      return String(Math.min(digits.length, 99)).padStart(2, '0') + digits;
    });
  return Buffer.from(key, 'utf8').subarray(0, limit);
}

module.exports = { parseName, readings, naturalKey };
