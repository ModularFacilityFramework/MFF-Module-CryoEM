// A dataset's year, place, sample and date as the tab shows them: what a person
// typed, else a guess from the folder's name. The guesses are never stored.
const { parseName } = require('./names');

const TAB = 'rawdata';

// the year a dataset counts as: what a person typed, else its year folder's
const yearOf = dataset => (dataset.yearEdit !== null ? dataset.yearEdit : dataset.folderYear);

// the fields shown, each from what was typed or else from the folder's name
function fieldsOf(dataset, today) {
  const guess = dataset.loose
    ? { place: '', sample: '', date: '', check: '' }
    : parseName(dataset.name, yearOf(dataset), today);
  const pick = (edit, guessed) => (edit === null ? guessed : edit);
  return {
    year: yearOf(dataset),
    place: pick(dataset.placeEdit, guess.place),
    sample: pick(dataset.sampleEdit, guess.sample),
    date: pick(dataset.dateEdit, guess.date),
    // a typed date has been looked at
    check: dataset.dateEdit === null ? guess.check : '',
    edited: ['yearEdit', 'placeEdit', 'sampleEdit', 'dateEdit'].some(k => dataset[k] !== null),
    guess: { year: dataset.folderYear, place: guess.place, sample: guess.sample, date: guess.date }
  };
}

module.exports = { fieldsOf, yearOf, TAB };
